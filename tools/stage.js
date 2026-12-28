'use strict';
/**
 * stage.js - draws Twitch iDrive 7 pages on PC (1920x720 PNG) using the real app UI,
 * store, service, kit Canvas/Recorder, and Cyrillic font atlas.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'apps', 'nnddd3_twitch');
const KIT = path.join(ROOT, 'kit', 'runtime');
const record = require(path.join(KIT, 'record'));
const { Canvas } = require(path.join(KIT, 'canvas'));
const FS = require(path.join(KIT, 'fullscreen'));
const { createMockTwitch } = require('./mock-twitch');
const { createService } = require(path.join(ROOT, 'native', 'nnddd3-twitch', 'service'));
const { createStore } = require(path.join(APP, 'store'));
const { createUi } = require(path.join(APP, 'ui'));

const W = 1600, H = 520, VID = 8;
const PLACE = { x: 0, y: 0, w: 1920, h: 720, full: true, scale: 1.165, ox: 70, oy: 51, extra: 49 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function createStage() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'twitch-stage-'));
    const mock = await createMockTwitch();
    const svc = createService({
        stateDir: path.join(tmp, 'state'),
        artDir: path.join(tmp, 'art'),
        uid: null,
        exit: false,
        quiet: true,
        childEnv: {
            TW_SYSTEM_DNS: '1',
            TW_GQL_URL: mock.gqlUrl,
            TW_USHER_URL: mock.usherUrl,
            TW_IRC_URL: mock.ircUrl,
            TW_POLL_MS: '800',
        },
        playerBin: process.execPath,
        playerArgs: [path.join(ROOT, 'test', 'fake-player.js')],
        playerCwd: tmp,
        videoPath: path.join(tmp, 'video'),
    });
    svc.start();

    const values = { quality: '720p60', lang: 'ru', chatDefault: true, gain: '9', even: false, wheel: true, bgMode: 'stop', parkStopMin: '60' };
    const settings = { get: (k) => values[k], set: (k, v) => { values[k] = v; } };
    const store = createStore({ ask: (m) => svc.command(m), setImage: record.setImage, settings });
    const S = store.S;
    const B = { font: 'bold', literal: true };
    const M = { font: 'label', literal: true };

    const targets = [];
    const btn = (cv, key, x, y, w, h, fn) => { targets.push({ key, x, y, w, h, run: fn }); return cv; };

    // Preview stand-in for video surface (software path doesn't decode H.264)
    function previewStandIn(cv, x, y, w, h, pb) {
        cv.fillRect(x, y, w, h, '#14111f');
        // Diagonal subtle cinema gradient bands
        cv.roundRect(x + 28, y + 28, w - 56, h - 56, 16, '#1f1833');
        cv.strokeRoundRect(x + 28, y + 28, w - 56, h - 56, 16, 1.5, '#3b2963');
        cv.roundRect(x + 56, y + 56, 118, 32, 8, '#e91916');
        cv.text('LIVE 720p60', x + 115, y + 78, 15, '#ffffff', Object.assign({ align: 'center' }, B));
        cv.text('H.264 + AAC MPEG-TS (mgu-render video layer)', x + 190, y + 78, 16, '#b78aff', M);
        cv.text(pb.displayName || pb.login || 'Twitch', x + w / 2, y + h / 2 - 10, 42, '#ffffff', Object.assign({ align: 'center' }, B));
        cv.text(pb.title || '', x + w / 2, y + h / 2 + 34, 20, '#b0b0c2', Object.assign({ align: 'center' }, M));
        cv.text(pb.game || '', x + w / 2, y + h / 2 + 68, 18, '#b78aff', Object.assign({ align: 'center' }, B));
    }

    const ui2 = createUi({
        store, B, M, btn,
        env: { W, VID, version: '0.1.1', videoReady: () => false, previewStandIn },
    });

    function frame() {
        targets.length = 0;
        if (S.page === 'player') {
            const rec = new record.Recorder(W, 600, { textScale: 1.2 });
            ui2.drawPlayer(rec, W, 600);
            const c = new Canvas(1920, 720);
            record.play(rec.words(), c, 1.2);
            return { png: c.png(), targets: targets.slice() };
        }
        const rec = new record.Recorder(W, H, { textScale: PLACE.scale });
        rec.own = true;
        rec.place = PLACE;
        rec.extra = PLACE.extra;
        const A = FS.area(rec);
        ui2.draw(rec, A, H + PLACE.extra);
        const pageC = new Canvas(Math.round(W * PLACE.scale), Math.round((H + PLACE.extra) * PLACE.scale));
        record.play(rec.words(), pageC, PLACE.scale);
        const c = new Canvas(1920, 720);
        c.clear('#0b0b10');
        c.blit(pageC, PLACE.ox, PLACE.oy);
        // Stand-in HMI top bar + left back strip
        c.fillRect(0, 0, 1920, 76, '#050508');
        c.fillRect(0, 76, 84, 644, '#09090d');
        c.text('Twitch', 112, 48, 28, '#ffffff', B);
        c.text('10:25', 1840, 48, 22, '#d0d0dd', Object.assign({ align: 'right' }, M));
        c.text('<', 42, 400, 32, '#88889a', Object.assign({ align: 'center' }, B));
        return { png: c.png(), targets: targets.slice() };
    }

    async function waitFor(fn, ms, label) {
        const end = Date.now() + (ms || 5000);
        while (Date.now() < end) {
            await store.poll();
            if (fn()) return;
            await sleep(80);
        }
        throw new Error('timeout waiting for ' + label);
    }

    async function close() {
        svc.stop(0);
        await mock.close();
        try {
            fs.readdirSync(tmp).forEach((n) => {
                const p = path.join(tmp, n);
                if (fs.lstatSync(p).isDirectory()) return;
                fs.unlinkSync(p);
            });
        } catch (e) { /* best effort */ }
    }

    return { store, S, svc, mock, frame, waitFor, close };
}

module.exports = { createStage, ROOT };
