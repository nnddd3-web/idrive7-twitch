'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * cleanup.js - removes the shared video frame file in /dev/shm on stop or uninstall.
 * Never fails (non-zero exit would block systemd stop or uninstall).
 */
try {
    require('fs').unlinkSync(require('./player').VIDEO_PATH);
    console.log('nnddd3-twitch: removed video frame file');
} catch (e) { /* already removed */ }
process.exit(0);
