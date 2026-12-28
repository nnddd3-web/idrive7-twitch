'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * hls_live.js - sliding-window live HLS reader feeding complete MPEG-TS segments to tvh-player.
 * Tracks #EXT-X-MEDIA-SEQUENCE explicitly to prevent duplicate or skipped segments.
 * Verifies the 0x47 MPEG-TS sync byte on downloaded segments and bounds RAM buffering
 * near the live edge (12 MiB / 20 s).
 *
 * Plain Node 8.
 */
const url = require('url');
const EventEmitter = require('events');

const AHEAD_BYTES = 12 * 1024 * 1024;
const AHEAD_SECONDS = 20;
const RETRY_FOR_MS = 25000;
const POLL_MS = 1200;

function parseMediaPlaylist(text) {
    const out = { sequence: 0, target: 2, endlist: false, segments: [] };
    const lines = String(text || '').split(/\r?\n/);
    let dur = null;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i].trim();
        if (!l) continue;
        if (l[0] === '#') {
            if (l.indexOf('#EXT-X-MEDIA-SEQUENCE:') === 0) {
                out.sequence = parseInt(l.slice(22), 10) || 0;
            } else if (l.indexOf('#EXT-X-TARGETDURATION:') === 0) {
                out.target = parseFloat(l.slice(22)) || 2;
            } else if (l.indexOf('#EXT-X-ENDLIST') === 0) {
                out.endlist = true;
            } else if (l.indexOf('#EXTINF:') === 0) {
                dur = parseFloat(l.slice(8)) || 2;
            }
            continue;
        }
        if (dur !== null) {
            out.segments.push({ uri: l, dur });
            dur = null;
        }
    }
    return out;
}

