'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ensureColumn = require('../server/services/ensure-column');

test('startup adds a missing column once using MySQL-compatible syntax', async () => {
    const changes = [];
    const db = { async execute(sql, params) {
        if (sql.startsWith('SELECT')) {
            assert.match(sql, /TABLE_SCHEMA = DATABASE\(\)/);
            assert.deepEqual(params, ['messages','sender_seat_id']);
            return [changes.length ? [{found:1}] : []];
        }
        changes.push(sql);
    }};
    await ensureColumn(db,'messages','sender_seat_id','INT NULL');
    await ensureColumn(db,'messages','sender_seat_id','INT NULL');
    assert.deepEqual(changes, ['ALTER TABLE `messages` ADD COLUMN `sender_seat_id` INT NULL']);
});

test('a concurrent column addition is harmless but other errors stop startup', async () => {
    const migrate = code => ensureColumn({async execute(sql) {
        if (sql.startsWith('SELECT')) return [[]];
        throw Object.assign(new Error(code), {code});
    }}, 'primes','match_alerts','TINYINT NOT NULL DEFAULT 1');
    await migrate('ER_DUP_FIELDNAME');
    await assert.rejects(migrate('ER_TABLEACCESS_DENIED_ERROR'), {code:'ER_TABLEACCESS_DENIED_ERROR'});
    await assert.rejects(migrate('ER_PARSE_ERROR'), {code:'ER_PARSE_ERROR'});
});
