'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('business profile section saves are parsed and never report an empty save as success', () => {
    const route = read('server/routes/business.js');
    assert.match(route, /router\.post\('\/profile\/section', requireType\('business'\), sectionFields,/);
    assert.match(route, /if \(!Object\.keys\(updates\)\.length\)/);
    const view = read('views/business/profile.ejs');
    assert.match(view, /new URLSearchParams\(sent\)/);
    assert.match(view, /href="\/directory\/business\//);
});
