'use strict';
/**
 * svc.js - JSON-line client for /run/nnddd3-twitch.sock (or TCP port in TW_SOCK for PC tests).
 *
 * Node 8.
 */
const net = require('net');
const SOCK = process.env.TW_SOCK || '/run/nnddd3-twitch.sock';

function ask(m, timeoutMs) {
    return new Promise((resolve, reject) => {
        const c = net.connect(/^\d+$/.test(SOCK) ? { port: Number(SOCK), host: '127.0.0.1' } : SOCK);
        let buf = '';
        let done = false;
        const finish = (err, v) => {
            if (done) return;
            done = true;
            clearTimeout(t);
            try { c.destroy(); } catch (e) { /* gone */ }
            if (err) reject(err);
            else resolve(v);
        };
        const t = setTimeout(
            () => finish(Object.assign(new Error('Сервис Twitch не ответил'), { code: 'ETIMEDOUT' })),
            timeoutMs || 15000
        );
        c.setEncoding('utf8');
        c.on('connect', () => c.write(JSON.stringify(m) + '\n'));
        c.on('data', (d) => {
            buf += d;
            const i = buf.indexOf('\n');
            if (i < 0) return;
            let v;
            try { v = JSON.parse(buf.slice(0, i)); }
            catch (e) { return finish(new Error('Некорректный ответ сервиса Twitch')); }
            finish(null, v);
        });
        c.on('error', (e) => {
            if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') {
                return finish(Object.assign(new Error('Сервис Twitch не установлен'), { code: 'ENOSVC' }));
            }
            if (e.code === 'EACCES') {
                return finish(Object.assign(new Error('Нет доступа к сервису Twitch: перезагрузите ГУ'), { code: 'EACCES' }));
            }
            finish(e);
        });
    });
}

module.exports = { ask, SOCK };
