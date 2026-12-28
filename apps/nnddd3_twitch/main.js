'use strict';
/**
 * main.js - Twitch client for BMW iDrive 7 (MGU).
 * Video and audio play both while parked and while driving.
 * Supports switchable Split View (1280x720 video + 640x720 live IRC chat)
 * and Fullscreen Video (1920x720, 16:9 or zoomed fill).
 *
 * Node 8 only: no ?. ?? object spread, class fields or optional catch binding.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const FS = require('./kit/fullscreen');
const G = require('./kit/gauges');
const record = require('./kit/record');
const { RenderClient } = require('./kit/renderd');
const svc = require('./svc');
const { createStore } = require('./store');
const { createUi } = require('./ui');
const { createCarAudio } = require('./caraudio');
const { createFullView } = require('./fullview');
const { createLifecycle } = require('./lifecycle');

const VERSION = '0.1.1';
const W = 1600, H = 520;
const VID = 8;
const VIDEO_FILE = '/dev/shm/mgu-video-nnddd3-twitch';
const WHEEL_IFACE = 'de.bmw.infotainment.controlelements.SteeringWheelPushButton';
const WHEEL_FIELD = 'statusSearchSwitch1';
const CDS_IFACE = 'de.bmw.infotainment.vehicle.CDS';
const CDS_RPM_FIELD = 'statusEngineSpeed2';

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const guard = (name, fn) => function () {
            try { return fn.apply(this, arguments); }
            catch (e) { log.error('error in ' + name + ': ' + (e && e.stack || e)); return undefined; }
        };

        try {
            // Built-in kit fonts automatically route Cyrillic (\u0400..\u04ff) to cyrillic.json
            const B = { font: 'bold', literal: true };
            const M = { font: 'label', literal: true };

            const store = createStore({ ask: svc.ask, setImage: record.setImage, settings, log });
            const S = store.S;
            const sendPrefs = () => svc.ask({
                cmd: 'prefs',
                gain: Number(settings.get('gain')) || 9,
                even: settings.get('even') === true,
            }).catch(() => {});

            settings.onChange(guard('settings', (k) => {
                if (k === 'gain' || k === 'even') sendPrefs();
                if (k === 'lang') {
                    S.lang = settings.get('lang') === 'all' ? 'all' : 'ru';
                    store.loadTop(true);
                }
                if (k === 'quality' && store.active()) {
                    store.setQuality(settings.get('quality') || '720p60');
                }
            }));

            /* ---------- car audio (SmartXbar 287 -> MediaSink_Front 1024) ---------- */
            const audio = createCarAudio(ctx.signals, log, path.join(ctx.dataDir, 'audio.json'));
            const audioSync = () => audio.want(store.playing());
            process.once('exit', () => { try { audio.want(false); } catch (e) { /* exiting */ } });

            /* ---------- lifecycle: minimize modes + 12V battery guard ---------- */
            const lc = createLifecycle({
                store,
                settings,
                log,
                isForeground: () => !!(ui.isVisible('MAIN') || ui.isVisible('SETTINGS')),
            });
            if (ctx.signals && ctx.signals.watch) {
                const rh = {};
                rh[CDS_RPM_FIELD] = guard('rpm', (v) => lc.onEngineSpeed(v));
                ctx.signals.watch(CDS_IFACE, '1', rh, log).catch(() => {});
            }

            /* ---------- steering wheel next/previous stream ---------- */
            let wheelDown = 0;
            function onWheel(v) {
                const val = v && typeof v === 'object' ? v.operationPushButtonAudioAutomaticTuningSteeringWheel : v;
                if (typeof val !== 'string') return;
                if (/SKIP_RECHTS/.test(val)) { wheelDown = 1; return; }
                if (/SKIP_LINKS/.test(val)) { wheelDown = -1; return; }
                if (/KEINE_AKTION/.test(val) && wheelDown) {
                    const dir = wheelDown;
                    wheelDown = 0;
                    lc.touchActivity();
                    if (settings.get('wheel') !== false && store.playing()) store.stepStream(dir);
                }
            }
            if (ctx.signals && ctx.signals.watch) {
                const h = {};
                h[WHEEL_FIELD] = guard('wheel', onWheel);
                ctx.signals.watch(WHEEL_IFACE, '1', h, log).catch(() => {});
            }

            /* ---------- periodic poll + initial browse load ---------- */
            let lastPoll = 0;
            setInterval(guard('poll', () => {
                lc.tick();
                const iv = lc.pollIntervalMs();
                const t = Date.now();
                if (iv <= 0 || t - lastPoll < iv) return;
                lastPoll = t;
                store.poll().then(guard('after poll', audioSync));
            }), 250);
            store.poll().then(guard('after poll', audioSync));
            store.loadTop(true);
            setTimeout(sendPrefs, 1500);

            /* ---------- shared video file registration ---------- */
            let videoIno = null;
            function videoReady() {
                const g = ctx.display && ctx.display.gpu;
                if (!g || !g.ready || !g.native || !g.info || !g.info.video) return false;
                let ino = null;
                try { ino = fs.statSync(VIDEO_FILE).ino; } catch (e) { /* not created yet */ }
                if (ino == null) return false;
                if (ino !== videoIno) {
                    g.video(VID, VIDEO_FILE);
                    fv.video(VID, VIDEO_FILE);
                    videoIno = ino;
                    log.info('video: ' + VIDEO_FILE + ' (inode ' + ino + ')');
                }
                return true;
            }

            /* ---------- touch target helper ---------- */
            const wrapBtn = (key, fn) => guard(key, function () {
                lc.touchActivity();
                return fn.apply(this, arguments);
            });
            const btn = (cv, key, x, y, w, h, fn, r) => (
                cv.fv
                    ? (cv.fv.push({ key, x: x - 4, y: y - 4, w: w + 8, h: h + 8, run: wrapBtn(key, fn) }), cv)
                    : FS.button(cv, key, x, y, w, h, wrapBtn(key, fn), { r: r != null ? r : 14, slop: 4 })
            );

            /* ---------- full-screen player layer (1920x720) ---------- */
            const fv = createFullView({
                RenderClient,
                Recorder: record.Recorder,
                appId: 'nnddd3_twitch',
                log,
                W,
                off: 'MGU_EMU_CLOSED' in process.env,
                onMiss: () => { lc.touchActivity(); if (!S.chatOpen) S.overlayUntil = Date.now() + 6000; },
                onCcu: guard('controller', (c) => {
                    lc.touchActivity();
                    S.overlayUntil = Date.now() + 6000;
                    if (c.press) store.pauseResume();
                    if (c.tilt === 'W') store.back();
                    else if (c.tilt === 'E') store.toggleChat();
                    else if (c.tilt === 'N') store.stepStream(-1);
                    else if (c.tilt === 'S') store.stepStream(1);
                    if (c.turn) store.toggleChat();
                }),
            });

            if (typeof ctx.onTouch === 'function') {
                ctx.onTouch(guard('touch', (phase, x, y) => {
                    const pl = ctx.display && ctx.display.place;
                    if (!fv.shown() || !pl) return false;
                    const sx = (pl.x || 0) + (pl.ox || 0) + x * pl.scale;
                    const sy = (pl.y || 0) + (pl.oy || 0) + y * pl.scale;
                    fv.touch(phase, sx / fv.scale, sy / fv.scale);
                    return true;
                }));
            }

            const fvWanted = () => S.page === 'player' && ui.isVisible('MAIN') && !ui.isVisible('SETTINGS') && (!ui.hasFocus || ui.hasFocus('MAIN'));
            let pageHidden = false;
            function syncFull() {
                fv.update(fvWanted());
                const g = ctx.display && ctx.display.gpu;
                if (!g) return;
                const hide = fv.shown();
                if (hide && g.visible) { g.show(false); pageHidden = true; }
                else if (!hide && pageHidden) {
                    pageHidden = false;
                    if (typeof ctx.display._syncVisible === 'function') ctx.display._syncVisible();
                    else g.show(true);
                }
            }
            ui.onVisible(guard('fullview', () => {
                syncFull();
                lc.tick();
                if (ui.isVisible('MAIN')) {
                    lastPoll = Date.now();
                    store.poll().then(guard('after poll', audioSync));
                }
            }));
            setInterval(guard('fullview', syncFull), 500);

            /* ---------- UI + HMI fallback buttons ---------- */
            const ui2 = createUi({
                store, B, M, btn,
                env: { W, VID, version: VERSION, videoReady },
            });

            FS.setup(ctx);
            ui.onClick('BTN_TOP', wrapBtn('top', () => store.goTop()));
            ui.onClick('BTN_FAV', wrapBtn('fav', () => store.goFavorites()));
            ui.onClick('BTN_NOW', wrapBtn('now', () => {
                if (store.active()) { S.page = 'player'; S.overlayUntil = Date.now() + 6000; }
            }));
            ui.onClick('BTN_CHAT', wrapBtn('chat', () => store.toggleChat()));
            ui.onClick('BTN_STOP', wrapBtn('stop', () => store.stop()));
            if (typeof ctx.onBack === 'function') ctx.onBack(wrapBtn('back', () => store.back()));
            if (typeof ctx.onScroll === 'function') ctx.onScroll(wrapBtn('scroll', (dy) => ui2.scroll(dy)));

            /* ---------- frame loop ---------- */
            ctx.loop('MAIN', 10, guard('draw', async () => {
                const cv = ctx.canvas(W, H);
                const A = FS.area(cv);
                const fullH = H + (cv.extra || 0);
                if (cv.chrome) G.frame(cv, ctx.theme(), ['Twitch'], 0, []);
                syncFull();
                if (S.page === 'player' && fv.shown()) {
                    fv.draw((rec, FH) => ui2.drawPlayer(rec, W, FH));
                } else if (S.page === 'player') {
                    ui2.drawPlayer(cv, W, fullH);
                } else {
                    ui2.draw(cv, A, fullH);
                }
                await ui.image('MAIN_GFX', cv);
            }));

            log.info('nnddd3_twitch started ' + VERSION);
        } catch (e) {
            log.error('start: ' + (e && e.stack || e));
        }
    },
});
