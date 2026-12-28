'use strict';
/**
 * ui.js - Twitch iDrive 7 UI renderer (navigation grids, Russian chat split view,
 * fullscreen video OSD, quality picker, and on-screen keyboard).
 * Uses vector icons (never emojis) so every symbol renders cleanly on OpenGL ES
 * and in software PNG fallback without missing glyphs.
 *
 * Node 8 only: no ?. ?? object spread, class fields or optional catch binding.
 */
const { QUALITIES, ART_W, ART_H, BOX_W, BOX_H, formatViewers, qualityLabel } = require('./store');

const C = {
    bg: '#0b0b10',
    rail: '#121219',
    panel: '#101017',
    card: '#181822',
    cardHover: '#222230',
    pill: '#262634',
    line: '#2e2e3f',
    accent: '#9146ff',
    accentSoft: '#2d1c4d',
    accentBright: '#b78aff',
    live: '#e91916',
    green: '#34c759',
    amber: '#ffb020',
    text: '#ffffff',
    grey: '#b0b0c2',
    dim: '#757589',
    black: '#000000',
};

const RAIL_W = 196;
const VIDEO_SPLIT_W = 1066; // 1280px physical at scale 1.2 (exact 16:9 @ 720p)

const ALPHA = (hex, a) => {
    const s = String(hex).replace('#', '').slice(0, 6);
    const al = ('0' + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16)).slice(-2);
    return '#' + s + al;
};

// Keep ASCII, Latin-1, Cyrillic, and verified punctuation present in cyrillic.json
const KEEP_SYM = /[–—…€←↑→↓−│✓✕]/;
const CHAR_MAP = {
    '«': '"', '»': '"', '„': '"', '“': '"', '”': '"', '‘': "'", '’': "'",
    '•': '-', '·': '-', '×': 'x', '№': '#', '★': '*', '☆': '*', '|': '│',
};
function cleanText(s) {
    const src = String(s == null ? '' : s);
    let out = '';
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        const code = ch.charCodeAt(0);
        if ((code >= 0x20 && code <= 0x7e) || (code >= 0x0400 && code <= 0x04ff) || KEEP_SYM.test(ch)) {
            out += ch;
        } else if (CHAR_MAP[ch] !== undefined) {
            out += CHAR_MAP[ch];
        } else if (code === 9 || code === 10 || code === 13) {
            out += ' ';
        } else if (code >= 0xa1 && code <= 0xff) {
            const norm = ch.normalize ? ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : '';
            if (/^[\x20-\x7e]+$/.test(norm)) out += norm;
        }
    }
    return out;
}

/* ---------- crisp geometric vector icons ---------- */
function drawStar(cv, cx, cy, r, filled, color) {
    const pts = [];
    for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 5;
        const rad = (i % 2 === 0) ? r : r * 0.44;
        pts.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
    }
    if (filled && cv.fillPoly) {
        cv.fillPoly(pts, color);
        return;
    }
    for (let i = 0; i < 10; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % 10];
        cv.line(a[0], a[1], b[0], b[1], filled ? 2.4 : 1.9, color);
    }
    if (filled) {
        // Fill center cleanly on recorders without fillPoly
        for (let k = 0.25; k <= 0.78; k += 0.26) {
            for (let i = 0; i < 10; i++) {
                const a = pts[i];
                const b = pts[(i + 1) % 10];
                cv.line(cx + (a[0] - cx) * k, cy + (a[1] - cy) * k, cx + (b[0] - cx) * k, cy + (b[1] - cy) * k, 3.0, color);
            }
        }
    }
}

function drawPlayIcon(cv, cx, cy, r, color) {
    cv.line(cx - r * 0.45, cy - r * 0.75, cx - r * 0.45, cy + r * 0.75, 2.8, color);
    cv.line(cx - r * 0.45, cy - r * 0.75, cx + r * 0.75, cy, 2.8, color);
    cv.line(cx + r * 0.75, cy, cx - r * 0.45, cy + r * 0.75, 2.8, color);
    cv.line(cx - r * 0.2, cy - r * 0.42, cx + r * 0.42, cy, 3.0, color);
    cv.line(cx - r * 0.2, cy + r * 0.42, cx + r * 0.42, cy, 3.0, color);
}

function drawPauseIcon(cv, cx, cy, r, color) {
    cv.roundRect(cx - r * 0.62, cy - r * 0.72, r * 0.42, r * 1.44, 2, color);
    cv.roundRect(cx + r * 0.2, cy - r * 0.72, r * 0.42, r * 1.44, 2, color);
}

function drawChatIcon(cv, cx, cy, r, color) {
    cv.strokeRoundRect(cx - r * 0.85, cy - r * 0.68, r * 1.7, r * 1.2, 4, 2.0, color);
    cv.line(cx - r * 0.4, cy + r * 0.52, cx - r * 0.45, cy + r * 0.9, 2.0, color);
    cv.line(cx - r * 0.45, cy + r * 0.9, cx - r * 0.05, cy + r * 0.52, 2.0, color);
    cv.line(cx - r * 0.45, cy - r * 0.2, cx + r * 0.45, cy - r * 0.2, 2.0, color);
    cv.line(cx - r * 0.45, cy + r * 0.12, cx + r * 0.2, cy + r * 0.12, 2.0, color);
}

function drawExpandIcon(cv, cx, cy, r, color) {
    const s = r * 0.75;
    cv.line(cx - s, cy - s, cx - s * 0.35, cy - s, 2.0, color);
    cv.line(cx - s, cy - s, cx - s, cy - s * 0.35, 2.0, color);
    cv.line(cx + s, cy - s, cx + s * 0.35, cy - s, 2.0, color);
    cv.line(cx + s, cy - s, cx + s, cy - s * 0.35, 2.0, color);
    cv.line(cx - s, cy + s, cx - s * 0.35, cy + s, 2.0, color);
    cv.line(cx - s, cy + s, cx - s, cy + s * 0.35, 2.0, color);
    cv.line(cx + s, cy + s, cx + s * 0.35, cy + s, 2.0, color);
    cv.line(cx + s, cy + s, cx + s, cy + s * 0.35, 2.0, color);
}

