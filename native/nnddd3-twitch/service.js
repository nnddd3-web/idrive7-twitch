'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * service.js - root control daemon for nnddd3-twitch (socket-activated on /run/nnddd3-twitch.sock).
 * Forks client.js as internet UID 13279 (routed via mgu-uplink) and manages tvh-player (nobody),
 * favorites.json persistence, prefs.json, and a bounded RGBA thumbnail cache.
 *
 * Plain Node 8.
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { fork } = require('child_process');
const { createPlayer } = require('./player');
const { cleanLogin, QUALITY_ORDER } = require('./twitch');

const VERSION = '0.1.1';
const NET_UID = 13279;
const IDLE_MS = 10 * 60 * 1000;
const WATCH_MS = 90 * 1000;
const DEFAULT_ART_DIR = '/run/nnddd3-twitch-art';
const ART_MAX_BYTES = 16 * 1024 * 1024;
const ART_TTL_MS = 90 * 1000;
const PLAYING_STATES = ['loading', 'playing', 'buffering', 'paused'];

function mkdirpSync(dir) {
    const abs = path.resolve(dir);
    if (fs.existsSync(abs)) return;
    const parent = path.dirname(abs);
    if (parent !== abs) mkdirpSync(parent);
    try { fs.mkdirSync(abs); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

function rmDirContentsSync(dir) {
    if (!fs.existsSync(dir)) return;
    const names = fs.readdirSync(dir);
    for (let i = 0; i < names.length; i++) {
        const p = path.join(dir, names[i]);
        try {
            if (fs.lstatSync(p).isDirectory()) {
                rmDirContentsSync(p);
                fs.rmdirSync(p);
            } else {
                fs.unlinkSync(p);
            }
        } catch (e) { /* best effort */ }
    }
}

function createService(opts) {
    const o = Object.assign({
        stateDir: process.env.TW_STATE || '/var/opt/nnddd3-twitch/state',
        artDir: process.env.TW_ART_DIR || DEFAULT_ART_DIR,
        uid: process.env.TW_UID === '' ? null : Number(process.env.TW_UID || NET_UID),
        leasePath: process.env.TW_LEASE || '/run/mgu-uplink/lease.json',
        now: Date.now,
        childEnv: {},
        playerBin: process.env.TW_PLAYER || path.join(__dirname, 'tvh-player'),
        playerEnv: {},
        playerArgs: undefined,
        playerCwd: undefined,
        videoPath: undefined,
        watchMs: WATCH_MS,
        exit: true,
    }, opts || {});

    const now = o.now;
    const artDir = o.artDir || DEFAULT_ART_DIR;
    const legacyArtDir = path.join(o.stateDir, 'art');
    const logs = [];
    const log = (line) => {
        const msg = String(line);
        logs.push(new Date(now()).toISOString().slice(11, 19) + ' ' + msg);
        if (logs.length > 60) logs.shift();
        if (!o.quiet) console.log('nnddd3-twitch: ' + msg);
    };

    try { mkdirpSync(o.stateDir); } catch (e) { log('state mkdir: ' + e.message); }
    try { mkdirpSync(artDir); try { fs.chmodSync(artDir, 0o700); } catch (e) { /* non-fatal */ } } catch (e) { log('art mkdir: ' + e.message); }
    if (path.resolve(artDir) !== path.resolve(legacyArtDir) && fs.existsSync(legacyArtDir)) {
        try {
            rmDirContentsSync(legacyArtDir);
            fs.rmdirSync(legacyArtDir);
            log('purged legacy eMMC art cache: ' + legacyArtDir);
        } catch (e) { log('legacy art purge: ' + e.message); }
    }

    const readJson = (name, def) => {
        try { return JSON.parse(fs.readFileSync(path.join(o.stateDir, name), 'utf8')); }
        catch (e) { return def; }
    };
    const writeJson = (name, obj) => {
        mkdirpSync(o.stateDir);
        const f = path.join(o.stateDir, name);
        const tmp = f + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
        fs.renameSync(tmp, f);
    };

    let favorites = readJson('favorites.json', []);
    if (!Array.isArray(favorites)) favorites = [];
    favorites = favorites.map(cleanLogin).filter(Boolean);

    let prefs = readJson('prefs.json', { gain: 9, even: false });
    if (!prefs || typeof prefs !== 'object') prefs = { gain: 9, even: false };

    let lastReq = now();
    let idleTimer = null;
    let stopping = false;
    let child = null;
    let askSeq = 0;
    const pending = new Map();

    const st = {
        playback: { state: 'idle', login: null, displayName: null, title: '', game: '', viewers: 0, quality: '720p60', actualQuality: null, audioOnly: false, variants: [], error: null },
        chat: { state: { channel: null, connected: false, count: 0 }, messages: [] },
    };

    const player = createPlayer({
        bin: o.playerBin,
        args: o.playerArgs,
        cwd: o.playerCwd,
        uid: o.uid,
        videoPath: o.videoPath,
        env: o.playerEnv,
        log,
        onEvent(id, ev) { toChild({ op: 'player', id, ev }); },
    });

    function online() {
        if (o.childEnv && o.childEnv.TW_SYSTEM_DNS === '1') return true;
        try {
            const l = JSON.parse(fs.readFileSync(o.leasePath, 'utf8'));
            return !!(l && l.ip);
        } catch (e) { return false; }
    }

    function toChild(m) {
        try { if (child && child.connected) child.send(m); } catch (e) { /* restarting */ }
    }

    function failAllPending(why) {
        pending.forEach((p) => { clearTimeout(p.t); p.reject(new Error(why)); });
        pending.clear();
    }

    function startChild() {
        const env = Object.assign({
            HOME: '/tmp',
            PATH: '/usr/bin:/bin',
            TW_LEASE: o.leasePath,
        }, o.childEnv || {});
        const fopts = {
            env,
            stdio: ['ignore', 'pipe', 'pipe', 'ipc', 'pipe'],
        };
        if (o.uid != null && process.getuid && process.getuid() === 0) {
            fopts.uid = o.uid;
            fopts.gid = o.uid;
        }
        const c = fork(path.join(__dirname, 'client.js'), [], fopts);
        child = c;
        player.attach(c.stdio[4]);
        c.stdout.on('data', (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((l) => log('client: ' + l)));
        c.stderr.on('data', (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((l) => log('client!: ' + l)));
        c.on('message', (m) => {
            if (!m || typeof m !== 'object') return;
            if (m.ev === 'log') log(m.line);
            else if (m.ev === 'ready') { log('client ready (uid ' + m.uid + ')'); toChild({ op: 'prefs', prefs }); }
            else if (m.ev === 'playback' && m.status) st.playback = m.status;
            else if (m.ev === 'chat' && m.chat) st.chat = m.chat;
            else if (m.ev === 'player-start') player.start(m.id, m.env);
            else if (m.ev === 'player-ctl') player.ctl(m.id, m.line);
            else if (m.ev === 'player-stop') player.stop(m.id);
            else if (m.ev === 'answer') {
                const p = pending.get(m.id);
                if (!p) return;
                pending.delete(m.id);
                clearTimeout(p.t);
                if (m.ok) p.resolve(m.value);
                else p.reject(new Error(m.error || 'client error'));
            }
        });
        c.on('exit', (code, sig) => {
            log('client exited (' + (sig || 'code ' + code) + ')');
            failAllPending('client restarted');
            if (child === c) child = null;
            if (!stopping) setTimeout(() => { if (!stopping && !child) startChild(); }, 3000);
        });
    }

    function ask(what, payload, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (!child || !child.connected) return reject(new Error('Сервис перезапускается'));
            const id = ++askSeq;
            const t = setTimeout(() => {
                pending.delete(id);
                reject(new Error('Время ожидания ответа истекло'));
            }, timeoutMs || 20000);
            pending.set(id, { resolve, reject, t });
            toChild(Object.assign({ op: 'ask', id, what }, payload || {}));
        });
    }

    function trimArtCache() {
        try {
            const files = fs.readdirSync(artDir).map((name) => {
                const p = path.join(artDir, name);
                const s = fs.statSync(p);
                return { p, size: s.size, mtime: s.mtimeMs || s.mtime.getTime() };
            });
            let total = files.reduce((a, b) => a + b.size, 0);
            if (total <= ART_MAX_BYTES) return;
            files.sort((a, b) => a.mtime - b.mtime);
            for (let i = 0; i < files.length && total > ART_MAX_BYTES * 0.75; i++) {
                try { fs.unlinkSync(files[i].p); total -= files[i].size; } catch (e) { /* gone */ }
            }
        } catch (e) { /* ignore */ }
    }

    async function getArt(artUrl, w, h) {
        const u = String(artUrl || '');
        if (!/^https?:\/\//i.test(u)) return { none: true, why: 'bad url' };
        const ww = Math.max(16, Math.min(640, Number(w) || 320));
        const hh = Math.max(16, Math.min(480, Number(h) || 180));
        const key = crypto.createHash('sha1').update(u + '|' + ww + 'x' + hh).digest('hex');
        const cacheFile = path.join(artDir, key + '.rgba');
        try {
            const stat = fs.statSync(cacheFile);
            const age = now() - (stat.mtimeMs || stat.mtime.getTime());
            if (stat.size === ww * hh * 4 && age < ART_TTL_MS) {
                return { w: ww, h: hh, img: fs.readFileSync(cacheFile).toString('base64'), cached: true };
            }
        } catch (e) { /* cache miss */ }
        try {
            const r = await ask('art', { url: u, w: ww, h: hh }, 15000);
            if (r && r.img) {
                try {
                    fs.writeFileSync(cacheFile, Buffer.from(r.img, 'base64'));
                    trimArtCache();
                } catch (e) { /* cache write optional */ }
                return r;
            }
        } catch (e) {
            return { none: true, why: e.message };
        }
        return { none: true, why: 'empty' };
    }

    function status() {
        return {
            version: VERSION,
            online: online(),
            favorites: favorites.slice(),
            prefs: Object.assign({}, prefs),
            playback: Object.assign({}, st.playback),
            chat: {
                state: Object.assign({}, st.chat.state),
                messages: (st.chat.messages || []).slice(),
            },
            player: player.state(),
        };
    }

    function playing() {
        return st.playback && PLAYING_STATES.indexOf(st.playback.state) >= 0;
    }

    function wrap(p, extra) {
        return p.then(
            (v) => Object.assign({ version: VERSION, online: online() }, extra || {}, v),
            (e) => Object.assign({ version: VERSION, online: online(), error: String(e && e.message || e) }, extra || {})
        );
    }

    async function command(m) {
        lastReq = now();
        const cmd = m && m.cmd ? String(m.cmd) : 'status';
        if (cmd === 'status') return status();
        if (cmd === 'top') return wrap(ask('top', { lang: m.lang === 'all' ? 'all' : 'ru', first: m.first || 24 }), { items: [] });
        if (cmd === 'categories') return wrap(ask('categories', { first: m.first || 16 }), { items: [] });
        if (cmd === 'category') return wrap(ask('category', { name: String(m.name || ''), lang: m.lang === 'all' ? 'all' : 'ru', first: m.first || 24 }), { name: String(m.name || ''), items: [] });
        if (cmd === 'search') return wrap(ask('search', { q: String(m.q || '').slice(0, 60) }), { q: String(m.q || ''), channels: [], categories: [] });
        if (cmd === 'favorites') return wrap(ask('favorites', { logins: favorites.slice() }), { items: [], favorites: favorites.slice() });
        if (cmd === 'fav-toggle') {
            const login = cleanLogin(m.login);
            if (!login) return { version: VERSION, error: 'Некорректный логин канала', favorites: favorites.slice() };
            const idx = favorites.indexOf(login);
            let added = false;
            if (idx >= 0) favorites.splice(idx, 1);
            else { favorites.push(login); added = true; }
            try { writeJson('favorites.json', favorites); } catch (e) { log('save favorites: ' + e.message); }
            return { version: VERSION, login, added, favorites: favorites.slice() };
        }
        if (cmd === 'fav-add') {
            const login = cleanLogin(m.login);
            if (!login) return { version: VERSION, error: 'Некорректный логин (латиница, цифры, _)', favorites: favorites.slice() };
            if (favorites.indexOf(login) < 0) {
                favorites.push(login);
                try { writeJson('favorites.json', favorites); } catch (e) { log('save favorites: ' + e.message); }
            }
            return { version: VERSION, login, added: true, favorites: favorites.slice() };
        }
        if (cmd === 'art') return getArt(m.url, m.w, m.h);
        if (cmd === 'play') {
            const login = cleanLogin(m.login);
            if (!login) return Object.assign(status(), { error: 'Некорректный логин канала' });
            const q = QUALITY_ORDER.indexOf(String(m.quality || '')) >= 0 ? String(m.quality) : '720p60';
            log('play ' + login + ' (' + q + ')');
            toChild({
                op: 'play',
                login,
                displayName: m.displayName ? String(m.displayName) : login,
                title: m.title ? String(m.title) : '',
                game: m.game ? String(m.game) : '',
                viewers: Number(m.viewers) || 0,
                quality: q,
            });
            return status();
        }
        if (cmd === 'quality') {
            const q = QUALITY_ORDER.indexOf(String(m.quality || '')) >= 0 ? String(m.quality) : '720p60';
            toChild({ op: 'quality', quality: q });
            return status();
        }
        if (cmd === 'pause' || cmd === 'resume') {
            toChild({ op: cmd });
            return status();
        }
        if (cmd === 'stop') {
            toChild({ op: 'playback-stop' });
            return status();
        }
        if (cmd === 'prefs') {
            const g = Number(m.gain);
            prefs = {
                gain: isFinite(g) ? Math.max(0, Math.min(15, g)) : 9,
                even: m.even === true,
            };
            try { writeJson('prefs.json', prefs); } catch (e) { log('save prefs: ' + e.message); }
            toChild({ op: 'prefs', prefs });
            return status();
        }
        if (cmd === 'exit') {
            setTimeout(() => stop(0), 100);
            return status();
        }
        return status();
    }

    function serve(srv) {
        srv.on('connection', (c) => {
            let buf = '';
            c.setEncoding('utf8');
            c.on('error', () => {});
            c.on('data', (d) => {
                buf += d;
                let i;
                while ((i = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, i);
                    buf = buf.slice(i + 1);
                    let m = null;
                    try { m = JSON.parse(line); } catch (e) { m = { cmd: 'status' }; }
                    command(m).then(
                        (s) => { try { c.write(JSON.stringify(s) + '\n'); } catch (e) { /* gone */ } },
                        (e) => { try { c.write(JSON.stringify({ version: VERSION, error: e.message }) + '\n'); } catch (x) { /* gone */ } }
                    );
                }
                if (buf.length > 65536) c.destroy();
            });
        });
    }

    function start() {
        log('nnddd3-twitch ' + VERSION);
        startChild();
        idleTimer = setInterval(() => {
            if (playing() && now() - lastReq > o.watchMs) {
                log('app silent for ' + Math.round(o.watchMs / 1000) + 's: stopping stream');
                toChild({ op: 'playback-stop' });
            }
            if (!playing() && now() - lastReq > IDLE_MS) {
                log('idle: exiting');
                stop(0);
            }
        }, Math.min(30000, Math.max(1000, Math.round(o.watchMs / 3))));
    }

    function stop(code) {
        if (stopping) return;
        stopping = true;
        clearInterval(idleTimer);
        toChild({ op: 'playback-stop' });
        player.killSync();
        setTimeout(() => {
            if (child) { try { child.kill('SIGTERM'); } catch (e) { /* gone */ } }
        }, o.exit === false ? 50 : 800);
        if (o.exit !== false) setTimeout(() => process.exit(code || 0), 1200);
    }

    return { start, stop, serve, command, status };
}

if (require.main === module) {
    const svc = createService();
    const server = net.createServer();
    svc.serve(server);
    const sockPath = process.env.TW_SOCK || '/run/nnddd3-twitch.sock';
    if (process.env.LISTEN_FDS && Number(process.env.LISTEN_FDS) >= 1) server.listen({ fd: 3 });
    else {
        try { fs.unlinkSync(sockPath); } catch (e) { /* none */ }
        server.listen(sockPath);
    }
    try {
        const g = require('./sockgroup').apply(sockPath);
        console.log('control socket: ' + (g === null ? 'root only' : 'group ' + g));
    } catch (e) {
        console.log('control socket mode: ' + e.message);
    }
    svc.start();
    process.on('SIGTERM', () => svc.stop(0));
    process.on('SIGINT', () => svc.stop(0));
}

module.exports = { createService, VERSION, NET_UID, DEFAULT_ART_DIR };
