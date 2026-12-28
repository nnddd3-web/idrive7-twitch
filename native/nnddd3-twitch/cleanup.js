'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * cleanup.js - removes the shared video frame file and RAM thumbnail cache on stop or uninstall.
 * Never fails (non-zero exit would block systemd stop or uninstall).
 */
const fs = require('fs');
const path = require('path');

const videoPath = process.env.TW_VIDEO_PATH || require('./player').VIDEO_PATH;
const artDir = process.env.TW_ART_DIR || '/run/nnddd3-twitch-art';

try {
    fs.unlinkSync(videoPath);
    console.log('nnddd3-twitch: removed video frame file');
} catch (e) { /* already removed */ }

function removeDirRecursive(dir) {
    if (!fs.existsSync(dir)) return;
    const names = fs.readdirSync(dir);
    for (let i = 0; i < names.length; i++) {
        const p = path.join(dir, names[i]);
        try {
            if (fs.lstatSync(p).isDirectory()) removeDirRecursive(p);
            else fs.unlinkSync(p);
        } catch (e) { /* ignore */ }
    }
    fs.rmdirSync(dir);
}

try {
    if (fs.existsSync(artDir)) {
        removeDirRecursive(artDir);
        console.log('nnddd3-twitch: removed RAM art cache');
    }
} catch (e) { /* already removed */ }

process.exit(0);