function drawRefreshIcon(cv, cx, cy, r, color) {
    cv.arc(cx, cy, r * 0.65, r * 0.85, 20, 290, color, { round: true });
    cv.line(cx + r * 0.3, cy - r * 0.9, cx + r * 0.75, cy - r * 0.5, 2.0, color);
    cv.line(cx + r * 0.75, cy - r * 0.5, cx + r * 0.25, cy - r * 0.25, 2.0, color);
}

function drawSearchIcon(cv, cx, cy, r, color) {
    cv.arc(cx - r * 0.15, cy - r * 0.15, r * 0.45, r * 0.62, 0, 359, color);
    cv.line(cx + r * 0.28, cy + r * 0.28, cx + r * 0.78, cy + r * 0.78, 2.2, color);
}

function drawBackArrow(cv, cx, cy, r, color) {
    cv.line(cx - r * 0.45, cy, cx + r * 0.65, cy, 2.1, color);
    cv.line(cx - r * 0.5, cy, cx - r * 0.02, cy - r * 0.5, 2.1, color);
    cv.line(cx - r * 0.5, cy, cx - r * 0.02, cy + r * 0.5, 2.1, color);
}

function drawCloseIcon(cv, cx, cy, r, color) {
    cv.line(cx - r, cy - r, cx + r, cy + r, 2.2, color);
    cv.line(cx - r, cy + r, cx + r, cy - r, 2.2, color);
}