function openLiveHls(o) {
    const ev = new EventEmitter();
    const nx = o.nx;
    const log = o.log || (() => {});
    const now = o.now || Date.now;
    const pollMs = o.pollMs || POLL_MS;
    const retryForMs = o.retryForMs || RETRY_FOR_MS;
    const maxBytes = o.maxBytes || AHEAD_BYTES;
    const maxSeconds = o.maxSeconds || AHEAD_SECONDS;
    const headers = Object.assign({ 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' }, o.headers || {});

    let stopped = false;
    let blocked = false;
    let fetching = false;
    let timer = null;
    let lastSeq = null;
    let endlist = false;
    const queue = [];
    const st = {
        lastSeq: null,
        segments: 0,
        bytes: 0,
        dropped: 0,
        queuedBytes: 0,
        queuedSeconds: 0,
        endlist: false,
    };

    const wait = (ms) => new Promise((res) => {
        if (stopped) return res();
        timer = setTimeout(() => { timer = null; res(); }, ms);
    });

    function fail(err, lost) {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        timer = null;
        queue.length = 0;
        st.queuedBytes = 0;
        st.queuedSeconds = 0;
        err.lost = !!lost;
        ev.emit('error', err);
    }

    async function get(target, what, limit) {
        const t0 = now();
        let delay = 500;
        let lastErr = null;
        while (!stopped) {
            try {
                const r = await nx.request({
                    method: 'GET',
                    url: target,
                    headers,
                    timeoutMs: 12000,
                    maxBytes: limit || 8 * 1024 * 1024,
                });
                if (r.status >= 200 && r.status < 300) return r.body;
                if (r.status === 404 || r.status === 410 || r.status === 403) {
                    const e = new Error(what + ': HTTP ' + r.status);
                    e.lost = true;
                    throw e;
                }
                lastErr = new Error(what + ': HTTP ' + r.status);
            } catch (e) {
                if (e.lost || stopped) throw e;
                lastErr = e;
            }
            if (now() - t0 > retryForMs) throw lastErr || new Error(what + ' failed');
            log('hls_live: ' + (lastErr ? lastErr.message : 'retry') + ', wait ' + delay + ' ms');
            await wait(delay);
            delay = Math.min(5000, delay * 2);
        }
        const se = new Error('stopped');
        se.stopped = true;
        throw se;
    }

    function dropOldestIfOverflow() {
        while (queue.length > 1 && (st.queuedBytes > maxBytes || st.queuedSeconds > maxSeconds)) {
            const old = queue.shift();
            st.queuedBytes -= old.buf.length;
            st.queuedSeconds -= old.dur;
            st.dropped++;
        }
    }

    function pump() {
        while (!stopped && !blocked && queue.length) {
            const q = queue.shift();
            st.queuedBytes -= q.buf.length;
            st.queuedSeconds -= q.dur;
            if (!o.write(q.buf)) {
                blocked = true;
                o.drain(() => { blocked = false; pump(); });
            }
        }
        if (!stopped && endlist && !queue.length && !blocked) {
            stopped = true;
            ev.emit('end');
        }
    }

    async function loop() {
        if (fetching || stopped) return;
        fetching = true;
        try {
            let started = false;
            while (!stopped && !endlist) {
                const body = await get(o.url, 'playlist', 2 * 1024 * 1024);
                if (stopped) break;
                const p = parseMediaPlaylist(body.toString('utf8'));
                endlist = p.endlist;
                st.endlist = endlist;

                let toFetch = [];
                if (!started) {
                    started = true;
                    const startIdx = Math.max(0, p.segments.length - 3);
                    for (let i = startIdx; i < p.segments.length; i++) {
                        toFetch.push({ seq: p.sequence + i, uri: p.segments[i].uri, dur: p.segments[i].dur });
                    }
                    if (!toFetch.length && p.sequence > 0) lastSeq = p.sequence - 1;
                    ev.emit('info', { sequence: p.sequence, count: p.segments.length, target: p.target, endlist });
                } else {
                    for (let i = 0; i < p.segments.length; i++) {
                        const seq = p.sequence + i;
                        if (lastSeq === null || seq > lastSeq) {
                            toFetch.push({ seq, uri: p.segments[i].uri, dur: p.segments[i].dur });
                        }
                    }
                }

                for (let i = 0; i < toFetch.length && !stopped; i++) {
                    const seg = toFetch[i];
                    const segUrl = url.resolve(o.url, seg.uri);
                    let buf;
                    try {
                        buf = await get(segUrl, 'seg ' + seg.seq, 24 * 1024 * 1024);
                    } catch (e) {
                        if (stopped) break;
                        // A single expired segment in a sliding window shouldn't kill the whole live stream
                        if (e.lost && toFetch.length > 1) {
                            log('hls_live: skipped expired seg ' + seg.seq);
                            lastSeq = seg.seq;
                            st.lastSeq = lastSeq;
                            continue;
                        }
                        throw e;
                    }
                    if (stopped) break;
                    lastSeq = seg.seq;
                    st.lastSeq = lastSeq;
                    if (!buf || !buf.length || buf[0] !== 0x47) {
                        log('hls_live: ignored non-TS segment ' + seg.seq);
                        continue;
                    }
                    st.segments++;
                    st.bytes += buf.length;
                    queue.push({ seq: seg.seq, buf, dur: seg.dur });
                    st.queuedBytes += buf.length;
                    st.queuedSeconds += seg.dur;
                    dropOldestIfOverflow();
                    pump();
                }

                if (!stopped && !endlist) {
                    const delay = Math.max(800, Math.min(2500, pollMs));
                    await wait(delay);
                }
            }
        } catch (e) {
            if (!e.stopped) fail(e, !!e.lost);
        } finally {
            fetching = false;
        }
        if (!stopped) pump();
    }

    loop();

    ev.stop = () => {
        stopped = true;
        clearTimeout(timer);
        timer = null;
        queue.length = 0;
        st.queuedBytes = 0;
        st.queuedSeconds = 0;
    };
    ev.state = () => Object.assign({}, st);
    return ev;
}

module.exports = { openLiveHls, parseMediaPlaylist, AHEAD_BYTES, AHEAD_SECONDS };
