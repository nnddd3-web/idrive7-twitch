'use strict';
/**
 * mock-twitch.js - local mock Twitch GraphQL, Usher HLS, live sliding-window MPEG-TS,
 * and TCP IRCv3 server for offline unit tests and visual 1920x720 screenshots.
 *
 * Plain Node 8.
 */
const http = require('http');
const net = require('net');

// Minimal valid 1x1 JPEG builder isn't needed for previews; serve tiny synthetic JPEGs via python/pre-encoded base64
const TINY_JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
    'base64'
);

const MOCK_STREAMS = [
    {
        id: '1001', login: 'justcooman', displayName: 'JustCooman',
        title: 'Рейтинговые игры | Новые сборки и разбор ошибок',
        game: 'Dota 2', viewersCount: 2721, lang: 'ru',
    },
    {
        id: '1002', login: 'bratishkinoff', displayName: 'bratishkinOFF',
        title: 'Вечернее общение + смотрим видео про BMW G20',
        game: 'Just Chatting', viewersCount: 14850, lang: 'ru',
    },
    {
        id: '1003', login: 'limitlessqt', displayName: 'limitlessqt',
        title: 'Топ 100 EU | Марафон без поражений',
        game: 'Dota 2', viewersCount: 1840, lang: 'ru',
    },
    {
        id: '1004', login: 'stintik', displayName: 'Stintik',
        title: 'Автострим: тюнинг и путешествие по трассе М12',
        game: 'Just Chatting', viewersCount: 6320, lang: 'ru',
    },
    {
        id: '1005', login: 'nix', displayName: 'Nix',
        title: 'Комментируем финал турнира на русском языке',
        game: 'Counter-Strike 2', viewersCount: 22100, lang: 'ru',
    },
    {
        id: '1006', login: 'deep_drive', displayName: 'DeepDrive',
        title: 'Ночная поездка и спокойный плейлист для дороги',
        game: 'Music', viewersCount: 940, lang: 'ru',
    },
    {
        id: '2001', login: 'shroud', displayName: 'shroud',
        title: 'Late night ranked grind',
        game: 'Escape from Tarkov', viewersCount: 19400, lang: 'en',
    },
];

const MOCK_GAMES = [
    { id: '509658', name: 'Just Chatting', viewersCount: 142000 },
    { id: '29595', name: 'Dota 2', viewersCount: 98500 },
    { id: '32399', name: 'Counter-Strike 2', viewersCount: 84200 },
    { id: '491931', name: 'Escape from Tarkov', viewersCount: 61200 },
    { id: '26936', name: 'Music', viewersCount: 31500 },
    { id: '33214', name: 'Fortnite', viewersCount: 44800 },
    { id: '516575', name: 'VALORANT', viewersCount: 39100 },
    { id: '32982', name: 'Grand Theft Auto V', viewersCount: 52300 },
];

const SAMPLE_CHAT = [
    ['alex_nn', '#FF6B6B', 'Привет из Нижнего Новгорода! Отличная картинка'],
    ['bmw_g20d', '#60A5FA', 'На экране iDrive 7 выглядит просто супер'],
    ['maria_k', '#F472B6', 'А звук тоже чисто идёт через штатные динамики?'],
    ['dota_fan', '#34D399', '720p60 работает плавно, без лагов'],
    ['max_drift', '#FBBF24', 'Крутой стрим, спасибо за трансляцию!'],
    ['ivan_dev', '#A78BFA', 'Чат справа очень удобно читать'],
    ['sergey_x', '#22D3EE', 'GG WP! Отличный момент был'],
    ['kate_m', '#FB923C', 'Всем привет! Кто смотрит из машины?'],
];

function makeTsSegment(seq) {
    // 4 valid 188-byte MPEG-TS packets starting with 0x47 sync byte
    const b = Buffer.alloc(188 * 4, 0xff);
    for (let i = 0; i < 4; i++) {
        const off = i * 188;
        b[off] = 0x47;
        b[off + 1] = 0x40;
        b[off + 2] = 0x00;
        b[off + 3] = 0x10 | ((seq + i) & 0x0f);
    }
    return b;
}

