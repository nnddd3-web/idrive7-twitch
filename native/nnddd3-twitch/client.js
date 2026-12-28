'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * client.js - network worker child process for nnddd3-twitch.
 * Runs as internet UID 13279 (routed through mgu-uplink, never root).
 * Handles Twitch GraphQL, Usher HLS master resolution, live MPEG-TS segments
 * (sent to service.js on fd 4), anonymous TLS IRC chat, and JPEG thumbnail decoding.
 *
 * Plain Node 8.
 */
const net = require('net');
const { createNet } = require('./netx');
const { createTwitch, cleanLogin } = require('./twitch');
const { openLiveHls } = require('./hls_live');
const { createChat } = require('./irc_chat');
const { cover } = require('./art');

const send = (m) => { try { if (process.connected) process.send(m); } catch (e) { /* parent gone */ } };
const log = (line) => send({ ev: 'log', line });

const nx = createNet({
    leasePath: process.env.TW_LEASE || undefined,
    systemDns: process.env.TW_SYSTEM_DNS === '1',
});
const tw = createTwitch({
    nx,
    log,
    gqlUrl: process.env.TW_GQL_URL || undefined,
    usherUrl: process.env.TW_USHER_URL || undefined,
});
const chat = createChat({
    nx,
    log,
    ircUrl: process.env.TW_IRC_URL || undefined,
});

/* ---------- binary stream pipe to parent (fd 4) ---------- */
let pipe = null;
try {
    pipe = new net.Socket({ fd: 4, readable: false, writable: true });
    pipe.on('error', (e) => log('stream pipe: ' + e.message));
} catch (e) {
    log('no stream pipe: ' + e.message);
}
function frame(id, len) {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(id >>> 0, 0);
    h.writeUInt32LE(len >>> 0, 4);
    return h;
}

/* ---------- playback state ---------- */
let streamId = 0;
let hls = null;
let prefs = { gain: 9, even: false };
let reconnectTimer = null;
let paused = false;
const pb = {
    state: 'idle',    // idle | loading | playing | buffering | paused | error
    login: null,
    displayName: null,
    title: '',
    game: '',
    viewers: 0,
    quality: '720p60',
    actualQuality: null,
    audioOnly: false,
    variants: [],
    error: null,
};

function sendPlayback() {
    send({ ev: 'playback', status: Object.assign({}, pb) });
}
function sendChat() {
    send({ ev: 'chat', chat: { state: chat.state(), messages: chat.list() } });
}
setInterval(() => {
    if (pb.login && pb.state !== 'idle') sendChat();
}, 450);

function stopPlayback() {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (hls) { try { hls.stop(); } catch (e) { /* ignore */ } hls = null; }
    if (streamId) {
        if (pipe) { try { pipe.write(frame(streamId, 0xffffffff)); } catch (e) { /* ignore */ } }
        send({ ev: 'player-stop', id: streamId });
    }
    chat.stop();
    paused = false;
    Object.assign(pb, {
        state: 'idle', login: null, displayName: null, title: '', game: '',
        viewers: 0, actualQuality: null, audioOnly: false, variants: [], error: null,
    });
    sendPlayback();
    sendChat();
}

function applyPrefs(p) {
    prefs = {
        gain: isFinite(Number(p && p.gain)) ? Math.max(0, Math.min(15, Number(p.gain))) : 9,
        even: !!(p && p.even),
    };
    if (streamId && pb.state !== 'idle') {
        send({ ev: 'player-ctl', id: streamId, line: 'gain ' + prefs.gain });
        send({ ev: 'player-ctl', id: streamId, line: 'even ' + (prefs.even ? 'on' : 'off') });
    }
}

