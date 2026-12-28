'use strict';
/**
 * fullview.js - full 1920x720 mgu-render/1 layer for the Twitch player
 * (1600x600 logical coordinates at scale = 1.2).
 * Supports both Split View (1066x600 video + 534x600 chat) and Fullscreen View (1600x600 video),
 * touch targets, and FrontCCU rotary controller turn/press/tilt events.
 *
 * Node 8.
 */
const SCREEN_W = 1920;
const SCREEN_H = 720;
const KEEPALIVE_MS = 800;
const TILT = { 1: 'N', 2: 'N', 4: 'E', 5: 'E', 7: 'S', 8: 'S', 10: 'W', 11: 'W' };

function createFullView(o) {
    const log = o.log;
    const scale = SCREEN_W / o.W;
    const H = Math.round(SCREEN_H / scale);
    if (o.off) {
        return { H, scale, touch() {}, update() {}, shown: () => false, video() {}, draw: () => [] };
    }
    const gpu = new o.RenderClient(o.appId, log, { native: true });
    const rec = new o.Recorder(o.W, H, { textScale: scale });
    let ready = false;
    let want = false;
    let shown = false;
    let targets = [];
    let lastFrame = 0;
    let down = null;
    let lastCcu = null;

    gpu.on('ready', () => {
        ready = !!(gpu.native && gpu.info && gpu.info.video);
        if (!ready) { log.warn('fullview: renderer has no video support'); return; }
        gpu.place({ x: 0, y: 0, w: SCREEN_W, h: SCREEN_H, scale, ox: 0, oy: 0 });
        gpu.claimed = null;
        if (shown) {
            gpu.claim([{ x: 0, y: 0, w: o.W, h: H }]);
            gpu.show(true);
            gpu.grab(true);
        }
    });
    gpu.on('close', () => { ready = false; });
    gpu.on('closed', () => {
        if (shown) log.info('fullview: hidden by renderer');
        shown = false;
        gpu.grab(false);
    });

    function touch(phase, x, y) {
        if (!shown) return;
        let took = false;
        try { took = o.onTouch && o.onTouch(phase, x, y) === true; }
        catch (e) { log.warn('fullview touch: ' + e.message); }
        if (took) { down = null; return; }
        const inside = (r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
        if (phase === 1) down = targets.find(inside) || null;
        else if (phase === 3) {
            const t = down;
            down = null;
            if (t && inside(t)) {
                try { t.run(); } catch (e) { log.warn('fullview tap ' + t.key + ': ' + e.message); }
            } else if (o.onMiss) {
                try { o.onMiss(x, y); } catch (e) { log.warn('fullview miss: ' + e.message); }
            }
        }
    }
    gpu.on('touch', touch);

    gpu.on('ccu', (c) => {
        const k = Number(c.frontRotaryEncoderOperation);
        const pb = Number(c.frontRotaryEncoderPushButton);
        const df = Number(c.frontRotaryEncoderDeflection);
        const L = lastCcu;
        lastCcu = { k, pb, df };
        if (!L || (pb === 15 && df === 15) || !o.onCcu) return;
        let d = ((k - L.k + 32768) & 0xffff) - 32768;
        if (!isFinite(d) || Math.abs(d) > 64) d = 0;
        const isDown = (x) => x === 1 || x === 2;
        const press = isDown(pb) && !isDown(L.pb);
        const tilt = TILT[df] && TILT[L.df] !== TILT[df] ? TILT[df] : null;
        if (d || press || tilt) o.onCcu({ turn: d, press, tilt });
    });

    gpu.connect();

    function apply(on) {
        if (on === shown) return;
        shown = on;
        log.info('fullview: ' + (on ? 'shown' : 'hidden'));
        if (!ready) return;
        if (on) {
            gpu.claim([{ x: 0, y: 0, w: o.W, h: H }]);
            gpu.show(true);
            gpu.grab(true);
            lastCcu = null;
        } else {
            gpu.grab(false);
            gpu.claim([]);
            gpu.show(false);
            down = null;
        }
    }

    return {
        H,
        scale,
        touch,
        update(w) { want = !!w; apply(want && ready); },
        shown: () => shown,
        video(id, file) { return gpu.video(id, file); },
        draw(fn) {
            if (!shown) return [];
            const now = Date.now();
            if (gpu.waiting && now - lastFrame < KEEPALIVE_MS) return targets;
            rec.reset();
            rec.fv = [];
            fn(rec, H);
            targets = rec.fv;
            gpu.frame(rec);
            lastFrame = now;
            return targets;
        },
    };
}

module.exports = { createFullView };
