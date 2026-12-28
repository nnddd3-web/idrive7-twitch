'use strict';
/**
 * caraudio.js - routes SmartXbar CarLife input (source 287) to MediaSink_Front (1024)
 * via GENIVI AudioManager while a Twitch stream plays (both parked and driving).
 *
 * Node 8.
 */
const fs = require('fs');
const AM = 'org.genivi.am.commandinterface.CommandControl';
const AMR = 'org.genivi.am.routinginterface.RoutingControlObserver';
const SRC = 287;
const SINK = 1024;

function createCarAudio(signals, log, file, o) {
    const RETRY_MS = (o && o.retryMs) || 5000;
    const st = { on: false, connected: false, taken: false, error: null };
    let p = null;
    let r = null;
    let id = null;
    let q = Promise.resolve();
    let retry = null;

    const boot = () => {
        try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); }
        catch (e) { return null; }
    };
    const save = (v) => {
        try {
            if (v == null) fs.unlinkSync(file);
            else fs.writeFileSync(file, JSON.stringify({ mainConnectionID: v, bootId: boot() }));
        } catch (e) { /* none */ }
    };
    const saved = () => {
        try {
            const j = JSON.parse(fs.readFileSync(file, 'utf8'));
            return j.bootId && j.bootId === boot() ? j.mainConnectionID : null;
        } catch (e) { return null; }
    };

    async function proxies() {
        if (!p) p = await signals.proxy(AM, '1');
        if (!r) r = await signals.proxy(AMR, '1');
    }
    const avail = (on) => signals.call(r, 'hookSourceAvailablityStatusChange', {
        sourceID: SRC,
        availability: { availability: on ? 'A_AVAILABLE' : 'A_UNAVAILABLE', availabilityReason: 0 },
    });
    async function on287() {
        const v = await signals.call(p, 'getListMainConnections', {});
        const list = Array.isArray(v) ? v : (v && Object.keys(v).map((k) => v[k]).filter(Array.isArray)[0]) || [];
        return list.filter((x) => x && x.sourceID === SRC);
    }

    async function connect() {
        await proxies();
        const left = saved();
        if (left != null && (await on287()).some((c) => c.mainConnectionID === left)) id = left;
        if (id != null) { st.connected = true; return; }
        const other = await on287();
        for (let i = 0; i < other.length; i++) {
            log.info('car audio: taking over connection ' + other[i].mainConnectionID);
            await signals.call(p, 'disconnect', { mainConnectionID: other[i].mainConnectionID });
        }
        st.taken = false;
        await avail(true);
        const res = await signals.call(p, 'connect', { sourceID: SRC, sinkID: SINK });
        if (res && (res.amError === 'E_OK' || res.amError === 0) && res.mainConnectionID != null) {
            id = res.mainConnectionID;
            save(id);
            st.connected = true;
            log.info('car audio: on (' + id + ')');
        } else {
            throw new Error('connect refused: ' + JSON.stringify(res));
        }
    }

    async function disconnect() {
        await proxies();
        const mine = id != null ? id : saved();
        if (mine == null) { st.connected = false; return; }
        if ((await on287()).some((c) => c.mainConnectionID === mine)) {
            await signals.call(p, 'disconnect', { mainConnectionID: mine });
        }
        id = null;
        save(null);
        st.connected = false;
        if (!(await on287()).length) await avail(false);
        log.info('car audio: off');
    }

    let said = null;
    function step() {
        q = q.then(() => (st.on ? connect() : disconnect())).then(
            () => { st.error = null; said = null; },
            (e) => {
                st.error = String(e.message || e);
                if (st.error !== said) { said = st.error; log.warn('car audio: ' + st.error); }
            }
        );
        return q;
    }

    const settled = () => (st.on ? st.connected : !st.connected);
    function want(on) {
        on = !!on;
        if (on === st.on) return;
        st.on = on;
        clearInterval(retry);
        retry = setInterval(() => {
            if (!settled()) step();
            else if (!st.on) { clearInterval(retry); retry = null; }
        }, RETRY_MS);
        if (retry.unref) retry.unref();
        step();
    }

    return { want, state: () => Object.assign({}, st) };
}

module.exports = { createCarAudio, SRC, SINK };