async function startStream(info) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (hls) { try { hls.stop(); } catch (e) { /* ignore */ } hls = null; }

    const login = cleanLogin(info.login);
    if (!login) {
        pb.state = 'error';
        pb.error = 'Некорректный логин канала';
        sendPlayback();
        return;
    }

    const myId = ++streamId;
    paused = false;
    Object.assign(pb, {
        state: 'loading',
        login,
        displayName: info.displayName || pb.displayName || login,
        title: info.title !== undefined ? String(info.title || '') : pb.title,
        game: info.game !== undefined ? String(info.game || '') : pb.game,
        viewers: info.viewers !== undefined ? Number(info.viewers) || 0 : pb.viewers,
        quality: info.quality || pb.quality || '720p60',
        actualQuality: null,
        audioOnly: info.quality === 'audio_only',
        error: null,
    });
    sendPlayback();
    chat.join(login);
    sendChat();

    try {
        const resolved = await tw.resolveStream(login, pb.quality);
        if (myId !== streamId) return;
        pb.variants = resolved.variants;
        pb.actualQuality = resolved.variant.name;
        pb.audioOnly = !!resolved.variant.audioOnly;
        sendPlayback();

        send({
            ev: 'player-start',
            id: myId,
            env: { MGU_GAIN_DB: String(prefs.gain), MGU_EVEN: prefs.even ? '1' : '0' },
        });

        const h = openLiveHls({
            nx,
            log,
            url: resolved.variant.url,
            pollMs: Number(process.env.TW_POLL_MS) || undefined,
            retryForMs: Number(process.env.TW_RETRY_FOR_MS) || undefined,
            write(buf) {
                if (myId !== streamId || !pipe) return true;
                pipe.write(frame(myId, buf.length));
                return pipe.write(buf);
            },
            drain(fn) {
                if (pipe) pipe.once('drain', fn);
                else fn();
            },
        });
        hls = h;
        h.on('info', () => {
            if (myId !== streamId) return;
            log('stream ' + login + ' (' + pb.actualQuality + ') playlist ready');
        });
        h.on('end', () => {
            if (myId !== streamId) return;
            if (pipe) { try { pipe.write(frame(myId, 0xffffffff)); } catch (e) { /* ignore */ } }
        });
        h.on('error', (e) => {
            if (myId !== streamId) return;
            log('hls error: ' + e.message);
            if (e.lost) {
                // Re-resolve Usher token once stream playlist expired
                pb.state = 'buffering';
                pb.error = 'Переподключение...';
                sendPlayback();
                reconnectTimer = setTimeout(() => {
                    if (myId === streamId) startStream(Object.assign({}, pb, { login }));
                }, 2000);
            } else {
                pb.state = 'error';
                pb.error = offlineErr(e);
                sendPlayback();
            }
        });
    } catch (e) {
        if (myId !== streamId) return;
        pb.state = 'error';
        pb.error = offlineErr(e);
        log('resolve error: ' + e.message);
        sendPlayback();
    }
}

function offlineErr(e) {
    if (e && (e.code === 'EOFFLINE' || e.code === 'ENODNS')) {
        return 'Нет интернета: проверьте подключение в MGU Store';
    }
    return String(e && e.message || e);
}

async function handleAsk(what, m) {
    if (what === 'top') return { items: await tw.topStreams(m.lang || 'ru', m.first || 24) };
    if (what === 'categories') return { items: await tw.topCategories(m.first || 16) };
    if (what === 'category') return { name: m.name, items: await tw.categoryStreams(m.name, m.lang || 'ru', m.first || 24) };
    if (what === 'search') return await tw.search(m.q || '');
    if (what === 'favorites') return { items: await tw.favoritesStatus(m.logins || []) };
    if (what === 'user') return { item: await tw.userInfo(m.login || '') };
    if (what === 'art') {
        const w = Math.max(16, Math.min(640, Number(m.w) || 320));
        const h = Math.max(16, Math.min(480, Number(m.h) || 180));
        const res = await nx.request({
            method: 'GET',
            url: String(m.url || ''),
            headers: { 'User-Agent': 'Mozilla/5.0' },
            timeoutMs: 10000,
            maxBytes: 2 * 1024 * 1024,
        });
        if (res.status < 200 || res.status >= 300) throw new Error('art HTTP ' + res.status);
        const rgba = cover(res.body, w, h);
        return { w, h, img: rgba.toString('base64') };
    }
    throw new Error('unknown ask: ' + what);
}

process.on('message', (m) => {
    if (!m || typeof m !== 'object') return;
    if (m.op === 'ask') {
        handleAsk(m.what, m).then(
            (value) => send({ ev: 'answer', id: m.id, ok: true, value }),
            (e) => send({ ev: 'answer', id: m.id, ok: false, error: offlineErr(e) })
        );
    } else if (m.op === 'play') {
        startStream(m);
    } else if (m.op === 'quality') {
        if (pb.login) startStream(Object.assign({}, pb, { quality: m.quality || '720p60' }));
    } else if (m.op === 'pause') {
        if (streamId && pb.state !== 'idle') {
            paused = true;
            pb.state = 'paused';
            send({ ev: 'player-ctl', id: streamId, line: 'pause' });
            sendPlayback();
        }
    } else if (m.op === 'resume') {
        if (streamId && pb.state !== 'idle') {
            paused = false;
            pb.state = 'playing';
            send({ ev: 'player-ctl', id: streamId, line: 'resume' });
            sendPlayback();
        }
    } else if (m.op === 'playback-stop') {
        stopPlayback();
    } else if (m.op === 'prefs') {
        applyPrefs(m.prefs);
    } else if (m.op === 'player' && m.id === streamId && m.ev) {
        const ev = m.ev;
        if (ev.ev === 'tick') {
            if (paused) pb.state = 'paused';
            else if (ev.buffering) pb.state = 'buffering';
            else if (pb.state !== 'error') pb.state = 'playing';
            sendPlayback();
        } else if (ev.ev === 'open' && !paused) {
            pb.state = 'playing';
            sendPlayback();
        } else if (ev.ev === 'error') {
            pb.state = 'error';
            pb.error = String(ev.error || 'Ошибка плеера');
            sendPlayback();
        }
    }
});

process.on('SIGTERM', () => { stopPlayback(); process.exit(0); });
send({ ev: 'ready', uid: process.getuid ? process.getuid() : null });
