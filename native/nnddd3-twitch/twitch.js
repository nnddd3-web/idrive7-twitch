'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * twitch.js - Twitch GraphQL client (non-integrity queries only) and Usher HLS master parser.
 * Uses only public queries verified against gql.twitch.tv without integrity tokens:
 *   streams, games, game, searchSuggestions, user, users, streamPlaybackAccessToken.
 *
 * Plain Node 8.
 */
const url = require('url');

const DEFAULT_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const DEFAULT_GQL_URL = 'https://gql.twitch.tv/gql';
const DEFAULT_USHER_URL = 'https://usher.ttvnw.net';

const QUALITY_ORDER = ['source', '720p60', '720p', '480p', '360p', '160p', 'audio_only'];

function cleanLogin(v) {
    const s = String(v || '').trim().replace(/^@+/, '').toLowerCase();
    return /^[a-z0-9_]{2,25}$/.test(s) ? s : '';
}

function mapStreamNode(n) {
    if (!n || !n.broadcaster || !n.broadcaster.login) return null;
    const b = n.broadcaster;
    const login = String(b.login).toLowerCase();
    return {
        id: String(n.id || ''),
        login,
        displayName: String(b.displayName || login),
        title: String(n.title || ''),
        game: n.game && n.game.name ? String(n.game.name) : '',
        viewers: Math.max(0, Number(n.viewersCount) || 0),
        startedAt: n.createdAt ? String(n.createdAt) : null,
        preview: n.previewImageURL ? String(n.previewImageURL) : 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + login + '-320x180.jpg',
        avatar: b.profileImageURL ? String(b.profileImageURL) : '',
        live: true,
    };
}

function parseAttrList(str) {
    const out = {};
    const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
    let m;
    while ((m = re.exec(str)) !== null) {
        out[m[1]] = m[3] !== undefined ? m[3] : m[2];
    }
    return out;
}

/** Parse Usher master .m3u8 into playable H.264 video variants and audio_only. */
function parseMasterM3U8(text) {
    const lines = String(text || '').split(/\r?\n/);
    const media = {};
    const variants = [];
    let pending = null;

    for (let i = 0; i < lines.length; i++) {
        const l = lines[i].trim();
        if (!l) continue;
        if (l.indexOf('#EXT-X-MEDIA:') === 0) {
            const a = parseAttrList(l.slice(13));
            if (a['GROUP-ID']) media[a['GROUP-ID']] = a;
            continue;
        }
        if (l.indexOf('#EXT-X-STREAM-INF:') === 0) {
            pending = parseAttrList(l.slice(18));
            continue;
        }
        if (l[0] === '#') continue;
        if (pending) {
            const groupId = pending.VIDEO || '';
            const mInfo = media[groupId] || {};
            const name = String(mInfo.NAME || groupId || '').trim();
            const codecs = String(pending.CODECS || '');
            const bw = Number(pending.BANDWIDTH) || 0;
            const res = pending.RESOLUTION || '';
            const rm = /^(\d+)x(\d+)$/.exec(res);
            const width = rm ? Number(rm[1]) : 0;
            const height = rm ? Number(rm[2]) : 0;
            const fps = Number(pending['FRAME-RATE']) || (name.indexOf('60') >= 0 ? 60 : 30);
            const isAudioOnly = name.toLowerCase() === 'audio_only' || groupId.toLowerCase() === 'audio_only' || (width === 0 && height === 0 && /mp4a/i.test(codecs) && !/avc1|hvc1|hev1|av01/i.test(codecs));
            const hasBadCodec = /hvc1|hev1|av01|vp0?9/i.test(codecs);
            const isH264 = /avc1/i.test(codecs) || (!codecs && !isAudioOnly && height > 0);
            if ((isAudioOnly && !hasBadCodec) || (isH264 && !hasBadCodec)) {
                variants.push({
                    url: l,
                    groupId,
                    name: isAudioOnly ? 'audio_only' : (name || (height ? height + 'p' + (fps >= 50 ? '60' : '') : 'video')),
                    codecs,
                    bandwidth: bw,
                    width,
                    height,
                    fps,
                    audioOnly: isAudioOnly,
                });
            }
            pending = null;
        }
    }
    return variants;
}

