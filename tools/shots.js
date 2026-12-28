'use strict';
/**
 * shots.js - renders 1920x720 PNG previews of every Twitch iDrive 7 screen.
 *   node tools/shots.js [outDir]
 */
const fs = require('fs');
const path = require('path');
const { createStage, ROOT } = require('./stage');

const outDir = path.resolve(process.argv[2] || path.join(ROOT, '.cache', 'shots'));

(async () => {
    fs.mkdirSync(outDir, { recursive: true });
    const st = await createStage();
    const save = (name) => {
        const f = st.frame();
        fs.writeFileSync(path.join(outDir, name + '.png'), f.png);
        console.log('shot ' + name + '.png (' + f.png.length + ' bytes)');
    };

    await st.store.loadTop(true);
    st.S.toast = null;
    save('top-ru');

    await st.store.goCategories();
    st.S.toast = null;
    save('categories');

    await st.store.toggleFav('justcooman');
    await st.store.toggleFav('nix');
    await st.store.toggleFav('offline_friend');
    await st.store.goFavorites();
    save('favorites');

    st.store.goSearch();
    st.S.toast = null;
    st.S.search.field.value = 'coom';
    st.S.search.field.caret = 4;
    await st.store.runSearch();
    save('search');

    await st.store.openStream(st.S.top.items[0], st.S.top.items);
    st.S.toast = null;
    await st.waitFor(() => st.store.chatMessages().length >= 5, 5000, 'chat messages');
    st.S.chatOpen = true;
    save('player-chat');

    st.S.chatOpen = false;
    st.S.overlayUntil = Date.now() + 60000;
    save('player-fullscreen');

    await st.close();
    process.exit(0);
})().catch((e) => {
    console.error('shots failed:', e && e.stack || e);
    process.exit(1);
});
