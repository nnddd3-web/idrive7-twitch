'use strict';
/**
 * lifecycle.js - manages minimize/background behavior and 12V battery protection
 * when the engine is off on BMW iDrive 7.
 *
 * Node 8 only: no ?. ?? object spread, class fields or optional catch binding.
 */
function createLifecycle(o) {
    const store = o.store;
    const settings = o.settings;
    const log = o.log || { info() {}, warn() {}, error() {} };
    const isForeground = o.isForeground || (() => true);
    const now = o.now || Date.now;
    const hideDebounceMs = o.hideDebounceMs != null ? o.hideDebounceMs : 1500;

    let fg = !!isForeground();
    let hiddenSince = null;
    let bgApplied = false;
    let restorableQuality = null;
    let rpm = null;
    let lastActiveAt = now();

    function touchActivity() {
        lastActiveAt = now();
    }

    function onEngineSpeed(v) {
        const raw = v && typeof v === 'object' ? v.actualValueRPMEngineCrankshaft : v;
        if (typeof raw !== 'number' || !isFinite(raw) || raw < 0 || raw >= 65535) return;
        rpm = raw * 0.25;
        if (rpm > 300) lastActiveAt = now();
    }

    function tick() {
        const curFg = !!isForeground();
        fg = curFg;
        if (rpm !== null && rpm > 300) lastActiveAt = now();

        if (curFg) {
            hiddenSince = null;
            bgApplied = false;
            if (restorableQuality) {
                const q = restorableQuality;
                restorableQuality = null;
                if (store.active() && store.pb().quality === 'audio_only') {
                    log.info('foreground: restoring quality ' + q);
                    store.setQuality(q);
                }
            }
        } else {
            if (hiddenSince === null) hiddenSince = now();
            if (!bgApplied && now() - hiddenSince >= hideDebounceMs) {
                bgApplied = true;
                const mode = settings.get('bgMode') || 'stop';
                if (mode === 'stop' && store.active()) {
                    log.info('minimized: stopping stream');
                    store.stop();
                } else if (mode === 'audio' && store.playing() && store.pb().quality !== 'audio_only') {
                    restorableQuality = store.pb().quality || settings.get('quality') || '720p60';
                    log.info('minimized: switching to audio_only (was ' + restorableQuality + ')');
                    store.setQuality('audio_only');
                }
            }
        }

        const limitMin = Number(settings.get('parkStopMin'));
        if (limitMin > 0 && store.active() && rpm !== null && rpm <= 300 && (now() - lastActiveAt >= limitMin * 60000)) {
            lastActiveAt = now();
            restorableQuality = null;
            log.info('battery guard: stopping stream after ' + limitMin + ' min engine off');
            store.stop();
            store.say('Автостоп: ' + limitMin + ' мин на заглушенном авто (защита АКБ)', 6000);
        }
    }

    function pollIntervalMs() {
        const curFg = !!isForeground();
        if (curFg) return store.active() ? 450 : 950;
        if (!bgApplied) return 500;
        if (store.active() && (settings.get('bgMode') || 'stop') !== 'stop') return 15000;
        return 0;
    }

    function state() {
        return {
            fg,
            hiddenSince,
            bgApplied,
            restorableQuality,
            rpm,
            lastActiveAt,
        };
    }

    return { onEngineSpeed, touchActivity, tick, pollIntervalMs, state };
}

module.exports = { createLifecycle };