function createMockTwitch(opts) {
    const o = opts || {};
    let seqBase = 100;
    const requestedSeqs = [];
    const ircSockets = new Set();

    const httpSrv = http.createServer((req, res) => {
        const u = req.url || '/';
        if (req.method === 'POST' && u === '/gql') {
            let body = '';
            req.on('data', (c) => { body += c; });
            req.on('end', () => {
                let reqJson = {};
                try { reqJson = JSON.parse(body); } catch (e) { /* ignore */ }
                const q = String(reqJson.query || '');
                const v = reqJson.variables || {};
                res.writeHead(200, { 'Content-Type': 'application/json' });

                if (q.indexOf('streamPlaybackAccessToken') >= 0) {
                    return res.end(JSON.stringify({
                        data: { streamPlaybackAccessToken: { value: '{"ch":"' + (v.login || 'nix') + '"}', signature: 'mocksig' } },
                    }));
                }
                if (q.indexOf('searchSuggestions') >= 0) {
                    const frag = String(v.q || '').toLowerCase();
                    const matches = MOCK_STREAMS.filter((s) => s.login.indexOf(frag) >= 0 || s.displayName.toLowerCase().indexOf(frag) >= 0);
                    return res.end(JSON.stringify({
                        data: {
                            searchSuggestions: {
                                edges: matches.map((s) => ({
                                    node: {
                                        text: s.displayName,
                                        content: {
                                            __typename: 'SearchSuggestionChannel',
                                            id: s.id, login: s.login, isLive: true,
                                            profileImageURL: base + '/img/av/' + s.login + '.jpg',
                                            user: {
                                                displayName: s.displayName,
                                                stream: {
                                                    id: s.id, title: s.title, viewersCount: s.viewersCount,
                                                    createdAt: '2026-12-28T06:00:00Z', game: { name: s.game },
                                                    previewImageURL: base + '/img/prev/' + s.login + '.jpg',
                                                },
                                            },
                                        },
                                    },
                                })),
                            },
                        },
                    }));
                }
                if (q.indexOf('users(logins:') >= 0) {
                    const logins = Array.isArray(v.logins) ? v.logins : [];
                    return res.end(JSON.stringify({
                        data: {
                            users: logins.map((l) => {
                                const s = MOCK_STREAMS.find((x) => x.login === l.toLowerCase());
                                if (s) {
                                    return {
                                        id: s.id, login: s.login, displayName: s.displayName,
                                        profileImageURL: base + '/img/av/' + s.login + '.jpg',
                                        stream: {
                                            id: s.id, title: s.title, viewersCount: s.viewersCount,
                                            createdAt: '2026-12-28T06:00:00Z', game: { name: s.game },
                                            previewImageURL: base + '/img/prev/' + s.login + '.jpg',
                                        },
                                    };
                                }
                                return { id: 'off_' + l, login: l.toLowerCase(), displayName: l, profileImageURL: '', stream: null };
                            }),
                        },
                    }));
                }
                if (q.indexOf('user(login:') >= 0) {
                    const l = String(v.login || '').toLowerCase();
                    const s = MOCK_STREAMS.find((x) => x.login === l);
                    if (!s) return res.end(JSON.stringify({ data: { user: null } }));
                    return res.end(JSON.stringify({
                        data: {
                            user: {
                                id: s.id, login: s.login, displayName: s.displayName,
                                profileImageURL: base + '/img/av/' + s.login + '.jpg',
                                stream: {
                                    id: s.id, title: s.title, viewersCount: s.viewersCount,
                                    createdAt: '2026-12-28T06:00:00Z', game: { name: s.game },
                                    previewImageURL: base + '/img/prev/' + s.login + '.jpg',
                                },
                            },
                        },
                    }));
                }
                if (q.indexOf('game(name:') >= 0) {
                    const name = String(v.name || '');
                    const langs = v.langs;
                    const list = MOCK_STREAMS.filter((s) => s.game === name && (!langs || langs.indexOf(s.lang) >= 0));
                    return res.end(JSON.stringify({
                        data: {
                            game: {
                                id: '1', name,
                                boxArtURL: base + '/img/box/1.jpg',
                                streams: {
                                    edges: list.map((s) => ({
                                        node: {
                                            id: s.id, title: s.title, viewersCount: s.viewersCount,
                                            createdAt: '2026-12-28T06:00:00Z',
                                            broadcaster: { login: s.login, displayName: s.displayName, profileImageURL: base + '/img/av/' + s.login + '.jpg' },
                                            previewImageURL: base + '/img/prev/' + s.login + '.jpg',
                                        },
                                    })),
                                },
                            },
                        },
                    }));
                }
                if (q.indexOf('games(') >= 0) {
                    return res.end(JSON.stringify({
                        data: {
                            games: {
                                edges: MOCK_GAMES.map((g) => ({
                                    node: {
                                        id: g.id, name: g.name, viewersCount: g.viewersCount,
                                        boxArtURL: base + '/img/box/' + g.id + '.jpg',
                                    },
                                })),
                            },
                        },
                    }));
                }
                // top streams
                const langs = v.langs;
                const list = MOCK_STREAMS.filter((s) => !langs || langs.indexOf(s.lang.toUpperCase()) >= 0);
                return res.end(JSON.stringify({
                    data: {
                        streams: {
                            edges: list.map((s) => ({
                                node: {
                                    id: s.id, title: s.title, viewersCount: s.viewersCount,
                                    createdAt: '2026-12-28T06:00:00Z',
                                    broadcaster: { login: s.login, displayName: s.displayName, profileImageURL: base + '/img/av/' + s.login + '.jpg' },
                                    game: { name: s.game },
                                    previewImageURL: base + '/img/prev/' + s.login + '.jpg',
                                },
                            })),
                        },
                    },
                }));
            });
            return;
        }
        if (u.indexOf('/api/channel/hls/') === 0) {
            res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
            return res.end([
                '#EXTM3U',
                '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="1080p60",NAME="1080p60 (source)",AUTOSELECT=YES,DEFAULT=YES',
                '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="1080p60",FRAME-RATE=60.000',
                base + '/hls/1080p60.m3u8',
                '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p60",NAME="720p60",AUTOSELECT=YES,DEFAULT=YES',
                '#EXT-X-STREAM-INF:BANDWIDTH=3400000,RESOLUTION=1280x720,CODECS="avc1.4D4020,mp4a.40.2",VIDEO="720p60",FRAME-RATE=60.000',
                base + '/hls/720p60.m3u8',
                '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p30",NAME="720p",AUTOSELECT=YES,DEFAULT=YES',
                '#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p30",FRAME-RATE=30.000',
                base + '/hls/720p.m3u8',
                '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="480p30",NAME="480p",AUTOSELECT=YES,DEFAULT=YES',
                '#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=852x480,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="480p30",FRAME-RATE=30.000',
                base + '/hls/480p.m3u8',
                '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="audio_only",NAME="audio_only",AUTOSELECT=NO,DEFAULT=NO',
                '#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"',
                base + '/hls/audio_only.m3u8',
            ].join('\n'));
        }
        if (u.indexOf('/hls/') === 0 && u.indexOf('.m3u8') > 0) {
            const lines = [
                '#EXTM3U',
                '#EXT-X-VERSION:3',
                '#EXT-X-TARGETDURATION:2',
                '#EXT-X-MEDIA-SEQUENCE:' + seqBase,
            ];
            for (let i = 0; i < 4; i++) {
                lines.push('#EXTINF:2.000,');
                lines.push(base + '/seg/' + (seqBase + i) + '.ts');
            }
            res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
            return res.end(lines.join('\n'));
        }
        const sm = /^\/seg\/(\d+)\.ts/.exec(u);
        if (sm) {
            const seq = Number(sm[1]);
            requestedSeqs.push(seq);
            res.writeHead(200, { 'Content-Type': 'video/mp2t' });
            return res.end(makeTsSegment(seq));
        }
        if (u.indexOf('/img/') === 0) {
            res.writeHead(200, { 'Content-Type': 'image/jpeg' });
            return res.end(o.jpeg || TINY_JPEG);
        }
        res.writeHead(404);
        res.end('not found');
    });

    const ircSrv = net.createServer((sock) => {
        ircSockets.add(sock);
        let buf = '';
        sock.setEncoding('utf8');
        sock.on('data', (d) => {
            buf += d;
            let idx;
            while ((idx = buf.indexOf('\n')) >= 0) {
                const l = buf.slice(0, idx).replace(/\r$/, '');
                buf = buf.slice(idx + 1);
                const jm = /^JOIN\s+#([^\s]+)/.exec(l);
                if (jm) {
                    const ch = jm[1];
                    sock.write(':tmi.twitch.tv 001 justinfan12345 :Welcome, GLHF!\r\n');
                    sock.write(':tmi.twitch.tv 366 justinfan12345 #' + ch + ' :End of /NAMES list\r\n');
                    sock.write('PING :tmi.twitch.tv\r\n');
                    for (let i = 0; i < SAMPLE_CHAT.length; i++) {
                        const row = SAMPLE_CHAT[i];
                        sock.write('@color=' + row[1] + ';display-name=' + row[0] + ';id=m' + i + ' :' + row[0] + '!' + row[0] + '@' + row[0] + '.tmi.twitch.tv PRIVMSG #' + ch + ' :' + row[2] + '\r\n');
                    }
                }
            }
        });
        sock.on('close', () => ircSockets.delete(sock));
        sock.on('error', () => {});
    });

    let base = '';
    return new Promise((resolve) => {
        httpSrv.listen(0, '127.0.0.1', () => {
            const hp = httpSrv.address().port;
            base = 'http://127.0.0.1:' + hp;
            ircSrv.listen(0, '127.0.0.1', () => {
                const ip = ircSrv.address().port;
                resolve({
                    gqlUrl: base + '/gql',
                    usherUrl: base,
                    ircUrl: 'irc://127.0.0.1:' + ip,
                    requestedSeqs,
                    advanceSeq(n) { seqBase += (n || 1); },
                    close() {
                        ircSockets.forEach((s) => { try { s.destroy(); } catch (e) { /* ignore */ } });
                        return Promise.all([
                            new Promise((r) => httpSrv.close(() => r())),
                            new Promise((r) => ircSrv.close(() => r())),
                        ]);
                    },
                });
            });
        });
    });
}

module.exports = { createMockTwitch, MOCK_STREAMS, MOCK_GAMES, SAMPLE_CHAT };
