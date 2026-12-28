'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * check.js - post-install health probe for mgu-deploy.
 */
const net = require('net');
const sockPath = process.argv[2] || '/run/nnddd3-twitch.sock';
let tries = 0;

function retry(why) {
    if (++tries >= 10) { console.error('nnddd3-twitch: ' + why); process.exit(1); }
    setTimeout(attempt, 1000);
}

function attempt() {
    const c = net.connect(sockPath);
    let buf = '';
    const t = setTimeout(() => { c.destroy(); retry('no answer'); }, 3000);
    c.on('connect', () => c.write('{"cmd":"status"}\n'));
    c.on('data', (d) => {
        buf += d;
        const i = buf.indexOf('\n');
        if (i < 0) return;
        clearTimeout(t);
        c.destroy();
        try {
            const s = JSON.parse(buf.slice(0, i));
            console.log('nnddd3-twitch ' + s.version + ' ready (online: ' + !!s.online + ')');
            process.exit(0);
        } catch (e) { retry('bad answer'); }
    });
    c.on('error', (e) => { clearTimeout(t); retry(e.code || e.message); });
}

attempt();
