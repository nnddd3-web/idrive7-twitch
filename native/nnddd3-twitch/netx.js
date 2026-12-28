'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * netx.js - network helper routed through mgu-uplink for the tool's internet uid.
 * Resolves IPv4 via /run/mgu-uplink/lease.json (or system DNS when opts.systemDns is true)
 * and verifies TLS against the bundled Mozilla CA bundle (cacert.pem).
 *
 * Plain Node 8.
 */
const fs = require('fs');
const net = require('net');
const tls = require('tls');
const dns = require('dns');
const http = require('http');
const path = require('path');
const url = require('url');

const LEASE = '/run/mgu-uplink/lease.json';

function createNet(o) {
    const opts = o || {};
    const leasePath = opts.leasePath || LEASE;
    let ca = null;
    const caList = () => {
        if (ca === null) {
            try {
                const pem = fs.readFileSync(opts.caPath || path.join(__dirname, 'cacert.pem'), 'utf8');
                ca = pem.split(/(?=-----BEGIN CERTIFICATE-----)/).filter((c) => c.indexOf('BEGIN CERTIFICATE') >= 0);
            } catch (e) { ca = []; }
        }
        return ca;
    };

    function online() {
        if (opts.systemDns) return { ip: 'system', dns: [] };
        try {
            const l = JSON.parse(fs.readFileSync(leasePath, 'utf8'));
            return l && l.ip ? l : null;
        } catch (e) { return null; }
    }

    function lookup(host, options, cb0) {
        if (typeof options === 'function') { cb0 = options; options = {}; }
        const cb = options && options.all
            ? (err, a, f) => cb0(err, err ? undefined : [{ address: a, family: f || 4 }])
            : cb0;
        const ipVer = net.isIP(host);
        if (ipVer) return cb(null, host, ipVer);
        if (opts.systemDns) return dns.lookup(host, { family: 4 }, cb);
        const lease = online();
        const servers = (lease && lease.dns || []).filter((s) => net.isIPv4(s));
        if (!servers.length) {
            const e = new Error(lease ? 'no DNS server from uplink' : 'no internet: mgu-uplink offline');
            e.code = lease ? 'ENODNS' : 'EOFFLINE';
            return cb(e);
        }
        const r = new dns.Resolver();
        r.setServers(servers);
        r.resolve4(host, (err, addrs) => {
            if (err || !addrs || !addrs.length) {
                return cb(err || Object.assign(new Error('no address for ' + host), { code: 'ENOTFOUND' }));
            }
            cb(null, addrs[0], 4);
        });
    }

    function socket(s) {
        const base = { host: s.host, port: s.port, lookup };
        if (!s.tls) return net.connect(base);
        return tls.connect(Object.assign(base, {
            servername: net.isIP(s.host) ? undefined : s.host,
            ca: caList(),
            rejectUnauthorized: s.rejectUnauthorized !== false,
        }));
    }

    function open(method, target, headers, onRes) {
        const u = url.parse(target);
        const isTls = u.protocol === 'https:';
        const port = Number(u.port) || (isTls ? 443 : 80);
        return http.request({
            method,
            host: u.hostname,
            port,
            path: u.path,
            headers,
            createConnection: () => socket({ host: u.hostname, port, tls: isTls }),
        }, onRes);
    }

    function request(r, hops) {
        return new Promise((resolve, reject) => {
            let body = r.body;
            const headers = Object.assign({}, r.headers || {});
            if (body !== undefined && body !== null && !Buffer.isBuffer(body) && typeof body !== 'string') {
                body = JSON.stringify(body);
                headers['Content-Type'] = headers['Content-Type'] || 'application/json';
            }
            if (body !== undefined && body !== null) {
                headers['Content-Length'] = Buffer.byteLength(body);
            }
            let done = false;
            const fail = (e) => { if (!done) { done = true; reject(e); } };
            const method = r.method || 'GET';
            const req = open(method, r.url, headers, (res) => {
                const loc = res.headers.location;
                if (method === 'GET' && res.statusCode >= 300 && res.statusCode < 400 && loc && (hops || 0) < 3) {
                    res.resume();
                    done = true;
                    return request(Object.assign({}, r, { url: url.resolve(r.url, loc) }), (hops || 0) + 1).then(resolve, reject);
                }
                const chunks = [];
                let size = 0;
                const maxBytes = r.maxBytes || 8 * 1024 * 1024;
                res.on('data', (d) => {
                    size += d.length;
                    if (size > maxBytes) { req.abort(); fail(new Error('response too large')); return; }
                    chunks.push(d);
                });
                res.on('end', () => {
                    if (!done) {
                        done = true;
                        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
                    }
                });
                res.on('error', fail);
            });
            req.setTimeout(r.timeoutMs || 15000, () => {
                req.abort();
                fail(Object.assign(new Error('request timed out'), { code: 'ETIMEDOUT' }));
            });
            req.on('error', fail);
            if (body !== undefined && body !== null) req.write(body);
            req.end();
        });
    }

    function stream(r, hops) {
        return new Promise((resolve, reject) => {
            let done = false;
            const fail = (e) => { if (!done) { done = true; reject(e); } };
            const req = open('GET', r.url, r.headers || {}, (res) => {
                const loc = res.headers.location;
                if (res.statusCode >= 300 && res.statusCode < 400 && loc && (hops || 0) < 3) {
                    res.resume();
                    done = true;
                    return stream(Object.assign({}, r, { url: url.resolve(r.url, loc) }), (hops || 0) + 1).then(resolve, reject);
                }
                done = true;
                req.setTimeout(0);
                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    res,
                    abort: () => { try { req.abort(); } catch (e) { /* closed */ } },
                });
            });
            req.setTimeout(r.timeoutMs || 20000, () => {
                const e = Object.assign(new Error('stream timed out'), { code: 'ETIMEDOUT' });
                if (!done) fail(e);
                req.abort();
            });
            req.on('error', fail);
            req.end();
        });
    }

    return { socket, request, stream, online, lookup };
}

module.exports = { createNet, LEASE };