/** Pick best H.264 / audio_only variant for the requested quality key. */
function selectVariant(variants, wantQuality) {
    const list = Array.isArray(variants) ? variants : [];
    if (!list.length) return null;
    const want = String(wantQuality || '720p60').toLowerCase();
    const audio = list.find((v) => v.audioOnly) || null;
    const videos = list.filter((v) => !v.audioOnly).slice().sort((a, b) => {
        if (b.height !== a.height) return b.height - a.height;
        if (b.fps !== a.fps) return b.fps - a.fps;
        return b.bandwidth - a.bandwidth;
    });

    if (want === 'audio_only') return audio || videos[videos.length - 1] || list[0];
    if (!videos.length) return audio || list[0];
    if (want === 'source') return videos[0];

    if (want === '720p60') {
        const v720_60 = videos.find((v) => v.height === 720 && v.fps >= 50);
        if (v720_60) return v720_60;
        const v720 = videos.find((v) => v.height === 720);
        if (v720) return v720;
        const le720 = videos.find((v) => v.height > 0 && v.height <= 720);
        return le720 || videos[videos.length - 1];
    }

    const capMap = { '720p': 720, '720p30': 720, '480p': 480, '360p': 360, '160p': 160 };
    const cap = capMap[want] || 720;
    if (cap === 720) {
        const v720_30 = videos.find((v) => v.height === 720 && v.fps < 50);
        if (v720_30) return v720_30;
    }
    const fit = videos.find((v) => v.height > 0 && v.height <= cap);
    return fit || videos[videos.length - 1];
}

