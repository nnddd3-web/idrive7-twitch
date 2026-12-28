'use strict';
/**
 * test/run.js - comprehensive unit + integration suite (must pass on Node.js v8.17.0!).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { parseMasterM3U8, selectVariant, cleanLogin } = require('../native/nnddd3-twitch/twitch');
const { parseMediaPlaylist, openLiveHls } = require('../native/nnddd3-twitch/hls_live');
const { parseIrcLine, readableColor } = require('../native/nnddd3-twitch/irc_chat');
const { createNet } = require('../native/nnddd3-twitch/netx');
const { createStage, ROOT } = require('../tools/stage');
const { cleanText } = require('../apps/nnddd3_twitch/ui');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

/* 1. Syntax check of all project JS files on current Node runtime (Node 8) */
test('all app and native JS files parse cleanly', () => {
    const dirs = [
        path.join(ROOT, 'native', 'nnddd3-twitch'),
        path.join(ROOT, 'apps', 'nnddd3_twitch'),
    ];
    dirs.forEach((d) => {
        fs.readdirSync(d).filter((f) => f.endsWith('.js')).forEach((f) => {
            const p = path.join(d, f);
            const code = fs.readFileSync(p, 'utf8');
            new vm.Script(code, { filename: p });
        });
    });
});

/* 2. Cyrillic glyph coverage across all UI Russian text and sample chat */
test('cyrillic.json covers 100% of UI strings and chat symbols', () => {
    const cyr = JSON.parse(fs.readFileSync(path.join(ROOT, 'kit', 'runtime', 'fonts', 'cyrillic.json'), 'utf8'));
    const glyphs = cyr.sizes[0].glyphs;
    const files = [
        path.join(ROOT, 'apps', 'nnddd3_twitch', 'ui.js'),
        path.join(ROOT, 'apps', 'nnddd3_twitch', 'store.js'),
        path.join(ROOT, 'apps', 'nnddd3_twitch', 'svc.js'),
        path.join(ROOT, 'apps', 'nnddd3_twitch', 'app.json'),
    ];
    const missing = new Set();
    files.forEach((p) => {
        const txt = fs.readFileSync(p, 'utf8');
        // Extract Cyrillic chars and UI punctuation
        for (let i = 0; i < txt.length; i++) {
            const ch = txt[i];
            const cp = ch.charCodeAt(0);
            if (cp >= 0x0400 && cp <= 0x04ff) {
                if (!glyphs[String(cp)]) missing.add(ch + ' (U+' + cp.toString(16) + ')');
            }
        }
    });
    ['–', '—', '…', '←', '↑', '→', '↓', '−', '│', '✓', '✕'].forEach((ch) => {
        const cp = ch.charCodeAt(0);
        if (!glyphs[String(cp)]) missing.add(ch + ' (U+' + cp.toString(16) + ')');
    });
    assert.strictEqual(missing.size, 0, 'Missing glyphs in cyrillic.json: ' + Array.from(missing).join(', '));
    assert.strictEqual(cleanText('«Привет» — тест ★'), '"Привет" — тест *');
});

/* 3. Usher Master M3U8 parsing & H.264-only variant selection */
test('twitch master M3U8 filters HEVC/AV1 and picks requested quality', () => {
    const master = [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="1440p60",NAME="1440p60",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=2560x1440,CODECS="hvc1.2.4.L150,mp4a.40.2",VIDEO="1440p60",FRAME-RATE=60.000',
        'https://cdn.example/hevc.m3u8',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="1080p60",NAME="1080p60 (source)",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="1080p60",FRAME-RATE=60.000',
        'https://cdn.example/1080p60.m3u8',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p60",NAME="720p60",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=3400000,RESOLUTION=1280x720,CODECS="avc1.4D4020,mp4a.40.2",VIDEO="720p60",FRAME-RATE=60.000',
        'https://cdn.example/720p60.m3u8',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p30",NAME="720p",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p30",FRAME-RATE=30.000',
        'https://cdn.example/720p30.m3u8',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="480p30",NAME="480p",AUTOSELECT=YES,DEFAULT=YES',
        '#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=852x480,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="480p30",FRAME-RATE=30.000',
        'https://cdn.example/480p.m3u8',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="audio_only",NAME="audio_only",AUTOSELECT=NO,DEFAULT=NO',
        '#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"',
        'https://cdn.example/audio.m3u8',
    ].join('\n');

    const vars = parseMasterM3U8(master);
    assert.strictEqual(vars.some((v) => v.url.indexOf('hevc') >= 0), false, 'HEVC must be rejected');
    assert.strictEqual(selectVariant(vars, '720p60').url, 'https://cdn.example/720p60.m3u8');
    assert.strictEqual(selectVariant(vars, '720p').url, 'https://cdn.example/720p30.m3u8');
    assert.strictEqual(selectVariant(vars, 'source').url, 'https://cdn.example/1080p60.m3u8');
    assert.strictEqual(selectVariant(vars, '480p').url, 'https://cdn.example/480p.m3u8');
    assert.strictEqual(selectVariant(vars, 'audio_only').audioOnly, true);
    assert.strictEqual(cleanLogin('@JustCooman '), 'justcooman');
    assert.strictEqual(cleanLogin('bad login!'), '');
});