function createUi(o) {
    const store = o.store;
    const S = store.S;
    const B = o.B;
    const M = o.M;
    const env = o.env;
    const W = env.W || 1600;
    const now = env.now || Date.now;
    let mute = false;
    const btn = function (cv) { return mute ? cv : o.btn.apply(null, arguments); };
    const center = (opt) => Object.assign({ align: 'center' }, opt);
    const right = (opt) => Object.assign({ align: 'right' }, opt);
    let maxScroll = 0;

    function fit(cv, s, size, w, opt) {
        const text = cleanText(s);
        if (cv.textWidth(text, size, opt || M) <= w) return text;
        let lo = 0;
        let hi = text.length;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (cv.textWidth(text.slice(0, mid) + '…', size, opt || M) <= w) lo = mid;
            else hi = mid - 1;
        }
        return text.slice(0, lo).replace(/\s+$/, '') + '…';
    }

    function wrapLines(cv, s, size, maxW, opt, maxLines) {
        const words = cleanText(s).split(/\s+/).filter(Boolean);
        const lines = [];
        let cur = '';
        for (let i = 0; i < words.length; i++) {
            const cand = cur ? (cur + ' ' + words[i]) : words[i];
            if (!cur || cv.textWidth(cand, size, opt || M) <= maxW) {
                cur = cand;
            } else {
                lines.push(cur);
                if (maxLines && lines.length >= maxLines) return lines;
                cur = words[i];
            }
        }
        if (cur && (!maxLines || lines.length < maxLines)) lines.push(cur);
        return lines;
    }

    function pill(cv, key, x, y, w, h, label, active, fn, opt) {
        const bg = active ? C.accent : C.pill;
        const border = active ? C.accentBright : C.line;
        cv.roundRect(x, y, w, h, Math.min(14, h / 2), bg);
        cv.strokeRoundRect(x, y, w, h, Math.min(14, h / 2), 1.4, border);
        cv.text(fit(cv, label, (opt && opt.size) || 19, w - 18, B), x + w / 2, y + h / 2 + 7, (opt && opt.size) || 19, C.text, center(B));
        btn(cv, key, x, y, w, h, fn, Math.min(14, h / 2));
    }

    function drawToast(cv, x0, w, y) {
        if (!S.toast || now() > S.toast.until) return;
        const txt = fit(cv, S.toast.text, 18, w - 60, B);
        const tw = Math.min(w - 20, Math.max(220, cv.textWidth(txt, 18, B) + 46));
        const tx = x0 + (w - tw) / 2;
        cv.roundRect(tx, y, tw, 44, 22, ALPHA('#0d0d14', 0.94));
        cv.strokeRoundRect(tx, y, tw, 44, 22, 1.5, C.accent);
        cv.text(txt, tx + tw / 2, y + 29, 18, C.text, center(B));
    }

    function drawRail(cv, A, fullH) {
        const ry = A.y;
        const rh = fullH - ry;
        cv.roundRect(A.x, ry, RAIL_W, rh - 6, 16, C.rail);
        cv.strokeRoundRect(A.x, ry, RAIL_W, rh - 6, 16, 1.2, C.line);

        // Brand badge
        cv.roundRect(A.x + 16, ry + 16, 30, 30, 8, C.accent);
        drawChatIcon(cv, A.x + 31, ry + 31, 9, C.text);
        cv.text('TWITCH', A.x + 56, ry + 38, 20, C.text, B);

        const nav = [
            ['top', 'Популярное', () => store.goTop()],
            ['categories', 'Категории', () => store.goCategories()],
            ['favorites', 'Избранное', () => store.goFavorites()],
            ['search', 'Поиск', () => store.goSearch()],
        ];
        let ny = ry + 66;
        for (let i = 0; i < nav.length; i++) {
            const id = nav[i][0];
            const label = nav[i][1];
            const run = nav[i][2];
            const on = S.page === id || (id === 'categories' && S.page === 'category');
            cv.roundRect(A.x + 12, ny, RAIL_W - 24, 52, 12, on ? C.accentSoft : '#00000000');
            if (on) {
                cv.roundRect(A.x + 12, ny + 12, 4, 28, 2, C.accent);
                cv.strokeRoundRect(A.x + 12, ny, RAIL_W - 24, 52, 12, 1.4, C.accent);
            }
            cv.text(label, A.x + 30, ny + 33, 20, on ? C.text : C.grey, on ? B : M);
            btn(cv, 'rail_' + id, A.x + 12, ny, RAIL_W - 24, 52, run, 12);
            ny += 60;
        }

        // Now playing button at bottom of rail
        if (store.active()) {
            const py = ry + rh - 78;
            cv.roundRect(A.x + 12, py, RAIL_W - 24, 60, 12, C.accent);
            drawPlayIcon(cv, A.x + 32, py + 30, 8, C.text);
            cv.text('В эфире', A.x + 48, py + 26, 17, C.text, B);
            cv.text(fit(cv, store.pb().displayName || store.pb().login, 15, RAIL_W - 76, M), A.x + 48, py + 47, 15, '#eee5ff', M);
            btn(cv, 'rail_now', A.x + 12, py, RAIL_W - 24, 60, () => { S.page = 'player'; S.overlayUntil = now() + 6000; }, 12);
        } else {
            const sy = ry + rh - 44;
            const online = S.st.online && !S.svcDown;
            cv.roundRect(A.x + 20, sy + 2, 10, 10, 5, online ? C.green : C.amber);
            cv.text(online ? 'В сети' : 'Офлайн', A.x + 38, sy + 14, 15, online ? C.grey : C.amber, M);
        }
    }

    function drawStreamCard(cv, item, list, x, y, w, h, keyPrefix) {
        const fav = store.isFav(item.login);
        cv.roundRect(x, y, w, h, 14, C.card);
        cv.strokeRoundRect(x, y, w, h, 14, 1.3, C.line);

        // Preview thumbnail (16:9 left/top inside card)
        const tw = w - 20;
        const th = 128;
        const tx = x + 10;
        const ty = y + 10;
        cv.roundRect(tx, ty, tw, th, 10, '#1e1b2e');
        const imgId = item.preview ? store.artId(item.preview, ART_W, ART_H) : null;
        if (imgId != null) {
            cv.image(imgId, tx, ty, tw, th);
        } else {
            cv.roundRect(tx, ty, tw, th, 10, '#22183a');
            drawPlayIcon(cv, tx + tw / 2, ty + th / 2, 14, ALPHA('#ffffff', 0.35));
        }

        // LIVE badge & viewer count
        if (item.live) {
            cv.roundRect(tx + 8, ty + 8, 56, 24, 6, C.live);
            cv.text('LIVE', tx + 36, ty + 26, 14, C.text, center(B));
            const vTxt = formatViewers(item.viewers);
            const vw = Math.max(58, cv.textWidth(vTxt, 14, B) + 18);
            cv.roundRect(tx + 70, ty + 8, vw, 24, 6, ALPHA('#000000', 0.78));
            cv.text(vTxt, tx + 70 + vw / 2, ty + 26, 14, C.text, center(B));
        } else {
            cv.roundRect(tx + 8, ty + 8, 72, 24, 6, ALPHA('#000000', 0.78));
            cv.text('Офлайн', tx + 44, ty + 26, 14, C.grey, center(M));
        }

        // Text metadata
        cv.text(fit(cv, item.displayName || item.login, 19, tw - 42, B), x + 14, ty + th + 26, 19, C.text, B);
        cv.text(fit(cv, item.game || (item.live ? 'Прямой эфир' : 'Не в сети'), 15, tw - 12, M), x + 14, ty + th + 48, 15, C.accentBright, M);
        if (item.title) {
            cv.text(fit(cv, item.title, 15, tw - 12, M), x + 14, ty + th + 69, 15, C.grey, M);
        }

        // Click card body to open stream
        if (item.live) {
            btn(cv, keyPrefix + '_' + item.login, x, y, w - 52, h, () => store.openStream(item, list), 14);
        }
        // Favorite star toggle (top-right corner over thumbnail/meta)
        const sx = x + w - 46;
        const sy = ty + th + 6;
        cv.roundRect(sx, sy, 36, 36, 18, fav ? C.accentSoft : C.pill);
        cv.strokeRoundRect(sx, sy, 36, 36, 18, 1.2, fav ? C.accent : C.line);
        drawStar(cv, sx + 18, sy + 18, 9, fav, fav ? C.amber : C.grey);
        btn(cv, 'fav_' + keyPrefix + '_' + item.login, sx - 6, sy - 6, 48, 48, () => store.toggleFav(item.login), 20);
    }

    function drawStreamGrid(cv, items, list, cx, cy, cw, bottom, keyPrefix, emptyText) {
        if (!items.length) {
            cv.text(emptyText, cx + cw / 2, cy + 120, 22, C.grey, center(M));
            maxScroll = 0;
            return;
        }
        const cols = 3;
        const gap = 16;
        const cardW = Math.floor((cw - gap * (cols - 1)) / cols);
        const cardH = 224;
        const rows = Math.ceil(items.length / cols);
        const totalH = rows * (cardH + gap);
        const viewH = Math.max(100, bottom - cy);
        maxScroll = Math.max(0, totalH - viewH);
        if (S.scroll > maxScroll) S.scroll = maxScroll;
        if (S.scroll < 0) S.scroll = 0;
        cv.scroll = maxScroll > 0;

        for (let i = 0; i < items.length; i++) {
            const col = i % cols;
            const row = Math.floor(i / cols);
            const x = cx + col * (cardW + gap);
            const y = cy + row * (cardH + gap) - S.scroll;
            if (y + cardH < cy - 10 || y > bottom + 10) continue;
            drawStreamCard(cv, items[i], list, x, y, cardW, cardH, keyPrefix);
        }
    }

    function drawTopOrCategory(cv, A, fullH, isCat) {
        const cx = A.x + RAIL_W + 20;
        const cw = A.right - cx;
        let hy = A.y + 8;

        if (isCat) {
            cv.roundRect(cx, hy, 128, 42, 14, C.pill);
            cv.strokeRoundRect(cx, hy, 128, 42, 14, 1.3, C.line);
            drawBackArrow(cv, cx + 22, hy + 21, 9, C.text);
            cv.text('Назад', cx + 74, hy + 28, 17, C.text, center(B));
            btn(cv, 'cat_back', cx, hy, 128, 42, () => store.goCategories(), 14);
            cv.text(fit(cv, S.category.name || 'Категория', 26, cw - 420, B), cx + 144, hy + 29, 26, C.text, B);
        } else {
            cv.text('Популярные эфиры', cx, hy + 29, 26, C.text, B);
        }

        // Language toggle RU | ВСЕ
        pill(cv, 'lang_ru', cx + cw - 278, hy, 64, 42, 'RU', S.lang === 'ru', () => { if (S.lang !== 'ru') store.toggleLang(); }, { size: 17 });
        pill(cv, 'lang_all', cx + cw - 208, hy, 76, 42, 'ВСЕ', S.lang === 'all', () => { if (S.lang !== 'all') store.toggleLang(); }, { size: 17 });
        // Refresh button
        cv.roundRect(cx + cw - 122, hy, 122, 42, 14, C.pill);
        cv.strokeRoundRect(cx + cw - 122, hy, 122, 42, 14, 1.3, C.line);
        drawRefreshIcon(cv, cx + cw - 98, hy + 21, 9, C.text);
        cv.text('Обнов.', cx + cw - 54, hy + 28, 17, C.text, center(B));
        btn(cv, 'btn_refresh', cx + cw - 122, hy, 122, 42, () => isCat ? store.loadCategory(S.category.name, true) : store.loadTop(true), 14);

        const src = isCat ? S.category : S.top;
        const gridY = hy + 58;
        if (S.busy && !src.items.length) {
            cv.text('Загрузка эфиров Twitch…', cx + cw / 2, gridY + 140, 22, C.grey, center(M));
            return;
        }
        if (src.error && !src.items.length) {
            cv.text(fit(cv, src.error, 20, cw - 60, M), cx + cw / 2, gridY + 140, 20, C.amber, center(M));
            return;
        }
        drawStreamGrid(cv, src.items, src.items, cx, gridY, cw, fullH - 8, isCat ? 'cs' : 'top', 'Нет активных эфиров');
    }

    function drawCategories(cv, A, fullH) {
        const cx = A.x + RAIL_W + 20;
        const cw = A.right - cx;
        const hy = A.y + 8;
        cv.text('Категории', cx, hy + 29, 26, C.text, B);
        pill(cv, 'cat_ref', cx + cw - 134, hy, 134, 42, 'Обновить', false, () => store.loadCategories(true), { size: 17 });

        const gy = hy + 58;
        const items = S.categories.items || [];
        if (S.busy && !items.length) {
            cv.text('Загрузка категорий…', cx + cw / 2, gy + 140, 22, C.grey, center(M));
            return;
        }
        if (S.categories.error && !items.length) {
            cv.text(fit(cv, S.categories.error, 20, cw - 60, M), cx + cw / 2, gy + 140, 20, C.amber, center(M));
            return;
        }

        const cols = 4;
        const gap = 14;
        const cardW = Math.floor((cw - gap * (cols - 1)) / cols);
        const cardH = 198;
        const rows = Math.ceil(items.length / cols);
        maxScroll = Math.max(0, rows * (cardH + gap) - (fullH - 8 - gy));
        if (S.scroll > maxScroll) S.scroll = maxScroll;
        cv.scroll = maxScroll > 0;

        for (let i = 0; i < items.length; i++) {
            const c = items[i];
            const col = i % cols;
            const row = Math.floor(i / cols);
            const x = cx + col * (cardW + gap);
            const y = gy + row * (cardH + gap) - S.scroll;
            if (y + cardH < gy - 10 || y > fullH) continue;
            cv.roundRect(x, y, cardW, cardH, 14, C.card);
            cv.strokeRoundRect(x, y, cardW, cardH, 14, 1.3, C.line);
            const bw = 112;
            const bh = 150;
            cv.roundRect(x + 12, y + 24, bw, bh, 8, '#22183a');
            const id = c.boxArt ? store.artId(c.boxArt, BOX_W, BOX_H) : null;
            if (id != null) cv.image(id, x + 12, y + 24, bw, bh);
            const tx = x + 136;
            const tw = cardW - 148;
            const lines = wrapLines(cv, c.name, 19, tw, B, 3);
            for (let li = 0; li < lines.length; li++) {
                cv.text(lines[li], tx, y + 58 + li * 25, 19, C.text, B);
            }
            if (c.viewers) {
                cv.text(formatViewers(c.viewers) + ' зрит.', tx, y + cardH - 30, 16, C.accentBright, M);
            }
            btn(cv, 'cat_' + i, x, y, cardW, cardH, () => store.goCategory(c.name), 14);
        }
    }

    function drawKeyboard(cv, kb, x, y, w, h, keyPrefix, onKey) {
        const rows = kb.rows();
        const rowH = Math.floor((h - (rows.length - 1) * 8) / rows.length);
        const labels = {
            '#shift': kb.layer === 'ABC' ? 'ABC' : 'abc',
            '#layer': kb.layer === '123' ? 'ABC' : '123',
            '#back': 'Удалить',
            '#space': 'Пробел',
            '#clear': 'Очист.',
            '#enter': 'Готово',
        };
        for (let r = 0; r < rows.length; r++) {
            const row = rows[r];
            const units = [];
            let sum = 0;
            for (let c = 0; c < row.length; c++) {
                const k = row[c];
                const u = k === '#space' ? 2.6 : (k === '#enter' || k === '#back' ? 1.8 : (k === '#shift' || k === '#layer' || k === '#clear' ? 1.35 : 1));
                units.push(u);
                sum += u;
            }
            let kx = x;
            const ky = y + r * (rowH + 8);
            const gap = 8;
            const avail = w - gap * (row.length - 1);
            for (let c = 0; c < row.length; c++) {
                const k = row[c];
                const kw = Math.floor(avail * units[c] / sum);
                const isEnter = k === '#enter';
                const isSpec = k[0] === '#';
                cv.roundRect(kx, ky, kw, rowH, 10, isEnter ? C.accent : (isSpec ? C.pill : C.card));
                cv.strokeRoundRect(kx, ky, kw, rowH, 10, 1.2, isEnter ? C.accentBright : C.line);
                cv.text(labels[k] || k, kx + kw / 2, ky + rowH / 2 + 7, isSpec ? 16 : 21, C.text, center(B));
                btn(cv, keyPrefix + '_' + r + '_' + c, kx, ky, kw, rowH, () => onKey(k), 10);
                kx += kw + gap;
            }
        }
    }

    function drawFavorites(cv, A, fullH) {
        const cx = A.x + RAIL_W + 20;
        const cw = A.right - cx;
        const hy = A.y + 8;
        cv.text('Избранные каналы', cx, hy + 29, 26, C.text, B);
        pill(cv, 'fav_add_btn', cx + cw - 336, hy, 200, 42, '+ Добавить канал', true, () => {
            S.picker = 'addfav';
            S.favAdd.error = null;
        }, { size: 17 });
        pill(cv, 'fav_ref', cx + cw - 124, hy, 124, 42, 'Обновить', false, () => store.loadFavorites(true), { size: 17 });

        const gy = hy + 58;
        const items = S.favorites.items || [];
        if (S.busy && !items.length && S.st.favorites.length) {
            cv.text('Проверка онлайн-статуса…', cx + cw / 2, gy + 140, 22, C.grey, center(M));
            return;
        }
        if (!S.st.favorites.length) {
            cv.roundRect(cx + 80, gy + 60, cw - 160, 180, 18, C.card);
            cv.strokeRoundRect(cx + 80, gy + 60, cw - 160, 180, 18, 1.4, C.line);
            drawStar(cv, cx + cw / 2, gy + 112, 20, true, C.amber);
            cv.text('Список избранного пока пуст', cx + cw / 2, gy + 162, 22, C.text, center(B));
            cv.text('Нажмите на звезду на любом стриме или "+ Добавить канал"', cx + cw / 2, gy + 198, 18, C.grey, center(M));
            return;
        }
        drawStreamGrid(cv, items, items, cx, gy, cw, fullH - 8, 'fv', 'Нет данных');
    }

    function drawSearch(cv, A, fullH) {
        const cx = A.x + RAIL_W + 20;
        const cw = A.right - cx;
        const hy = A.y + 8;

        // Input box
        cv.roundRect(cx, hy, cw - 166, 52, 12, C.card);
        cv.strokeRoundRect(cx, hy, cw - 166, 52, 12, 1.6, C.accent);
        drawSearchIcon(cv, cx + 26, hy + 26, 10, C.grey);
        const val = S.search.field.value;
        cv.text(val ? fit(cv, val, 22, cw - 230, B) : 'Введите логин или название канала…', cx + 48, hy + 34, 22, val ? C.text : C.dim, val ? B : M);
        pill(cv, 'srch_go', cx + cw - 152, hy, 152, 52, 'Найти', true, () => store.runSearch(), { size: 20 });

        // Left: keyboard, Right: results
        const kbW = 680;
        const kbY = hy + 68;
        drawKeyboard(cv, S.search.kb, cx, kbY, kbW, fullH - kbY - 12, 'skb', (k) => {
            const res = S.search.kb.apply(k, S.search.field);
            if (res && res.action === 'enter') store.runSearch();
        });

        const rx = cx + kbW + 22;
        const rw = cw - kbW - 22;
        cv.roundRect(rx, kbY, rw, fullH - kbY - 12, 14, C.panel);
        cv.strokeRoundRect(rx, kbY, rw, fullH - kbY - 12, 14, 1.2, C.line);
        cv.text('Результаты', rx + 18, kbY + 32, 20, C.text, B);

        const chs = S.search.channels || [];
        if (S.busy) {
            cv.text('Поиск…', rx + rw / 2, kbY + 120, 20, C.grey, center(M));
            return;
        }
        if (S.search.error) {
            cv.text(fit(cv, S.search.error, 17, rw - 32, M), rx + rw / 2, kbY + 120, 17, C.amber, center(M));
            return;
        }
        if (!S.search.ran) {
            cv.text('Введите запрос и нажмите "Найти"', rx + rw / 2, kbY + 120, 18, C.dim, center(M));
            return;
        }
        if (!chs.length && !S.search.categories.length) {
            cv.text('Ничего не найдено', rx + rw / 2, kbY + 120, 19, C.grey, center(M));
            return;
        }

        let ry = kbY + 46;
        const rowH = 66;
        const maxRows = Math.min(chs.length, 5);
        for (let i = 0; i < maxRows; i++) {
            const c = chs[i];
            if (ry + rowH > fullH - 22) break;
            const fav = store.isFav(c.login);
            cv.roundRect(rx + 12, ry, rw - 24, rowH, 10, C.card);
            cv.strokeRoundRect(rx + 12, ry, rw - 24, rowH, 10, 1.1, C.line);
            cv.roundRect(rx + 22, ry + 18, 10, 10, 5, c.live ? C.live : C.dim);
            cv.text(fit(cv, c.displayName || c.login, 19, rw - 130, B), rx + 40, ry + 29, 19, C.text, B);
            const sub = c.live ? (formatViewers(c.viewers) + ' зрит. - ' + (c.game || 'LIVE')) : 'Офлайн (@' + c.login + ')';
            cv.text(fit(cv, sub, 15, rw - 130, M), rx + 40, ry + 51, 15, c.live ? C.accentBright : C.dim, M);
            if (c.live) {
                btn(cv, 'srch_ch_' + i, rx + 12, ry, rw - 82, rowH, () => store.openStream(c, chs), 10);
            }
            const sx = rx + rw - 58;
            const sy = ry + 15;
            cv.roundRect(sx, sy, 36, 36, 18, fav ? C.accentSoft : C.pill);
            drawStar(cv, sx + 18, sy + 18, 8.5, fav, fav ? C.amber : C.grey);
            btn(cv, 'srch_fav_' + i, sx - 6, sy - 6, 48, 48, () => store.toggleFav(c.login), 20);
            ry += rowH + 8;
        }
    }

    function drawAddFavModal(cv, A, fullH) {
        cv.fillRect(0, 0, W, fullH, ALPHA('#050508', 0.84));
        const mw = 860;
        const mh = 430;
        const mx = A.x + (A.w - mw) / 2;
        const my = A.y + Math.max(8, (fullH - A.y - mh) / 2);
        cv.roundRect(mx, my, mw, mh, 18, C.rail);
        cv.strokeRoundRect(mx, my, mw, mh, 18, 1.8, C.accent);
        cv.text('Добавить канал в избранное', mx + 28, my + 40, 22, C.text, B);
        pill(cv, 'af_close', mx + mw - 124, my + 16, 100, 38, 'Отмена', false, () => { S.picker = null; }, { size: 16 });

        cv.roundRect(mx + 28, my + 66, mw - 210, 48, 10, C.card);
        cv.strokeRoundRect(mx + 28, my + 66, mw - 210, 48, 10, 1.5, C.accent);
        const val = S.favAdd.field.value;
        cv.text(val || 'Например: nix, justcooman', mx + 46, my + 98, 21, val ? C.text : C.dim, val ? B : M);
        pill(cv, 'af_go', mx + mw - 168, my + 66, 140, 48, 'Добавить', true, () => store.submitAddFav(), { size: 18 });
        if (S.favAdd.error) {
            cv.text(fit(cv, S.favAdd.error, 16, mw - 60, M), mx + 28, my + 136, 16, C.amber, M);
        }
        drawKeyboard(cv, S.favAdd.kb, mx + 28, my + 150, mw - 56, mh - 172, 'afkb', (k) => {
            const res = S.favAdd.kb.apply(k, S.favAdd.field);
            if (res && res.action === 'enter') store.submitAddFav();
        });
    }

    function drawQualityPicker(cv, Wp, Hp) {
        cv.fillRect(0, 0, Wp, Hp, ALPHA('#050508', 0.72));
        const mw = 460;
        const mh = 480;
        const mx = (Wp - mw) / 2;
        const my = (Hp - mh) / 2;
        cv.roundRect(mx, my, mw, mh, 18, C.rail);
        cv.strokeRoundRect(mx, my, mw, mh, 18, 1.8, C.accent);
        cv.text('Качество потока', mx + 28, my + 44, 24, C.text, B);
        cv.roundRect(mx + mw - 66, my + 18, 42, 38, 12, C.pill);
        cv.strokeRoundRect(mx + mw - 66, my + 18, 42, 38, 12, 1.3, C.line);
        drawCloseIcon(cv, mx + mw - 45, my + 37, 8, C.text);
        btn(cv, 'qp_close', mx + mw - 66, my + 18, 42, 38, () => { S.picker = null; }, 12);

        const cur = store.pb().quality || '720p60';
        let py = my + 74;
        for (let i = 0; i < QUALITIES.length; i++) {
            const q = QUALITIES[i][0];
            const label = QUALITIES[i][1];
            const on = q === cur;
            cv.roundRect(mx + 24, py, mw - 48, 48, 12, on ? C.accentSoft : C.card);
            cv.strokeRoundRect(mx + 24, py, mw - 48, 48, 12, 1.4, on ? C.accent : C.line);
            cv.text(label, mx + 46, py + 31, 20, C.text, on ? B : M);
            if (on) {
                cv.line(mx + mw - 56, py + 24, mx + mw - 48, py + 32, 2.4, C.accentBright);
                cv.line(mx + mw - 48, py + 32, mx + mw - 36, py + 17, 2.4, C.accentBright);
            }
            btn(cv, 'qp_' + q, mx + 24, py, mw - 48, 48, () => store.setQuality(q), 12);
            py += 56;
        }
    }

    function drawVideoArea(cv, x, y, w, h, pb, isSplit) {
        cv.fillRect(x, y, w, h, C.black);
        const videoOk = env.videoReady && env.videoReady();
        if (videoOk && !pb.audioOnly && pb.state !== 'error') {
            if (S.zoom && !isSplit) {
                // Zoom 16:9 symmetrically to fill the ultra-wide 1920x720 display
                const zh = Math.round(w * 9 / 16);
                const zy = Math.round(y + (h - zh) / 2);
                cv.video(env.VID, x, zy, w, zh);
            } else {
                cv.video(env.VID, x, y, w, h);
            }
        } else if (pb.audioOnly) {
            cv.roundRect(x + w / 2 - 210, y + h / 2 - 80, 420, 160, 18, C.card);
            cv.strokeRoundRect(x + w / 2 - 210, y + h / 2 - 80, 420, 160, 18, 1.5, C.accent);
            cv.text('РЕЖИМ: ТОЛЬКО ЗВУК', x + w / 2, y + h / 2 - 14, 22, C.accentBright, center(B));
            cv.text(fit(cv, pb.displayName || pb.login || '', 26, 380, B), x + w / 2, y + h / 2 + 26, 26, C.text, center(B));
            cv.text('Эфир воспроизводится через динамики авто', x + w / 2, y + h / 2 + 58, 16, C.grey, center(M));
        } else if (env.previewStandIn) {
            env.previewStandIn(cv, x, y, w, h, pb);
        }

        if (pb.state === 'loading' || pb.state === 'buffering') {
            const bw = 270;
            const bx = x + (w - bw) / 2;
            const by = y + h / 2 - 28;
            cv.roundRect(bx, by, bw, 56, 28, ALPHA('#0d0d14', 0.88));
            cv.strokeRoundRect(bx, by, bw, 56, 28, 1.4, C.accent);
            cv.text(pb.state === 'loading' ? 'Подключение…' : 'Буферизация…', x + w / 2, by + 35, 20, C.text, center(B));
        } else if (pb.state === 'error' && pb.error) {
            cv.roundRect(x + w / 2 - 250, y + h / 2 - 58, 500, 116, 16, ALPHA('#17121b', 0.94));
            cv.strokeRoundRect(x + w / 2 - 250, y + h / 2 - 58, 500, 116, 16, 1.6, C.live);
            cv.text('Ошибка эфира', x + w / 2, y + h / 2 - 14, 22, C.live, center(B));
            cv.text(fit(cv, pb.error, 18, 460, M), x + w / 2, y + h / 2 + 24, 18, C.text, center(M));
        }
    }

    function drawChatPanel(cv, x, y, w, h, pb) {
        cv.fillRect(x, y, w, h, C.panel);
        cv.line(x, y, x, y + h, 2, C.line);

        // Header
        cv.fillRect(x, y, w, 72, C.rail);
        cv.line(x, y + 72, x + w, y + 72, 1.5, C.line);
        cv.roundRect(x + 16, y + 18, 10, 10, 5, pb.state === 'paused' ? C.amber : C.live);
        cv.text(fit(cv, pb.displayName || pb.login || 'Twitch', 22, w - 210, B), x + 34, y + 32, 22, C.text, B);
        const sub = (pb.viewers ? formatViewers(pb.viewers) + ' зрит. - ' : '') + (pb.actualQuality || qualityLabel(pb.quality));
        cv.text(fit(cv, sub, 16, w - 210, M), x + 34, y + 56, 16, C.accentBright, M);

        // Collapse chat -> fullscreen video button
        cv.roundRect(x + w - 154, y + 15, 138, 42, 12, C.pill);
        cv.strokeRoundRect(x + w - 154, y + 15, 138, 42, 12, 1.3, C.line);
        drawExpandIcon(cv, x + w - 132, y + 36, 9, C.text);
        cv.text('Весь экран', x + w - 70, y + 43, 16, C.text, center(B));
        btn(cv, 'pl_expand', x + w - 154, y + 15, 138, 42, () => store.toggleChat(), 12);

        // Chat messages (newest anchored near bottom)
        const feedTop = y + 82;
        const feedBottom = y + h - 82;
        const lineH = 26;
        const maxLines = Math.floor((feedBottom - feedTop) / lineH);
        const msgs = store.chatMessages();
        const padX = 16;
        const textW = w - padX * 2;

        if (!msgs.length) {
            const msg = store.chatConnected() ? 'Ожидание сообщений в чате…' : 'Подключение к чату Twitch…';
            cv.text(msg, x + w / 2, (feedTop + feedBottom) / 2, 18, C.dim, center(M));
        } else {
            const rendered = [];
            for (let i = msgs.length - 1; i >= 0 && rendered.length < maxLines; i--) {
                const m = msgs[i];
                const user = cleanText(m.user || 'user') + ': ';
                const uw = cv.textWidth(user, 18, B);
                const body = cleanText(m.text || '');
                const words = body.split(/\s+/).filter(Boolean);
                const lines = [];
                let firstMax = Math.max(80, textW - uw);
                let cur = '';
                for (let wi = 0; wi < words.length; wi++) {
                    const wd = words[wi];
                    const lim = lines.length === 0 ? firstMax : textW;
                    const cand = cur ? (cur + ' ' + wd) : wd;
                    if (!cur || cv.textWidth(cand, 18, M) <= lim) cur = cand;
                    else { lines.push(cur); cur = wd; }
                }
                if (cur) lines.push(cur);
                if (!lines.length) continue;
                for (let li = lines.length - 1; li >= 0 && rendered.length < maxLines; li--) {
                    rendered.push({
                        first: li === 0,
                        user,
                        uw,
                        color: m.color || C.accentBright,
                        text: lines[li],
                        gap: li === 0 ? 4 : 0,
                    });
                }
            }
            rendered.reverse();
            let cy = feedBottom - rendered.length * lineH;
            for (let i = 0; i < rendered.length; i++) {
                const row = rendered[i];
                if (row.first) {
                    cv.text(row.user, x + padX, cy + 19, 18, row.color, B);
                    cv.text(row.text, x + padX + row.uw, cy + 19, 18, '#f0f0f8', M);
                } else {
                    cv.text(row.text, x + padX, cy + 19, 18, '#f0f0f8', M);
                }
                cy += lineH;
            }
        }

        // Bottom control dock
        const dy = y + h - 72;
        cv.fillRect(x, dy, w, 72, C.rail);
        cv.line(x, dy, x + w, dy, 1.5, C.line);
        const by = dy + 14;
        const bh = 44;
        const fav = store.isFav(pb.login);

        cv.roundRect(x + 14, by, 108, bh, 12, C.pill);
        cv.strokeRoundRect(x + 14, by, 108, bh, 12, 1.3, C.line);
        drawBackArrow(cv, x + 31, by + 22, 7.5, C.text);
        cv.text('Списки', x + 76, by + 28, 16, C.text, center(B));
        btn(cv, 'pl_back', x + 14, by, 108, bh, () => store.back(), 12);

        cv.roundRect(x + 132, by, 118, bh, 12, C.accent);
        if (pb.state === 'paused') drawPlayIcon(cv, x + 158, by + 22, 8, C.text);
        else drawPauseIcon(cv, x + 158, by + 22, 8, C.text);
        cv.text(pb.state === 'paused' ? 'Плей' : 'Пауза', x + 202, by + 29, 16, C.text, center(B));
        btn(cv, 'pl_pp', x + 132, by, 118, bh, () => store.pauseResume(), 12);

        cv.roundRect(x + 260, by, 54, bh, 12, fav ? C.accentSoft : C.pill);
        cv.strokeRoundRect(x + 260, by, 54, bh, 12, 1.3, fav ? C.accent : C.line);
        drawStar(cv, x + 287, by + 22, 9.5, fav, fav ? C.amber : C.grey);
        btn(cv, 'pl_fav', x + 260, by, 54, bh, () => store.toggleFav(pb.login), 12);

        pill(cv, 'pl_qual', x + 324, by, w - 338, bh, 'Качество: ' + qualityLabel(pb.quality), false, () => { S.picker = 'quality'; }, { size: 15 });
    }

    function drawFullscreenHud(cv, Wp, Hp, pb) {
        // Top scrim
        cv.fillRect(0, 0, Wp, 92, ALPHA('#000000', 0.72));
        cv.roundRect(24, 30, 12, 12, 6, pb.state === 'paused' ? C.amber : C.live);
        cv.text(fit(cv, pb.displayName || pb.login || 'Twitch', 26, 620, B), 48, 44, 26, C.text, B);
        const sub = [pb.game, pb.title].filter(Boolean).join(' - ');
        if (sub) cv.text(fit(cv, sub, 18, 920, M), 48, 74, 18, C.grey, M);
        const rightInfo = (pb.viewers ? formatViewers(pb.viewers) + ' зрит. - ' : '') + (pb.actualQuality || qualityLabel(pb.quality));
        cv.text(rightInfo, Wp - 28, 46, 20, C.accentBright, right(B));

        // Bottom dock scrim
        const dy = Hp - 84;
        cv.fillRect(0, dy, Wp, 84, ALPHA('#000000', 0.78));
        const by = dy + 18;
        const bh = 48;
        const fav = store.isFav(pb.login);

        cv.roundRect(24, by, 140, bh, 14, C.pill);
        cv.strokeRoundRect(24, by, 140, bh, 14, 1.3, C.line);
        drawBackArrow(cv, 46, by + 24, 8.5, C.text);
        cv.text('Списки', 102, by + 31, 18, C.text, center(B));
        btn(cv, 'fs_back', 24, by, 140, bh, () => store.back(), 14);

        cv.roundRect(178, by, 148, bh, 14, C.accent);
        if (pb.state === 'paused') drawPlayIcon(cv, 208, by + 24, 9, C.text);
        else drawPauseIcon(cv, 208, by + 24, 9, C.text);
        cv.text(pb.state === 'paused' ? 'Плей' : 'Пауза', 268, by + 31, 18, C.text, center(B));
        btn(cv, 'fs_pp', 178, by, 148, bh, () => store.pauseResume(), 14);

        cv.roundRect(340, by, 60, bh, 14, fav ? C.accentSoft : C.pill);
        cv.strokeRoundRect(340, by, 60, bh, 14, 1.4, fav ? C.accent : C.line);
        drawStar(cv, 370, by + 24, 10.5, fav, fav ? C.amber : C.grey);
        btn(cv, 'fs_fav', 340, by, 60, bh, () => store.toggleFav(pb.login), 14);

        pill(cv, 'fs_qual', 414, by, 240, bh, 'Качество: ' + qualityLabel(pb.quality), false, () => { S.picker = 'quality'; }, { size: 17 });
        pill(cv, 'fs_zoom', 668, by, 174, bh, S.zoom ? '16:9 (Вписать)' : 'Широкий', S.zoom, () => {
            S.zoom = !S.zoom;
            S.overlayUntil = now() + 6000;
        }, { size: 17 });

        // Show chat toggle (right aligned)
        cv.roundRect(Wp - 208, by, 184, bh, 14, C.accent);
        drawChatIcon(cv, Wp - 178, by + 24, 10, C.text);
        cv.text('Показать чат', Wp - 98, by + 31, 18, C.text, center(B));
        btn(cv, 'fs_chat', Wp - 208, by, 184, bh, () => store.toggleChat(), 14);
    }

    function drawPlayer(cv, Wp, Hp) {
        const pb = store.pb();
        mute = !!S.picker;
        if (S.chatOpen) {
            drawVideoArea(cv, 0, 0, VIDEO_SPLIT_W, Hp, pb, true);
            drawChatPanel(cv, VIDEO_SPLIT_W, 0, Wp - VIDEO_SPLIT_W, Hp, pb);
        } else {
            drawVideoArea(cv, 0, 0, Wp, Hp, pb, false);
            if (now() < S.overlayUntil || S.picker || pb.state !== 'playing') {
                drawFullscreenHud(cv, Wp, Hp, pb);
            } else {
                // Full-area tap wakes the OSD
                btn(cv, 'fs_wake', 0, 0, Wp, Hp, () => { S.overlayUntil = now() + 6000; }, 0);
            }
        }
        mute = false;
        if (S.picker === 'quality') drawQualityPicker(cv, Wp, Hp);
        drawToast(cv, 0, S.chatOpen ? VIDEO_SPLIT_W : Wp, 20);
    }

    function draw(cv, A, fullH) {
        cv.clear(C.bg);
        cv.scroll = false;
        mute = !!S.picker;
        drawRail(cv, A, fullH);
        if (S.page === 'categories') drawCategories(cv, A, fullH);
        else if (S.page === 'category') drawTopOrCategory(cv, A, fullH, true);
        else if (S.page === 'favorites') drawFavorites(cv, A, fullH);
        else if (S.page === 'search') drawSearch(cv, A, fullH);
        else drawTopOrCategory(cv, A, fullH, false);
        mute = false;

        if (S.picker === 'addfav') drawAddFavModal(cv, A, fullH);
        drawToast(cv, A.x + RAIL_W + 20, A.right - (A.x + RAIL_W + 20), A.y + 6);
    }

    function scroll(dy) {
        if (maxScroll <= 0 || S.page === 'player' || S.picker) return false;
        const next = Math.max(0, Math.min(maxScroll, S.scroll + dy));
        if (next === S.scroll) return false;
        S.scroll = next;
        return true;
    }

    return { draw, drawPlayer, scroll, C, VIDEO_SPLIT_W, cleanText };
}

module.exports = { createUi, C, VIDEO_SPLIT_W, cleanText };
