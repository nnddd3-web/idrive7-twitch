'use strict';
/**
 * fake-player.js - stand-in for tvh-player in local tests and screenshots.
 * Reads MPEG-TS bytes on stdin, writes a valid MGVF header + I420 frame to MGU_VIDEO_PATH,
 * and emits MGU JSON events on stdout.
 */
const fs = require('fs');

const videoPath = process.env.MGU_VIDEO_PATH;
let bytes = 0;
let frames = 0;
let paused = false;
let opened = false;

function writeFrame() {
    if (!videoPath || paused) return;
    const w = 64, h = 36, nslot = 3;
    const frameBytes = w * h * 3 / 2;
    const buf = Buffer.alloc(64 + frameBytes * nslot);
    buf.writeUInt32LE(0x4656474d, 0); // MGVF
    buf.writeUInt32LE(1, 4);          // version
    buf.writeUInt32LE(w, 8);
    buf.writeUInt32LE(h, 12);
    buf.writeUInt32LE(++frames, 16);
    buf.writeUInt32LE(frames % nslot, 20);
    buf.writeUInt32LE(nslot, 24);
    buf.writeUInt32LE(1, 28);         // BT.709
    buf.writeUInt32LE(0, 32);         // limited range
    try { fs.writeFileSync(videoPath, buf); } catch (e) { /* ignore */ }
}

const emit = (ev) => process.stdout.write('MGU ' + JSON.stringify(ev) + '\n');

process.stdin.on('data', (d) => {
    bytes += d.length;
    if (!opened && bytes >= 188) {
        opened = true;
        writeFrame();
        emit({ ev: 'open', video: { codec: 'h264', w: 1280, h: 720, fps: 60 }, audio: { codec: 'aac', channels: 2 } });
        emit({ ev: 'decoder', ok: true, hw: false });
        emit({ ev: 'audio', ok: true });
    }
});

const tick = setInterval(() => {
    if (!opened) return;
    writeFrame();
    emit({ ev: 'tick', pos: frames * 0.25, buffering: false, paused, bytes, frames });
}, 250);

// fd 3 control pipe
try {
    const ctl = fs.createReadStream(null, { fd: 3 });
    ctl.setEncoding('utf8');
    ctl.on('data', (d) => {
        String(d).split('\n').forEach((line) => {
            const cmd = line.trim();
            if (cmd === 'pause') paused = true;
            else if (cmd === 'resume') paused = false;
            else if (cmd === 'quit') { clearInterval(tick); process.exit(0); }
        });
    });
} catch (e) { /* no ctl fd */ }

process.on('SIGTERM', () => { clearInterval(tick); process.exit(0); });
