'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * art.js - decodes JPEG thumbnails and box art in the backend client and scales
 * them cleanly (area-average cover fit) to raw opaque RGBA bytes for mgu-render.
 *
 * Plain Node 8.
 */
let jpeg = null;

function decode(bytes) {
    if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
        throw new Error('not a JPEG');
    }
    if (!jpeg) jpeg = require('./jpeg_decoder');
    const j = jpeg(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 6, maxMemoryUsageInMB: 96 });
    if (!j || !j.width || !j.height) throw new Error('empty image');
    return { w: j.width, h: j.height, d: j.data };
}

function scaleCover(p, bw, bh) {
    const s = Math.max(bw / p.w, bh / p.h), inv = 1 / s;
    const ox = (p.w * s - bw) / 2, oy = (p.h * s - bh) / 2;
    const out = Buffer.alloc(bw * bh * 4);
    const x0 = new Int32Array(bw), x1 = new Int32Array(bw);
    for (let x = 0; x < bw; x++) {
        x0[x] = Math.min(p.w - 1, Math.max(0, Math.floor((x + ox) * inv)));
        x1[x] = Math.min(p.w, Math.max(x0[x] + 1, Math.floor((x + ox + 1) * inv)));
    }
    for (let y = 0; y < bh; y++) {
        const sy0 = Math.min(p.h - 1, Math.max(0, Math.floor((y + oy) * inv)));
        const sy1 = Math.min(p.h, Math.max(sy0 + 1, Math.floor((y + oy + 1) * inv)));
        for (let x = 0; x < bw; x++) {
            let r = 0, g = 0, b = 0, k = 0;
            for (let yy = sy0; yy < sy1; yy++) {
                let i = (yy * p.w + x0[x]) * 4;
                for (let xx = x0[x]; xx < x1[x]; xx++, i += 4) {
                    r += p.d[i]; g += p.d[i + 1]; b += p.d[i + 2]; k++;
                }
            }
            const d = (y * bw + x) * 4;
            out[d] = (r / k + 0.5) | 0;
            out[d + 1] = (g / k + 0.5) | 0;
            out[d + 2] = (b / k + 0.5) | 0;
            out[d + 3] = 255;
        }
    }
    return out;
}

function cover(bytes, w, h) {
    return scaleCover(decode(bytes), w, h);
}

module.exports = { cover, decode, scaleCover };
