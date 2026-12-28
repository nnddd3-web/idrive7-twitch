'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * irc_chat.js - anonymous read-only Twitch IRCv3 chat client (TLS port 6697).
 * Keeps the latest 60 messages in a ring buffer with Cyrillic + Latin text preserved
 * and boosts dark username colors for readability on the car's dark theme.
 *
 * Plain Node 8.
 */
const url = require('url');

const DEFAULT_HOST = 'irc.chat.twitch.tv';
const DEFAULT_PORT = 6697;
const MAX_MESSAGES = 60;

const PALETTE = [
    '#FF6B6B', '#4ECDC4', '#A78BFA', '#FBBF24', '#34D399',
    '#60A5FA', '#F472B6', '#FB923C', '#22D3EE', '#C084FC',
];

function unescapeTag(v) {
    return String(v || '')
        .replace(/\\s/g, ' ')
        .replace(/\\:/g, ';')
        .replace(/\\r/g, '')
        .replace(/\\n/g, ' ')
        .replace(/\\\\/g, '\\');
}

function hashColor(name) {
    let h = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
    return PALETTE[h % PALETTE.length];
}

function readableColor(hex, fallbackName) {
    const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || ''));
    if (!m) return hashColor(fallbackName);
    let r = parseInt(m[1].slice(0, 2), 16);
    let g = parseInt(m[1].slice(2, 4), 16);
    let b = parseInt(m[1].slice(4, 6), 16);
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma < 120) {
        const boost = 140 - luma;
        r = Math.min(255, Math.round(r + boost));
        g = Math.min(255, Math.round(g + boost));
        b = Math.min(255, Math.round(b + boost));
    }
    const h2 = (x) => ('0' + x.toString(16)).slice(-2);
    return '#' + h2(r) + h2(g) + h2(b);
}

function cleanChatText(s) {
    let t = String(s || '');
    // Strip CTCP ACTION wrapper (\x01ACTION ...\x01)
    t = t.replace(/^\x01ACTION\s+/i, '').replace(/\x01$/, '');
    // Remove control chars except space; collapse whitespace
    t = t.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
    return t.slice(0, 320);
}

/** Parse one IRCv3 line into { type: 'ping'|'privmsg'|'other', ... } */
function parseIrcLine(raw) {
    let line = String(raw || '').replace(/[\r\n]+$/, '');
    if (!line) return null;
    if (line.indexOf('PING ') === 0) {
        return { type: 'ping', token: line.slice(5) };
    }
    const tags = {};
    if (line[0] === '@') {
        const sp = line.indexOf(' ');
        if (sp < 0) return null;
        const pairs = line.slice(1, sp).split(';');
        for (let i = 0; i < pairs.length; i++) {
            const eq = pairs[i].indexOf('=');
            if (eq > 0) tags[pairs[i].slice(0, eq)] = unescapeTag(pairs[i].slice(eq + 1));
        }
        line = line.slice(sp + 1);
    }
    let prefix = '';
    if (line[0] === ':') {
        const sp = line.indexOf(' ');
        if (sp < 0) return null;
        prefix = line.slice(1, sp);
        line = line.slice(sp + 1);
    }
    const pm = /^PRIVMSG\s+#?([^\s]+)\s+:(.*)$/.exec(line);
    if (!pm) return { type: 'other', line };

    const login = prefix.split('!')[0] || 'viewer';
    const user = (tags['display-name'] || login).slice(0, 32);
    const text = cleanChatText(pm[2]);
    if (!text) return null;
    return {
        type: 'privmsg',
        msg: {
            id: tags.id || ('m' + Date.now() + '_' + Math.floor(Math.random() * 10000)),
            user,
            color: readableColor(tags.color, user),
            text,
            ts: Number(tags['tmi-sent-ts']) || Date.now(),
        },
    };
}

