'use strict';
/**
 * store.js - client state, thumbnail image slots, stream list navigation,
 * and communication helpers for the Twitch iDrive 7 app.
 *
 * Node 8 only: no ?. ?? object spread, class fields or optional catch binding.
 */
const KB = require('./keyboard');

const QUALITIES = [
    ['720p60', '720p60'],
    ['source', 'Источник'],
    ['720p', '720p30'],
    ['480p', '480p'],
    ['360p', '360p'],
    ['160p', '160p'],
    ['audio_only', 'Только звук'],
];

const ART_W = 320, ART_H = 180;
const BOX_W = 144, BOX_H = 192;
const MAX_IMG_SLOTS = 48;

function formatViewers(n) {
    const v = Math.max(0, Number(n) || 0);
    if (v >= 1000000) return (v / 1000000).toFixed(1).replace(/\.0$/, '') + ' млн';
    if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + ' тыс.';
    return String(v);
}

function qualityLabel(q) {
    for (let i = 0; i < QUALITIES.length; i++) {
        if (QUALITIES[i][0] === q) return QUALITIES[i][1];
    }
    return String(q || '720p60');
}

function createStore(o) {
    const ask = o.ask;
    const setImage = o.setImage;
    const settings = o.settings;
    const log = o.log || { info() {}, warn() {}, error() {} };

    const S = {
        page: 'top',          // top | categories | category | favorites | search | player
        prevPage: 'top',
        lang: (settings.get('lang') === 'all') ? 'all' : 'ru',
        chatOpen: settings.get('chatDefault') !== false,
        zoom: false,
        overlayUntil: 0,
        picker: null,         // null | 'quality' | 'addfav'
        scroll: 0,
        toast: null,          // { text, until }
        busy: false,
        error: null,

        st: {
            version: '',
            online: true,
            favorites: [],
            playback: {
                state: 'idle', login: null, displayName: null, title: '', game: '',
                viewers: 0, quality: '720p60', actualQuality: null, audioOnly: false,
                variants: [], error: null,
            },
            chat: { state: { channel: null, connected: false, count: 0 }, messages: [] },
        },

        top: { items: [], at: 0, error: null },
        categories: { items: [], at: 0, error: null },
        category: { name: '', items: [], at: 0, error: null },
        favorites: { items: [], at: 0, error: null },
        search: {
            field: KB.makeField('', { max: 40 }),
            kb: new KB.Keyboard('abc'),
            channels: [],
            categories: [],
            ran: false,
            error: null,
        },
        favAdd: {
            field: KB.makeField('', { max: 25 }),
            kb: new KB.Keyboard('abc'),
            error: null,
        },
        queue: [],            // current playable list for steering-wheel skip
        svcDown: null,
    };

    /* ---------- image slot LRU cache (id 100..147) ---------- */
    const imgCache = new Map();   // key -> { id, state: 'loading'|'ok'|'none', last }
    const freeIds = [];
    for (let i = 0; i < MAX_IMG_SLOTS; i++) freeIds.push(100 + i);
    let inflightArt = 0;

    function allocSlot() {
        if (freeIds.length) return freeIds.shift();
        let oldestKey = null;
        let oldestAt = Infinity;
        imgCache.forEach((v, k) => {
            if (v.state !== 'loading' && v.last < oldestAt) { oldestAt = v.last; oldestKey = k; }
        });
        if (oldestKey === null) return null;
        const entry = imgCache.get(oldestKey);
        imgCache.delete(oldestKey);
        return entry.id;
    }

    function artId(url, w, h) {
        if (!url || !/^https?:\/\//i.test(url)) return null;
        const ww = w || ART_W;
        const hh = h || ART_H;
        const key = url + '|' + ww + 'x' + hh;
        const ex = imgCache.get(key);
        if (ex) {
            ex.last = Date.now();
            return ex.state === 'ok' ? ex.id : null;
        }
        if (inflightArt >= 4) return null;
        const id = allocSlot();
        if (id === null) return null;
        const entry = { id, state: 'loading', last: Date.now() };
        imgCache.set(key, entry);
        inflightArt++;
        ask({ cmd: 'art', url, w: ww, h: hh }, 12000).then((r) => {
            inflightArt = Math.max(0, inflightArt - 1);
            if (!imgCache.has(key) || imgCache.get(key) !== entry) return;
            if (r && r.img && r.w && r.h) {
                const buf = Buffer.from(r.img, 'base64');
                if (buf.length === r.w * r.h * 4) {
                    setImage(id, r.w, r.h, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
                    entry.state = 'ok';
                    entry.last = Date.now();
                    return;
                }
            }
            entry.state = 'none';
        }, () => {
            inflightArt = Math.max(0, inflightArt - 1);
            entry.state = 'none';
        });
        return null;
    }

    function say(text, ms) {
        S.toast = { text: String(text || ''), until: Date.now() + (ms || 3000) };
    }

    function isFav(login) {
        const l = String(login || '').toLowerCase();
        return (S.st.favorites || []).indexOf(l) >= 0;
    }

    function pb() { return S.st.playback || {}; }
    function active() {
        const s = pb().state;
        return s === 'loading' || s === 'playing' || s === 'buffering' || s === 'paused';
    }
    function playing() {
        const s = pb().state;
        return s === 'loading' || s === 'playing' || s === 'buffering';
    }
    function chatMessages() { return (S.st.chat && S.st.chat.messages) || []; }
    function chatConnected() { return !!(S.st.chat && S.st.chat.state && S.st.chat.state.connected); }

    function applyStatus(r) {
        if (!r || typeof r !== 'object') return;
        S.svcDown = null;
        if (r.version) S.st.version = r.version;
        if (r.online !== undefined) S.st.online = !!r.online;
        if (Array.isArray(r.favorites)) S.st.favorites = r.favorites;
        if (r.playback) S.st.playback = r.playback;
        if (r.chat) S.st.chat = r.chat;
    }

    function poll() {
        return ask({ cmd: 'status' }, 6000).then((r) => {
            applyStatus(r);
            return S.st;
        }, (e) => {
            S.svcDown = String(e && e.message || e);
            return null;
        });
    }

    function loadTop(force) {
        if (!force && S.top.items.length && Date.now() - S.top.at < 45000) return Promise.resolve();
        S.busy = true;
        S.top.error = null;
        return ask({ cmd: 'top', lang: S.lang, first: 24 }, 18000).then((r) => {
            S.busy = false;
            S.svcDown = null;
            if (r.error) { S.top.error = r.error; return; }
            S.top.items = Array.isArray(r.items) ? r.items : [];
            S.top.at = Date.now();
            if (S.page === 'top') S.queue = S.top.items.filter((x) => x && x.live);
        }, (e) => {
            S.busy = false;
            S.svcDown = String(e && e.message || e);
            S.top.error = S.svcDown;
        });
    }

    function loadCategories(force) {
        if (!force && S.categories.items.length && Date.now() - S.categories.at < 120000) return Promise.resolve();
        S.busy = true;
        S.categories.error = null;
        return ask({ cmd: 'categories', first: 16 }, 18000).then((r) => {
            S.busy = false;
            S.svcDown = null;
            if (r.error) { S.categories.error = r.error; return; }
            S.categories.items = Array.isArray(r.items) ? r.items : [];
            S.categories.at = Date.now();
        }, (e) => {
            S.busy = false;
            S.svcDown = String(e && e.message || e);
            S.categories.error = S.svcDown;
        });
    }

    function loadCategory(name, force) {
        const cleanName = String(name || '');
        if (!cleanName) return Promise.resolve();
        if (!force && S.category.name === cleanName && S.category.items.length && Date.now() - S.category.at < 45000) {
            return Promise.resolve();
        }
        S.category.name = cleanName;
        S.category.items = [];
        S.category.error = null;
        S.busy = true;
        return ask({ cmd: 'category', name: cleanName, lang: S.lang, first: 24 }, 18000).then((r) => {
            S.busy = false;
            S.svcDown = null;
            if (r.error) { S.category.error = r.error; return; }
            S.category.items = Array.isArray(r.items) ? r.items : [];
            S.category.at = Date.now();
            if (S.page === 'category') S.queue = S.category.items.filter((x) => x && x.live);
        }, (e) => {
            S.busy = false;
            S.svcDown = String(e && e.message || e);
            S.category.error = S.svcDown;
        });
    }

    function loadFavorites(force) {
        if (!force && S.favorites.at && Date.now() - S.favorites.at < 20000) return Promise.resolve();
        S.busy = true;
        S.favorites.error = null;
        return ask({ cmd: 'favorites' }, 18000).then((r) => {
            S.busy = false;
            S.svcDown = null;
            if (r.error) { S.favorites.error = r.error; return; }
            if (Array.isArray(r.favorites)) S.st.favorites = r.favorites;
            S.favorites.items = Array.isArray(r.items) ? r.items : [];
            S.favorites.at = Date.now();
            if (S.page === 'favorites') S.queue = S.favorites.items.filter((x) => x && x.live);
        }, (e) => {
            S.busy = false;
            S.svcDown = String(e && e.message || e);
            S.favorites.error = S.svcDown;
        });
    }

    function runSearch() {
        const q = String(S.search.field.value || '').trim();
        if (!q) return Promise.resolve();
        S.busy = true;
        S.search.error = null;
        S.search.ran = true;
        return ask({ cmd: 'search', q }, 18000).then((r) => {
            S.busy = false;
            S.svcDown = null;
            if (r.error) { S.search.error = r.error; return; }
            S.search.channels = Array.isArray(r.channels) ? r.channels : [];
            S.search.categories = Array.isArray(r.categories) ? r.categories : [];
            if (S.page === 'search') S.queue = S.search.channels.filter((x) => x && x.live);
        }, (e) => {
            S.busy = false;
            S.svcDown = String(e && e.message || e);
            S.search.error = S.svcDown;
        });
    }

    function toggleFav(login) {
        const l = String(login || '').toLowerCase();
        if (!l) return Promise.resolve();
        return ask({ cmd: 'fav-toggle', login: l }, 8000).then((r) => {
            if (r.error) { say(r.error); return; }
            if (Array.isArray(r.favorites)) S.st.favorites = r.favorites;
            say(r.added ? 'Добавлено в избранное: ' + l : 'Удалено из избранного: ' + l);
            S.favorites.at = 0;
            if (S.page === 'favorites') loadFavorites(true);
        }, (e) => say(e.message));
    }

    function submitAddFav() {
        const l = String(S.favAdd.field.value || '').trim().replace(/^@+/, '').toLowerCase();
        if (!l) { S.favAdd.error = 'Введите логин канала Twitch'; return Promise.resolve(); }
        S.favAdd.error = null;
        return ask({ cmd: 'fav-add', login: l }, 8000).then((r) => {
            if (r.error) { S.favAdd.error = r.error; return; }
            if (Array.isArray(r.favorites)) S.st.favorites = r.favorites;
            S.favAdd.field.value = '';
            S.favAdd.field.caret = 0;
            S.picker = null;
            say('Канал добавлен: ' + l);
            S.favorites.at = 0;
            loadFavorites(true);
        }, (e) => { S.favAdd.error = e.message; });
    }

    function openStream(item, list) {
        if (!item || !item.login) return Promise.resolve();
        if (Array.isArray(list) && list.length) {
            S.queue = list.filter((x) => x && x.live);
        }
        if (S.page !== 'player') S.prevPage = S.page;
        S.page = 'player';
        S.picker = null;
        S.chatOpen = settings.get('chatDefault') !== false;
        S.overlayUntil = Date.now() + 6000;
        const quality = settings.get('quality') || '720p60';
        return ask({
            cmd: 'play',
            login: item.login,
            displayName: item.displayName || item.login,
            title: item.title || '',
            game: item.game || '',
            viewers: item.viewers || 0,
            quality,
        }, 12000).then((r) => {
            applyStatus(r);
            if (r.error) say(r.error);
        }, (e) => say(e.message));
    }

    function setQuality(q) {
        S.picker = null;
        S.overlayUntil = Date.now() + 6000;
        return ask({ cmd: 'quality', quality: q }, 10000).then((r) => {
            applyStatus(r);
            say('Качество: ' + qualityLabel(q));
        }, (e) => say(e.message));
    }

    function pauseResume() {
        S.overlayUntil = Date.now() + 6000;
        const cmd = pb().state === 'paused' ? 'resume' : 'pause';
        return ask({ cmd }, 8000).then(applyStatus, (e) => log.warn(e.message));
    }

    function stop() {
        return ask({ cmd: 'stop' }, 8000).then((r) => {
            applyStatus(r);
            S.picker = null;
            if (S.page === 'player') S.page = S.prevPage || 'top';
        }, (e) => log.warn(e.message));
    }

    function stepStream(dir) {
        const list = (S.queue || []).filter((x) => x && x.login);
        if (list.length < 2) return Promise.resolve();
        const curLogin = String(pb().login || '').toLowerCase();
        let idx = -1;
        for (let i = 0; i < list.length; i++) {
            if (String(list[i].login).toLowerCase() === curLogin) { idx = i; break; }
        }
        const nextIdx = idx < 0 ? 0 : (idx + dir + list.length) % list.length;
        return openStream(list[nextIdx], list);
    }

    function goTop() { S.page = 'top'; S.scroll = 0; S.picker = null; return loadTop(false); }
    function goCategories() { S.page = 'categories'; S.scroll = 0; S.picker = null; return loadCategories(false); }
    function goCategory(name) { S.page = 'category'; S.scroll = 0; S.picker = null; return loadCategory(name, false); }
    function goFavorites() { S.page = 'favorites'; S.scroll = 0; S.picker = null; return loadFavorites(false); }
    function goSearch() { S.page = 'search'; S.scroll = 0; S.picker = null; }
    function toggleLang() {
        S.lang = S.lang === 'ru' ? 'all' : 'ru';
        try { settings.set('lang', S.lang); } catch (e) { /* ignore */ }
        S.scroll = 0;
        if (S.page === 'category' && S.category.name) return loadCategory(S.category.name, true);
        return loadTop(true);
    }
    function toggleChat() {
        S.chatOpen = !S.chatOpen;
        S.overlayUntil = Date.now() + 6000;
    }
    function back() {
        if (S.picker) { S.picker = null; return true; }
        if (S.page === 'player') { S.page = S.prevPage || 'top'; return true; }
        if (S.page === 'category') { S.page = 'categories'; S.scroll = 0; return true; }
        return false;
    }

    return {
        S, artId, say, isFav, pb, active, playing, chatMessages, chatConnected,
        poll, loadTop, loadCategories, loadCategory, loadFavorites, runSearch,
        toggleFav, submitAddFav, openStream, setQuality, pauseResume, stop, stepStream,
        goTop, goCategories, goCategory, goFavorites, goSearch, toggleLang, toggleChat, back,
    };
}

module.exports = {
    createStore,
    QUALITIES,
    ART_W,
    ART_H,
    BOX_W,
    BOX_H,
    formatViewers,
    qualityLabel,
};