function createTwitch(o) {
    const opts = o || {};
    const nx = opts.nx;
    const log = opts.log || (() => {});
    const clientId = opts.clientId || process.env.TW_CLIENT_ID || DEFAULT_CLIENT_ID;
    const gqlUrl = opts.gqlUrl || process.env.TW_GQL_URL || DEFAULT_GQL_URL;
    const usherUrl = (opts.usherUrl || process.env.TW_USHER_URL || DEFAULT_USHER_URL).replace(/\/+$/, '');

    async function gql(query, variables, timeoutMs) {
        const res = await nx.request({
            method: 'POST',
            url: gqlUrl,
            headers: {
                'Client-ID': clientId,
                'Content-Type': 'application/json',
                'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
            },
            body: { query, variables: variables || {} },
            timeoutMs: timeoutMs || 15000,
        });
        if (res.status < 200 || res.status >= 300) {
            throw new Error('Twitch GQL HTTP ' + res.status);
        }
        let j;
        try { j = JSON.parse(res.body.toString('utf8')); }
        catch (e) { throw new Error('Twitch GQL bad JSON'); }
        if (j && j.errors && j.errors.length && !j.data) {
            throw new Error('Twitch GQL: ' + String(j.errors[0].message || 'error'));
        }
        return (j && j.data) || {};
    }

    async function topStreams(lang, first) {
        const langs = lang === 'all' ? null : ['RU'];
        const d = await gql(
            'query($first:Int,$langs:[Language!]){ streams(first:$first, options:{languages:$langs}){ edges{ node{ id title viewersCount createdAt broadcaster{ login displayName profileImageURL(width:70) } game{ name } previewImageURL(width:320,height:180) } } } }',
            { first: Math.max(1, Math.min(30, Number(first) || 24)), langs }
        );
        const edges = (d.streams && d.streams.edges) || [];
        return edges.map((e) => mapStreamNode(e && e.node)).filter(Boolean);
    }

    async function topCategories(first) {
        const d = await gql(
            'query($first:Int){ games(first:$first){ edges{ node{ id name viewersCount boxArtURL(width:144,height:192) } } } }',
            { first: Math.max(1, Math.min(24, Number(first) || 16)) }
        );
        const edges = (d.games && d.games.edges) || [];
        return edges.map((e) => {
            const n = e && e.node;
            if (!n || !n.name) return null;
            return {
                id: String(n.id || n.name),
                name: String(n.name),
                viewers: Math.max(0, Number(n.viewersCount) || 0),
                boxArt: n.boxArtURL ? String(n.boxArtURL) : '',
            };
        }).filter(Boolean);
    }

    async function categoryStreams(name, lang, first) {
        const langs = lang === 'all' ? null : ['ru'];
        const d = await gql(
            'query($name:String!,$first:Int,$langs:[String!]){ game(name:$name){ id name boxArtURL(width:144,height:192) streams(first:$first, options:{freeformTags:null}, languages:$langs){ edges{ node{ id title viewersCount createdAt broadcaster{ login displayName profileImageURL(width:70) } previewImageURL(width:320,height:180) } } } } }',
            { name: String(name || ''), first: Math.max(1, Math.min(30, Number(first) || 24)), langs }
        );
        const g = d.game;
        if (!g || !g.streams) return [];
        const edges = g.streams.edges || [];
        return edges.map((e) => {
            const item = mapStreamNode(e && e.node);
            if (item && !item.game) item.game = String(g.name || name);
            return item;
        }).filter(Boolean);
    }

    async function userInfo(login) {
        const clean = cleanLogin(login);
        if (!clean) return null;
        const d = await gql(
            'query($login:String!){ user(login:$login){ id login displayName profileImageURL(width:70) stream{ id title viewersCount createdAt game{ name } previewImageURL(width:320,height:180) } } }',
            { login: clean }
        );
        const u = d.user;
        if (!u || !u.login) return null;
        const l = String(u.login).toLowerCase();
        if (u.stream && u.stream.id) {
            return {
                id: String(u.stream.id),
                login: l,
                displayName: String(u.displayName || l),
                title: String(u.stream.title || ''),
                game: u.stream.game && u.stream.game.name ? String(u.stream.game.name) : '',
                viewers: Math.max(0, Number(u.stream.viewersCount) || 0),
                startedAt: u.stream.createdAt ? String(u.stream.createdAt) : null,
                preview: u.stream.previewImageURL ? String(u.stream.previewImageURL) : 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + l + '-320x180.jpg',
                avatar: u.profileImageURL ? String(u.profileImageURL) : '',
                live: true,
            };
        }
        return {
            id: String(u.id || l),
            login: l,
            displayName: String(u.displayName || l),
            title: '',
            game: '',
            viewers: 0,
            startedAt: null,
            preview: '',
            avatar: u.profileImageURL ? String(u.profileImageURL) : '',
            live: false,
        };
    }

    async function search(q) {
        const queryText = String(q || '').trim().slice(0, 60);
        if (!queryText) return { q: '', channels: [], categories: [] };
        const loginTry = cleanLogin(queryText);
        const pSug = gql(
            'query($q:String!){ searchSuggestions(queryFragment:$q){ edges{ node{ text content{ __typename ... on SearchSuggestionChannel { id login isLive profileImageURL(width:70) user{ displayName stream{ id title viewersCount createdAt game{ name } previewImageURL(width:320,height:180) } } } } } } } }',
            { q: queryText }
        ).catch((e) => { log('searchSuggestions: ' + e.message); return {}; });
        const pExact = loginTry ? userInfo(loginTry).catch((e) => { log('userInfo: ' + e.message); return null; }) : Promise.resolve(null);

        const pair = await Promise.all([pSug, pExact]);
        const sugData = pair[0];
        const exact = pair[1];

        const seenCh = {};
        const channels = [];
        const categories = [];
        const pushCh = (c) => {
            if (!c || !c.login || seenCh[c.login]) return;
            seenCh[c.login] = true;
            channels.push(c);
        };
        if (exact) pushCh(exact);

        const edges = (sugData.searchSuggestions && sugData.searchSuggestions.edges) || [];
        for (let i = 0; i < edges.length; i++) {
            const node = edges[i] && edges[i].node;
            const ct = node && node.content;
            if (!ct) continue;
            if (ct.__typename === 'SearchSuggestionChannel' && ct.login) {
                const l = String(ct.login).toLowerCase();
                const u = ct.user || {};
                const s = u.stream;
                if (s && s.id) {
                    pushCh({
                        id: String(s.id),
                        login: l,
                        displayName: String(u.displayName || node.text || l),
                        title: String(s.title || ''),
                        game: s.game && s.game.name ? String(s.game.name) : '',
                        viewers: Math.max(0, Number(s.viewersCount) || 0),
                        startedAt: s.createdAt ? String(s.createdAt) : null,
                        preview: s.previewImageURL ? String(s.previewImageURL) : 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + l + '-320x180.jpg',
                        avatar: ct.profileImageURL ? String(ct.profileImageURL) : '',
                        live: true,
                    });
                } else {
                    pushCh({
                        id: String(ct.id || l),
                        login: l,
                        displayName: String(u.displayName || node.text || l),
                        title: '',
                        game: '',
                        viewers: 0,
                        startedAt: null,
                        preview: '',
                        avatar: ct.profileImageURL ? String(ct.profileImageURL) : '',
                        live: !!ct.isLive,
                    });
                }
            } else if (ct.__typename === 'SearchSuggestionCategory' && node.text) {
                categories.push({ id: String(node.text), name: String(node.text), viewers: 0, boxArt: '' });
            }
        }

        channels.sort((a, b) => {
            if (a.live !== b.live) return a.live ? -1 : 1;
            return b.viewers - a.viewers;
        });
        return { q: queryText, channels, categories };
    }

    async function favoritesStatus(logins) {
        const list = [];
        const seen = {};
        for (let i = 0; i < (logins || []).length; i++) {
            const c = cleanLogin(logins[i]);
            if (c && !seen[c]) { seen[c] = true; list.push(c); }
        }
        if (!list.length) return [];
        const out = [];
        for (let i = 0; i < list.length; i += 30) {
            const chunk = list.slice(i, i + 30);
            const d = await gql(
                'query($logins:[String!]!){ users(logins:$logins){ id login displayName profileImageURL(width:70) stream{ id title viewersCount createdAt game{ name } previewImageURL(width:320,height:180) } } }',
                { logins: chunk }
            );
            const users = d.users || [];
            for (let j = 0; j < users.length; j++) {
                const u = users[j];
                if (!u || !u.login) continue;
                const l = String(u.login).toLowerCase();
                if (u.stream && u.stream.id) {
                    out.push({
                        id: String(u.stream.id),
                        login: l,
                        displayName: String(u.displayName || l),
                        title: String(u.stream.title || ''),
                        game: u.stream.game && u.stream.game.name ? String(u.stream.game.name) : '',
                        viewers: Math.max(0, Number(u.stream.viewersCount) || 0),
                        startedAt: u.stream.createdAt ? String(u.stream.createdAt) : null,
                        preview: u.stream.previewImageURL ? String(u.stream.previewImageURL) : 'https://static-cdn.jtvnw.net/previews-ttv/live_user_' + l + '-320x180.jpg',
                        avatar: u.profileImageURL ? String(u.profileImageURL) : '',
                        live: true,
                    });
                } else {
                    out.push({
                        id: String(u.id || l),
                        login: l,
                        displayName: String(u.displayName || l),
                        title: '',
                        game: '',
                        viewers: 0,
                        startedAt: null,
                        preview: '',
                        avatar: u.profileImageURL ? String(u.profileImageURL) : '',
                        live: false,
                    });
                }
            }
        }
        // Keep favorites not returned by API as offline entries so user can remove them
        const found = {};
        for (let i = 0; i < out.length; i++) found[out[i].login] = true;
        for (let i = 0; i < list.length; i++) {
            if (!found[list[i]]) {
                out.push({
                    id: list[i], login: list[i], displayName: list[i],
                    title: '', game: '', viewers: 0, startedAt: null, preview: '', avatar: '', live: false,
                });
            }
        }
        out.sort((a, b) => {
            if (a.live !== b.live) return a.live ? -1 : 1;
            if (a.live && b.viewers !== a.viewers) return b.viewers - a.viewers;
            return a.login.localeCompare(b.login);
        });
        return out;
    }

    async function resolveStream(login, wantQuality) {
        const clean = cleanLogin(login);
        if (!clean) throw new Error('Некорректный логин канала');
        const tokData = await gql(
            'query($login:String!){ streamPlaybackAccessToken(channelName:$login, params:{platform:"web",playerBackend:"mediaplayer",playerType:"site"}){ value signature } }',
            { login: clean }
        );
        const tok = tokData.streamPlaybackAccessToken;
        if (!tok || !tok.value || !tok.signature) {
            throw new Error('Канал не в сети или недоступен');
        }
        const m3u8Url = usherUrl + '/api/channel/hls/' + encodeURIComponent(clean) + '.m3u8'
            + '?client_id=' + encodeURIComponent(clientId)
            + '&token=' + encodeURIComponent(tok.value)
            + '&sig=' + encodeURIComponent(tok.signature)
            + '&allow_source=true&allow_audio_only=true&fast_bread=true'
            + '&p=' + Math.floor(Math.random() * 999999);
        const res = await nx.request({
            method: 'GET',
            url: m3u8Url,
            headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' },
            timeoutMs: 15000,
            maxBytes: 2 * 1024 * 1024,
        });
        if (res.status === 404) {
            const e = new Error('Канал сейчас офлайн');
            e.code = 'EOFFLINE_STREAM';
            throw e;
        }
        if (res.status < 200 || res.status >= 300) {
            throw new Error('Usher HTTP ' + res.status);
        }
        const variants = parseMasterM3U8(res.body.toString('utf8'));
        const chosen = selectVariant(variants, wantQuality);
        if (!chosen) throw new Error('Нет поддерживаемого потока H.264/AAC');
        // Resolve relative URLs if a mock server emits them
        chosen.url = url.resolve(m3u8Url, chosen.url);
        for (let i = 0; i < variants.length; i++) variants[i].url = url.resolve(m3u8Url, variants[i].url);
        return {
            login: clean,
            masterUrl: m3u8Url,
            variant: chosen,
            variants: variants.map((v) => ({
                name: v.name, width: v.width, height: v.height, fps: v.fps,
                bandwidth: v.bandwidth, audioOnly: v.audioOnly,
            })),
        };
    }

    return {
        topStreams,
        topCategories,
        categoryStreams,
        userInfo,
        search,
        favoritesStatus,
        resolveStream,
    };
}

module.exports = {
    createTwitch,
    parseMasterM3U8,
    selectVariant,
    cleanLogin,
    QUALITY_ORDER,
    DEFAULT_CLIENT_ID,
};
