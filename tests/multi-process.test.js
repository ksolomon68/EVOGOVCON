'use strict';
// Hostinger can run more than one copy of the app. These tests check that
// copies share sessions and that only one copy runs background jobs.
const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');

const cfg = { host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'dev', password: process.env.DB_PASSWORD };

async function withDatabase(t, fn) {
    let admin;
    try { admin = await mysql.createConnection(cfg); } catch { return t.skip('MySQL not available'); }
    const name = `evo_multi_test_${process.pid}_${Math.floor(Math.random() * 1e6)}`;
    await admin.query(`CREATE DATABASE ${name}`);
    try {
        await fn({ ...cfg, database: name });
    } finally {
        await admin.query(`DROP DATABASE ${name}`);
        await admin.end();
    }
}

/** A fresh copy of the leader module, standing in for a separate app process. */
function freshLeader() {
    const path = require.resolve('../server/services/scheduler-leader');
    delete require.cache[path];
    const mod = require(path);
    delete require.cache[path];
    return mod;
}

test('only one process runs background jobs, and another takes over when it stops', async t => {
    await withDatabase(t, async dbCfg => {
        const connect = () => mysql.createConnection(dbCfg);
        const a = freshLeader();
        const b = freshLeader();
        try {
            assert.equal(await a.start({ connect }), true, 'first process becomes leader');
            assert.equal(await b.start({ connect }), false, 'second process stands by');
            assert.equal(a.isLeader() && b.isLeader(), false);

            await a._check(connect);
            assert.equal(a.isLeader(), true, 'leader keeps the lock across checks');

            await a.stop();                       // leader process goes away
            await b._check(connect);              // next periodic check on the standby
            assert.equal(b.isLeader(), true, 'standby takes over');
        } finally {
            await a.stop();
            await b.stop();
        }
    });
});

test('sessions written by one process are read by another', async t => {
    await withDatabase(t, async dbCfg => {
        const { MySQLSessionStore, migrate } = require('../server/services/mysql-session-store');
        const poolA = mysql.createPool(dbCfg);
        const poolB = mysql.createPool(dbCfg);
        try {
            await migrate(poolA);
            const storeA = new MySQLSessionStore(() => poolA);
            const storeB = new MySQLSessionStore(() => poolB);
            const call = (store, method, ...args) => new Promise((resolve, reject) =>
                store[method](...args, (err, value) => (err ? reject(err) : resolve(value))));

            const future = new Date(Date.now() + 3600 * 1000).toISOString();
            const sess = { cookie: { expires: future }, csrfToken: 'abc123', flash: { type: 'success', message: 'Saved' } };
            await call(storeA, 'set', 'sid-1', sess);
            assert.deepEqual(await call(storeB, 'get', 'sid-1'), sess, 'other process sees the session');

            await call(storeB, 'set', 'sid-1', { ...sess, laborReg: { step: 2 } });
            assert.deepEqual((await call(storeA, 'get', 'sid-1')).laborReg, { step: 2 });

            await call(storeA, 'set', 'sid-old', { cookie: { expires: new Date(Date.now() - 1000).toISOString() } });
            assert.equal(await call(storeB, 'get', 'sid-old'), null, 'expired sessions are not returned');
            assert.equal(await storeA.prune(), 1, 'prune removes expired sessions');

            await call(storeA, 'destroy', 'sid-1');
            assert.equal(await call(storeB, 'get', 'sid-1'), null, 'logout is seen by every process');
            assert.equal(await call(storeB, 'get', 'missing'), null);
        } finally {
            await poolA.end();
            await poolB.end();
        }
    });
});
