'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * player.js - manages tvh-player subprocess for live Twitch MPEG-TS streams.
 * Runs tvh-player as nobody (groups: video, mgu_alsa), writing I420 MGVF frames
 * to /dev/shm/mgu-video-nnddd3-twitch and audio to ALSA SmartXbar CarLife (source 287).
 *
 * Plain Node 8.
 */
const fs = require('fs');
const cp = require('child_process');

const VIDEO_PATH = '/dev/shm/mgu-video-nnddd3-twitch';
const VIDEO_SIZE = '1920x1080';
const PREBUFFER_MS = '1200';
const AUDIO_DEVICE = 'plug:smartx:CarLifeMedia_CF_48_STEREO';
const GROUPS = ['video', 'mgu_alsa'];
const RUN_AS = 'nobody';
const END = 0xffffffff;

function createPlayer(o) {
    const log = o.log || (() => {});
    const onEvent = o.onEvent || (() => {});
    const videoPath = o.videoPath || VIDEO_PATH;
    let cur = null;
    const st = { id: null, pid: null, running: false, open: null, decoder: null, audio: null, error: null, tick: null, end: null, exits: 0, stderr: [] };
    let src = null;
    let buf = Buffer.alloc(0);
    const early = new Map();
    let earlyPaused = false;
    const EARLY_MAX = 16 * 1024 * 1024;
    let want = 0;
    let frameId = 0;

    function emit(id, ev) {
        try { onEvent(id, ev); } catch (e) { log('player event: ' + e.message); }
    }

    function attach(readable) {
        src = readable;
        src.on('data', onData);
        src.on('error', (e) => log('stream pipe: ' + e.message));
    }

    function onData(d) {
        buf = buf.length ? Buffer.concat([buf, d]) : d;
        while (buf.length) {
            if (want === 0) {
                if (buf.length < 8) return;
                frameId = buf.readUInt32LE(0);
                const len = buf.readUInt32LE(4);
                buf = buf.slice(8);
                if (len === END) {
                    const c = cur;
                    if (c && c.id === frameId && !c.ended) {
                        c.ended = true;
                        if (c.child) { try { c.child.stdin.end(); } catch (e) { /* gone */ } }
                    } else if ((!c || frameId > c.id) && early.has(frameId)) {
                        early.get(frameId).ended = true;
                    }
                    continue;
                }
                want = len;
                if (want === 0) continue;
            }
            const n = Math.min(want, buf.length);
            const part = buf.slice(0, n);
            buf = buf.slice(n);
            want -= n;

            const c = cur;
            if (!c || frameId > c.id) {
                if (!early.has(frameId)) early.set(frameId, { parts: [], bytes: 0, ended: false });
                const e = early.get(frameId);
                if (e.bytes < EARLY_MAX) { e.parts.push(part); e.bytes += part.length; }
                if (e.bytes >= EARLY_MAX && !earlyPaused && src) { earlyPaused = true; src.pause(); }
                continue;
            }
            if (frameId < c.id || c.ended) continue;
            if (!c.child) {
                if (c.pendingBytes < EARLY_MAX) { c.pending.push(part); c.pendingBytes += part.length; }
                if (c.pendingBytes >= EARLY_MAX && !c.paused && src) { c.paused = true; src.pause(); }
                continue;
            }
            if (!c.child.stdin.write(part) && !c.paused && src) {
                c.paused = true;
                src.pause();
                c.child.stdin.once('drain', () => {
                    c.paused = false;
                    if (cur === c && src) src.resume();
                });
            }
        }
    }

    function lines(stream, fn) {
        let b = '';
        stream.setEncoding('utf8');
        stream.on('data', (d) => {
            b += d;
            let i;
            while ((i = b.indexOf('\n')) >= 0) { fn(b.slice(0, i)); b = b.slice(i + 1); }
            if (b.length > 65536) b = '';
        });
    }

    function removeVideo() {
        if (!cur) { try { fs.unlinkSync(videoPath); } catch (e) { /* none */ } }
    }

    function kill(c) {
        if (cur === c) {
            cur = null;
            st.running = false;
            if (c.paused && src) src.resume();
        }
        if (c.done) return Promise.resolve();
        if (!c.child) { c.done = true; return Promise.resolve(); }
        return new Promise((res) => {
            c.onEnded = res;
            try { c.child.stdio[3].write('quit\n'); } catch (e) { /* gone */ }
            try { c.child.stdin.destroy(); } catch (e) { /* gone */ }
            try { c.child.kill('SIGTERM'); } catch (e) { /* gone */ }
            const t = setTimeout(() => {
                log('player ' + c.id + ': SIGKILL after 6s');
                try { c.child.kill('SIGKILL'); } catch (e) { /* gone */ }
            }, 6000);
            const last = setTimeout(() => { if (c.finish) c.finish(null, 'SIGKILL'); }, 11000);
            const was = c.onEnded;
            c.onEnded = () => { clearTimeout(t); clearTimeout(last); removeVideo(); was(); };
        });
    }

    function failed(c, msg) {
        st.error = msg;
        log('player ' + c.id + ': ' + msg);
        c.done = true;
        if (cur === c) { cur = null; if (c.paused && src) src.resume(); }
        emit(c.id, { ev: 'error', error: msg });
        emit(c.id, { ev: 'exit', code: null, signal: null });
    }

    function spawn(c) {
        const id = c.id;
        if (!fs.existsSync(o.bin)) return failed(c, 'player missing: ' + o.bin);
        const env = Object.assign({
            HOME: '/tmp',
            PATH: o.path || '/usr/bin:/bin',
            MGU_VIDEO_PATH: videoPath,
            MGU_VIDEO_SIZE: VIDEO_SIZE,
            MGU_AUDIO: 'alsa:' + AUDIO_DEVICE,
            MGU_ALSA_US: '64000',
            MGU_PREBUFFER_MS: PREBUFFER_MS,
            MGU_GAIN_DB: '9',
            MGU_EVEN: '0',
        }, o.env || {}, c.env || {});
        if (o.uid != null && process.getuid && process.getuid() === 0) {
            env.MGU_RUN_AS = o.runAs || RUN_AS;
            env.MGU_GROUPS = (o.groups || GROUPS).join(',');
        }
        let child;
        try {
            child = cp.spawn(o.bin, o.args || [], { env, cwd: o.cwd || '/tmp', stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
        } catch (e) {
            return failed(c, 'player spawn failed: ' + e.message);
        }
        c.child = child;
        Object.assign(st, { pid: child.pid, running: true });
        log('player ' + id + ': started (pid ' + child.pid + ')');

        c.pending.forEach((b) => { try { child.stdin.write(b); } catch (e) { /* gone */ } });
        c.pending = [];
        c.pendingBytes = 0;
        if (c.ended) { try { child.stdin.end(); } catch (e) { /* gone */ } }
        c.lines.forEach((l) => { try { child.stdio[3].write(l); } catch (e) { /* gone */ } });
        c.lines = [];
        if (c.paused) { c.paused = false; if (src) src.resume(); }

        child.stdin.on('error', () => {});
        child.stdio[3].on('error', () => {});
        lines(child.stdout, (l) => {
            if (l.indexOf('MGU ') !== 0) return;
            let ev;
            try { ev = JSON.parse(l.slice(4)); } catch (e) { return; }
            if (cur === c) {
                if (ev.ev === 'open') st.open = ev;
                else if (ev.ev === 'decoder') st.decoder = ev;
                else if (ev.ev === 'audio') st.audio = ev;
                else if (ev.ev === 'tick') st.tick = ev;
                else if (ev.ev === 'error') st.error = ev.error;
                else if (ev.ev === 'end') st.end = ev;
                if (ev.ev !== 'tick') log('player ' + id + ': ' + l.slice(4));
            }
            emit(id, ev);
        });
        lines(child.stderr, (l) => {
            st.stderr.push(l);
            if (st.stderr.length > 8) st.stderr.shift();
            log('player ' + id + ': ' + l);
        });
        child.on('error', (e) => { if (!child.pid) finish(null, null, e.message); });
        child.on('exit', (code, sig) => finish(code, sig));

        function finish(code, sig, err) {
            if (c.done) return;
            c.done = true;
            if (cur === c) {
                cur = null;
                st.running = false;
                st.pid = null;
                st.exits++;
                if (err) st.error = 'player error: ' + err;
                removeVideo();
                if (c.paused && src) src.resume();
            }
            if (c.onEnded) c.onEnded();
            log('player ' + id + ': ended (' + (sig || 'code ' + code) + ')');
            emit(id, { ev: 'exit', code, signal: sig });
        }
        c.finish = finish;
    }

    function start(id, extraEnv) {
        const old = cur;
        const c = { id, env: extraEnv || null, child: null, ended: false, paused: false, done: false, pending: [], pendingBytes: 0, lines: [] };
        const e = early.get(id);
        if (e) { c.pending = e.parts; c.pendingBytes = e.bytes; c.ended = e.ended; }
        early.forEach((v, k) => { if (k <= id) early.delete(k); });
        if (earlyPaused) { earlyPaused = false; if (src) src.resume(); }
        cur = c;
        Object.assign(st, { id, pid: null, running: false, open: null, decoder: null, audio: null, error: null, tick: null, end: null });
        (old ? kill(old) : Promise.resolve()).then(() => { if (cur === c) spawn(c); });
    }

    function ctl(id, line) {
        if (!cur || cur.id !== id || cur.done) return;
        const l = String(line).replace(/\n/g, ' ') + '\n';
        if (!cur.child) { cur.lines.push(l); return; }
        try { cur.child.stdio[3].write(l); } catch (e) { /* gone */ }
    }

    function stop(id) { return (cur && cur.id === id) ? kill(cur) : Promise.resolve(); }
    function stopAll() { return cur ? kill(cur) : Promise.resolve(); }
    function killSync() {
        if (cur && cur.child) { try { cur.child.kill('SIGKILL'); } catch (e) { /* gone */ } }
        cur = null;
        try { fs.unlinkSync(videoPath); } catch (e) { /* none */ }
    }

    function state() {
        return {
            id: st.id, running: st.running, pid: st.pid, open: st.open,
            decoder: st.decoder, audio: st.audio, tick: st.tick || null, end: st.end || null,
            error: st.error, exits: st.exits, videoPath, stderr: st.stderr.slice(-3),
        };
    }

    return { attach, start, ctl, stop, stopAll, killSync, state };
}

module.exports = { createPlayer, VIDEO_PATH, AUDIO_DEVICE, GROUPS };
