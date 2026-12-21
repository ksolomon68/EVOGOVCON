'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const migration = require('../server/services/claims-copy-migration');

// Claims the platform cannot back up: no profile or prime verification,
// no compliance reporting, no ZIP-distance matching, no export or priority listing.
const UNSUPPORTED = [/pre-vetted/i, /audit-ready (?:subcontractor|compliance|diversity)/i, /verified (?:profiles|prime|business directory|firms|field labor|workers|labor|trade jobs)/i,
    /ZIP code and mobilization/i, /Bulk export/i, /Priority listing/i, /contact card/i, /\$149\/month|\$399\/month/, /SAM VERIFIED/, /1–2 business days/];

function files(dir, ext) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? files(p, ext) : p.endsWith(ext) ? [p] : [];
    });
}

test('public copy, CMS defaults and FAQ answers avoid unsupported claims', () => {
    const sources = [...files(path.join(root, 'views'), '.ejs').filter(f => !f.includes(`${path.sep}admin${path.sep}`)),
        ...files(path.join(root, 'content'), '.json'), path.join(root, 'server/services/faq-content.js'),
        path.join(root, 'server/routes/prime.js'), path.join(root, 'public/js/evo.js')];
    for (const file of sources) {
        const text = fs.readFileSync(file, 'utf8');
        for (const pattern of UNSUPPORTED) assert.doesNotMatch(text, pattern, path.relative(root, file));
    }
});

test('saved CMS copy is rewritten without touching unrelated text', () => {
    const saved = { hero: { subtitle: 'Opportunities are filtered by your home ZIP code and mobilization range—whether local municipal work, statewide DOT corridors, or national deployment.', other: 'Keep me' }, list: ['Enterprise — $399/month'] };
    const out = migration.rewrite(saved);
    assert.match(out.hero.subtitle, /filter the directory by service area/);
    assert.equal(out.hero.other, 'Keep me');
    assert.deepEqual(out.list, ['Enterprise — $99/month']);
});

test('saved homepage hero keeps the new title instead of the old CMS default', () => {
    const plain = require('../server/services/plain-copy-migration');
    const saved = { sections: [{ id: 'hero', fields: { title: 'Institutional Workforce & Subcontractor Intelligence.', subtitle: 'An admin edit',
        secondaryButton: { label: 'Explore Ecosystem Architecture', href: '#pathways' } } }] };
    const changes = plain.rewrite(saved, plain.REPLACEMENTS['pages/index.json']);
    const hero = saved.sections[0].fields;
    assert.equal(hero.title, 'Government Contract Work, Matched by NAICS Code.');
    assert.equal(hero.subtitle, 'An admin edit');
    assert.deepEqual(hero.secondaryButton, { label: 'See How Matching Works', href: '#how-it-works' });
    assert.equal(changes.length, 3);
});
