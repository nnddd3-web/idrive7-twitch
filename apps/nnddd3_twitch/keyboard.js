'use strict';
/**
 * keyboard.js - on-screen keyboard state machine for Twitch search and adding favorite channels.
 * Model adapted from leschi/mgu-media-client (MIT).
 *
 * Node 8.
 */
const LAYERS = {
    abc: [
        ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
        ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
        ['#shift', 'z', 'x', 'c', 'v', 'b', 'n', 'm', '#back'],
        ['#layer', '_', '-', '#space', '#clear', '#enter'],
    ],
    ABC: [
        ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
        ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
        ['#shift', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', '#back'],
        ['#layer', '_', '-', '#space', '#clear', '#enter'],
    ],
    123: [
        ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
        ['_', '-', '.', ':', '/', '!', '?', '&', '#'],
        ['#shift', 'a', 'b', 'c', 'd', 'e', 'f', 'g', '#back'],
        ['#layer', '_', '-', '#space', '#clear', '#enter'],
    ],
};

function makeField(value, opts) {
    const v = String(value || '');
    return { value: v, caret: v.length, max: (opts && opts.max) || 60 };
}

function insert(field, ch) {
    if (field.value.length >= field.max) return;
    field.value = field.value.slice(0, field.caret) + ch + field.value.slice(field.caret);
    field.caret += ch.length;
}

function backspace(field) {
    if (field.caret === 0) return;
    field.value = field.value.slice(0, field.caret - 1) + field.value.slice(field.caret);
    field.caret -= 1;
}

function Keyboard(layer) {
    this.layer = LAYERS[layer] ? layer : 'abc';
    this.row = 0;
    this.col = 0;
}
Keyboard.prototype.rows = function () { return LAYERS[this.layer]; };
Keyboard.prototype.toggleShift = function () { this.layer = this.layer === 'abc' ? 'ABC' : 'abc'; };
Keyboard.prototype.toggleLayer = function () { this.layer = this.layer === '123' ? 'abc' : '123'; };
Keyboard.prototype.apply = function (id, field) {
    if (id === '#shift') { this.toggleShift(); return { action: 'shift' }; }
    if (id === '#layer') { this.toggleLayer(); return { action: 'layer' }; }
    if (id === '#enter') return { action: 'enter' };
    if (id === '#clear') { field.value = ''; field.caret = 0; return { edited: true }; }
    if (id === '#back') { backspace(field); return { edited: true }; }
    if (id === '#space') { insert(field, ' '); return { edited: true }; }
    insert(field, id);
    return { edited: true };
};

module.exports = { Keyboard, LAYERS, makeField, insert, backspace };