function parseIrcEndpoint(ircUrl) {
    if (!ircUrl) return { host: DEFAULT_HOST, port: DEFAULT_PORT, tls: true };
    try {
        const u = url.parse(ircUrl);
        const tls = u.protocol === 'ircs:' || u.protocol === 'https:' || u.protocol === 'tls:';
        const port = Number(u.port) || (tls ? DEFAULT_PORT : 6667);
        return { host: u.hostname || DEFAULT_HOST, port, tls };
    } catch (e) {
        return { host: DEFAULT_HOST, port: DEFAULT_PORT, tls: true };
    }
}

function createChat(o) {
    const opts = o || {};
    const nx = opts.nx;
    const log = opts.log || (() => {});
    const ep = parseIrcEndpoint(opts.ircUrl || process.env.TW_IRC_URL);
    const maxMessages = opts.maxMessages || MAX_MESSAGES;

    let channel = null;
    let sock = null;
    let active = false;
    let connected = false;
    let reconnectTimer = null;
    let retryMs = 1500;
    let buf = '';
    let messages = [];
    let nextId = 1;

    function destroySock() {
        connected = false;
        if (sock) {
            const s = sock;
            sock = null;
            try { s.removeAllListeners(); s.destroy(); } catch (e) { /* closed */ }
        }
    }

    function scheduleReconnect() {
        if (!active || !channel || reconnectTimer) return;
        const d = retryMs;
        retryMs = Math.min(15000, retryMs * 2);
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (active && channel) connect();
        }, d);
    }

    function connect() {
        destroySock();
        buf = '';
        let s;
        try {
            s = nx.socket({ host: ep.host, port: ep.port, tls: ep.tls });
        } catch (e) {
            log('irc connect error: ' + e.message);
            scheduleReconnect();
            return;
        }
        sock = s;
        const nick = 'justinfan' + (10000 + Math.floor(Math.random() * 80000));
        const onReady = () => {
            if (sock !== s) return;
            connected = true;
            retryMs = 1500;
            try {
                s.write('CAP REQ :twitch.tv/tags twitch.tv/commands\r\n');
                s.write('PASS SCHMOOPIIE\r\n');
                s.write('NICK ' + nick + '\r\n');
                s.write('JOIN #' + channel + '\r\n');
            } catch (e) { /* will trigger close */ }
        };
        if (ep.tls) s.on('secureConnect', onReady);
        else s.on('connect', onReady);

        s.on('data', (d) => {
            if (sock !== s) return;
            buf += d.toString('utf8');
            let idx;
            while ((idx = buf.indexOf('\n')) >= 0) {
                const raw = buf.slice(0, idx);
                buf = buf.slice(idx + 1);
                const parsed = parseIrcLine(raw);
                if (!parsed) continue;
                if (parsed.type === 'ping') {
                    try { s.write('PONG ' + parsed.token + '\r\n'); } catch (e) { /* ignore */ }
                } else if (parsed.type === 'privmsg' && parsed.msg) {
                    const m = parsed.msg;
                    m.seq = nextId++;
                    messages.push(m);
                    if (messages.length > maxMessages) messages.shift();
                }
            }
            if (buf.length > 65536) buf = '';
        });

        s.on('error', (e) => {
            if (sock !== s) return;
            log('irc error: ' + e.message);
        });
        s.on('close', () => {
            if (sock !== s) return;
            connected = false;
            sock = null;
            scheduleReconnect();
        });
    }

    function join(login) {
        const clean = String(login || '').trim().toLowerCase();
        if (!clean) return stop();
        if (active && channel === clean && sock) return;
        stop();
        channel = clean;
        active = true;
        messages = [];
        retryMs = 1500;
        connect();
    }

    function stop() {
        active = false;
        channel = null;
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
        destroySock();
    }

    function list() {
        return messages.slice();
    }

    function state() {
        return { channel, connected, count: messages.length };
    }

    return { join, stop, list, state };
}

module.exports = { createChat, parseIrcLine, readableColor, cleanChatText, MAX_MESSAGES };
