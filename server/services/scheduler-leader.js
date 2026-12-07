'use strict';

// Elects one app process to run background jobs (opportunity imports, the
// EVOALLIANCE feed). Hostinger can run more than one copy of the app; without
// this every copy ran every job.
//
// The leader holds a MySQL named lock (GET_LOCK) on its own dedicated
// connection. MySQL releases the lock when that connection ends, so if the
// leader stops, another copy takes over at its next check (within a minute).

const mysql = require('mysql2/promise');
const databaseConfig = require('./database-config');

const LOCK_NAME = 'evogovcon:scheduler-leader';
const CHECK_MS = 60 * 1000;

let conn = null;
let leader = false;
let timer = null;

function isLeader() {
    return leader;
}

async function drop(reason) {
    if (leader) console.log(`EVOGOVCON scheduler: this process stopped running background jobs (${reason}).`);
    leader = false;
    const c = conn;
    conn = null;
    if (c) await c.end().catch(() => c.destroy());
}

async function check(connect) {
    try {
        if (leader) {
            // Still holding the lock on our connection?
            const [[row]] = await conn.query('SELECT IS_USED_LOCK(?) = CONNECTION_ID() AS mine', [LOCK_NAME]);
            if (!row || Number(row.mine) !== 1) await drop('lock lost');
            return;
        }
        if (!conn) {
            conn = await connect();
            conn.on('error', () => { drop('connection lost'); });
        }
        const [[row]] = await conn.query('SELECT GET_LOCK(?, 0) AS got', [LOCK_NAME]);
        if (Number(row?.got) === 1) {
            leader = true;
            console.log(`EVOGOVCON scheduler: this process (pid ${process.pid}) runs background jobs.`);
        }
    } catch (err) {
        await drop(err.message || String(err));
    }
}

/**
 * Starts leader election. Resolves after the first attempt, so callers know
 * straight away whether this process is the leader.
 */
async function start({ connect = () => mysql.createConnection(databaseConfig()) } = {}) {
    if (timer) return leader;
    await check(connect);
    if (!leader) console.log(`EVOGOVCON scheduler: another process runs background jobs; pid ${process.pid} will take over if it stops.`);
    timer = setInterval(() => check(connect), CHECK_MS);
    timer.unref();
    return leader;
}

async function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    await drop('stopped');
}

module.exports = { start, stop, isLeader, LOCK_NAME, _check: check };
