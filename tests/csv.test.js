'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { toCsv } = require('../server/services/csv');

test('CSV cells are quoted and spreadsheet formulas are neutralized', () => {
    const out = toCsv(['Name', 'Note'], [['=HYPERLINK("x")', 'a, "b"'], ['+1', ['DBE', 'SBE']], ['@cmd', null], ['-2', 'plain']]);
    const lines = out.trim().split(/\r?\n/);
    assert.equal(lines[0], 'Name,Note');
    assert.equal(lines[1], `"'=HYPERLINK(""x"")","a, ""b"""`);
    assert.match(lines[2], /^'\+1,/);
    assert.match(lines[2], /DBE; SBE/);
    assert.match(lines[3], /^'@cmd,$/);
    assert.match(lines[4], /^'-2,plain$/);
});
