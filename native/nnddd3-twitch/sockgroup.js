'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * sockgroup.js - restricts /run/nnddd3-twitch.sock to the nnddd3_twitch app's own gid (0660).
 * While the app is not installed it stays root-only (0600).
 *
 * Plain Node 8.
 */
const fs = require('fs');
const path = require('path');

const APP = 'nnddd3_twitch';
const SOCK = '/run/nnddd3-twitch.sock';

function appGid(name, oapDir) {
    const dir = oapDir || process.env.TW_OAP_DIR || '/var/opt/public/oap';
    let dirs = [];
    try { dirs = fs.readdirSync(dir).filter((d) => /^oap_\d+$/.test(d)); } catch (e) { return null; }
    for (let i = 0; i < dirs.length; i++) {
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(dir, dirs[i], 'source', 'package.json'), 'utf8'));
            if (pkg && pkg.name === name) return fs.statSync(path.join(dir, dirs[i])).gid;
        } catch (e) { /* skip unreadable entries */ }
    }
    return null;
}

function apply(sockPath, oapDir) {
    const gid = appGid(APP, oapDir);
    if (gid === null || gid === 0) {
        fs.chownSync(sockPath, 0, 0);
        fs.chmodSync(sockPath, 0o600);
        return null;
    }
    fs.chownSync(sockPath, 0, gid);
    fs.chmodSync(sockPath, 0o660);
    return gid;
}

if (require.main === module) {
    try {
        const g = apply(process.argv[2] || SOCK);
        console.log('nnddd3-twitch socket: ' + (g === null ? 'root only (app not installed)' : 'group ' + g));
    } catch (e) {
        console.log('nnddd3-twitch socket: ' + e.message);
    }
    process.exit(0);
}

module.exports = { appGid, apply, APP, SOCK };