/* 4. Live HLS sliding-window playlist parser + deduplication */
test('live HLS sequence tracking downloads new segments without duplicates', async () => {
    const p = parseMediaPlaylist('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:42\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\na.ts\n#EXTINF:2.0,\nb.ts\n');
    assert.strictEqual(p.sequence, 42);
    assert.strictEqual(p.segments.length, 2);

    const mock = await require('../tools/mock-twitch').createMockTwitch();
    const nx = createNet({ systemDns: true });
    let chunks = 0;
    const h = openLiveHls({
        nx,
        url: mock.usherUrl + '/hls/720p60.m3u8',
        pollMs: 120,
        write(buf) {
            assert.strictEqual(buf[0], 0x47);
            chunks++;
            return true;
        },
        drain(fn) { fn(); },
    });
    await new Promise((r) => setTimeout(r, 250));
    const afterStart = mock.requestedSeqs.slice();
    assert.strictEqual(afterStart.length, 3, 'initial load starts 3 segments behind live edge');
    mock.advanceSeq(2);
    await new Promise((r) => setTimeout(r, 1000));
    h.stop();
    await mock.close();
    const unique = new Set(mock.requestedSeqs);
    assert.strictEqual(unique.size, mock.requestedSeqs.length, 'no duplicate segments fetched');
    assert.ok(chunks >= 5, 'expected >= 5 TS chunks, got ' + chunks);
});

/* 5. IRCv3 parser & dark color contrast boost */
test('IRCv3 parser handles tags, Cyrillic, PING/PONG, and dark colors', () => {
    const ping = parseIrcLine('PING :tmi.twitch.tv\r\n');
    assert.strictEqual(ping.type, 'ping');
    assert.strictEqual(ping.token, ':tmi.twitch.tv');

    const pm = parseIrcLine('@color=#000080;display-name=Иван\\sП.;id=abc123 :ivan!ivan@ivan.tmi.twitch.tv PRIVMSG #nix :Привет мир!\r\n');
    assert.strictEqual(pm.type, 'privmsg');
    assert.strictEqual(pm.msg.user, 'Иван П.');
    assert.strictEqual(pm.msg.text, 'Привет мир!');
    assert.notStrictEqual(readableColor('#000000', 'x').toLowerCase(), '#000000', 'pure black must be brightened');
});

/* 6. Full end-to-end stage integration (browse, favorites, search, play + chat, driving unaffected) */
test('end-to-end stage: RU top, categories, favorites, search, split chat, fullscreen', async () => {
    const st = await createStage();
    try {
        await st.store.loadTop(true);
        assert.ok(st.S.top.items.length >= 5, 'top RU streams loaded');

        await st.store.goCategories();
        assert.ok(st.S.categories.items.length >= 4, 'categories loaded');

        await st.store.toggleFav('nix');
        assert.ok(st.store.isFav('nix'), 'nix added to favorites');
        await st.store.goFavorites();
        assert.strictEqual(st.S.favorites.items[0].login, 'nix');

        st.store.goSearch();
        st.S.search.field.value = 'just';
        await st.store.runSearch();
        assert.ok(st.S.search.channels.some((c) => c.login === 'justcooman'), 'search found justcooman');

        await st.store.openStream(st.S.top.items[0], st.S.top.items);
        await st.waitFor(() => st.store.chatMessages().length >= 5, 5000, 'chat messages');
        assert.ok(st.store.playing(), 'stream active');

        // Split view contains collapse/expand and dock controls
        st.S.chatOpen = true;
        const splitFrame = st.frame();
        assert.ok(splitFrame.targets.some((t) => t.key === 'pl_expand'), 'expand button present');
        assert.ok(splitFrame.targets.some((t) => t.key === 'pl_qual'), 'quality button present');

        // Fullscreen view toggle keeps video + OSD buttons
        st.S.chatOpen = false;
        st.S.overlayUntil = Date.now() + 5000;
        const fsFrame = st.frame();
        assert.ok(fsFrame.targets.some((t) => t.key === 'fs_chat'), 'show chat button present');
        assert.ok(fsFrame.targets.some((t) => t.key === 'fs_zoom'), 'zoom toggle present');

        // Ensure no driving/parked blanking exists anywhere in app code
        const mainSrc = fs.readFileSync(path.join(ROOT, 'apps', 'nnddd3_twitch', 'main.js'), 'utf8');
        const uiSrc = fs.readFileSync(path.join(ROOT, 'apps', 'nnddd3_twitch', 'ui.js'), 'utf8');
        assert.strictEqual(/drivegate|parkedOnly|statusCarSpeed/.test(mainSrc + uiSrc), false, 'no speed/gear blanking allowed');
    } finally {
        await st.close();
    }
});

(async () => {
    let passed = 0;
    for (let i = 0; i < tests.length; i++) {
        const t = tests[i];
        try {
            await t.fn();
            console.log('PASS:', t.name);
            passed++;
        } catch (e) {
            console.error('FAIL:', t.name, '\n', e && e.stack || e);
            process.exit(1);
        }
    }
    console.log('All ' + passed + ' tests passed.');
    process.exit(0);
})();
