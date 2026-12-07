'use strict';

// express-session store backed by MySQL, so every app process sees the same
// sessions. Hostinger can run more than one copy of the app; with the default
// in-memory store, a request served by the other copy lost its CSRF token,
// flash message or multi-step registration progress.

const session = require('express-session');
const demoContext = require('./demo-context');

const TABLE = 'http_sessions';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

async function migrate(db) {
    await db.execute(`CREATE TABLE IF NOT EXISTS ${TABLE} (
        sid VARCHAR(128) NOT NULL PRIMARY KEY,
        expires BIGINT UNSIGNED NOT NULL,
        data MEDIUMTEXT NOT NULL,
        KEY idx_http_sessions_expires (expires)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
}

function expiryOf(sess) {
    const at = sess?.cookie?.expires ? new Date(sess.cookie.expires).getTime() : NaN;
    return Number.isFinite(at) ? at : Date.now() + DEFAULT_TTL_MS;
}

class MySQLSessionStore extends session.Store {
    /** @param {() => {execute: Function}} getDb returns the app's database handle */
    constructor(getDb) {
        super();
        this.getDb = getDb;
    }

    // Sessions belong to the real site, never the demo sandbox: run outside demo
    // context so demo-context does not rewrite or reject the table name.
    query(sql, params) {
        return demoContext.live(() => this.getDb().execute(sql, params));
    }

    get(sid, cb) {
        this.query(`SELECT data, expires FROM ${TABLE} WHERE sid = ?`, [sid])
            .then(([rows]) => {
                const row = rows[0];
                if (!row || Number(row.expires) <= Date.now()) return cb(null, null);
                cb(null, JSON.parse(row.data));
            })
            .catch(err => cb(err));
    }

    set(sid, sess, cb = () => {}) {
        let data;
        try { data = JSON.stringify(sess); } catch (err) { return cb(err); }
        this.query(
            `INSERT INTO ${TABLE} (sid, expires, data) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE expires = VALUES(expires), data = VALUES(data)`,
            [sid, expiryOf(sess), data]
        ).then(() => cb(null), err => cb(err));
    }

    touch(sid, sess, cb = () => {}) {
        this.query(`UPDATE ${TABLE} SET expires = ? WHERE sid = ?`, [expiryOf(sess), sid])
            .then(() => cb(null), err => cb(err));
    }

    destroy(sid, cb = () => {}) {
        this.query(`DELETE FROM ${TABLE} WHERE sid = ?`, [sid])
            .then(() => cb(null), err => cb(err));
    }

    /** Deletes expired sessions; returns how many were removed. */
    async prune() {
        const [result] = await this.query(`DELETE FROM ${TABLE} WHERE expires <= ?`, [Date.now()]);
        return result.affectedRows || 0;
    }
}

module.exports = { MySQLSessionStore, migrate, TABLE };
