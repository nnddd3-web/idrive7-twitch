'use strict';
/**
 * live_smoke.js - verifies real Twitch endpoints (GQL, Usher HLS, TS sync byte, TLS IRC).
 * Run manually when online: node test/live_smoke.js
 */
const assert = require('assert');
const { createNet } = require('../native/nnddd3-twitch/netx');
const { createTwitch } = require('../native/nnddd3-twitch/twitch');
const { parseMediaPlaylist } = require('../native/nnddd3-twitch/hls_live');
const { createChat } = require('../native/nnddd3-twitch/irc_chat');

(async () => {
    const nx = createNet({ systemDns: true });
    const tw = createTwitch({ nx, log: console.log });

    const top = await tw.topStreams('ru', 5);
    assert.ok(top.length > 0, 'Expected live RU streams');
    console.log('LIVE TOP RU:', top.length, 'first:', top[0].login, top[0].viewers, 'viewers');

    const cats = await tw.topCategories(5);
    assert.ok(cats.length > 0, 'Expected categories');
    console.log('LIVE CATEGORIES:', cats.map((c) => c.name).join(', '));

    const srch = await tw.search(top[0].login.slice(0, 4));
    assert.ok(srch.channels.length > 0 || srch.categories.length > 0, 'Expected search results');
    console.log('LIVE SEARCH:', srch.channels.length, 'channels,', srch.categories.length, 'categories');

    const resolved = await tw.resolveStream(top[0].login, '720p60');
    assert.ok(resolved.variant && resolved.variant.url, 'Expected playable H.264/AAC variant');
    console.log('LIVE VARIANT:', resolved.variant.name, resolved.variant.width + 'x' + resolved.variant.height, resolved.variant.codecs);

    const mediaRes = await nx.request({ method: 'GET', url: resolved.variant.url, timeoutMs: 12000 });
    assert.strictEqual(mediaRes.status, 200);
    const playlist = parseMediaPlaylist(mediaRes.body.toString('utf8'));
    assert.ok(playlist.segments.length > 0, 'Expected HLS segments');
    const segUrl = playlist.segments[playlist.segments.length - 1].uri;
    const seg = await nx.stream({ url: segUrl, timeoutMs: 12000 });
    assert.strictEqual(seg.status, 200);
    const firstByte = await new Promise((resolve, reject) => {
        seg.res.once('data', (d) => { seg.abort(); resolve(d[0]); });
        seg.res.once('error', reject);
    });
    assert.strictEqual(firstByte, 0x47, 'Expected MPEG-TS sync byte 0x47');
    console.log('LIVE TS SEGMENT SYNC BYTE: 0x' + firstByte.toString(16));

    const chat = createChat({ nx, log: console.log });
    chat.join(top[0].login);
    await new Promise((r) => setTimeout(r, 2500));
    const cs = chat.state();
    chat.stop();
    assert.strictEqual(cs.connected, true, 'Expected TLS IRC connection');
    console.log('LIVE TLS IRC CONNECTED:', cs.channel, 'msgs:', cs.count);
    console.log('LIVE SMOKE PASS');
    process.exit(0);
})().catch((e) => {
    console.error('LIVE SMOKE FAIL:', e && e.stack || e);
    process.exit(1);
});
