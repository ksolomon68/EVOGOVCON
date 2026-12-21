'use strict';
/*
 * One-time update of the plain-language copy in CMS pages already stored in
 * the database. The CMS copies content/pages/*.json into the cms_content
 * table the first time a page is read, and the stored copy wins after that,
 * so editing the JSON files alone does not change a live site.
 *
 * Only text that still matches the old default exactly is replaced, so
 * anything an administrator has already rewritten in the CMS is left alone.
 *
 *   node scripts/update-cms-copy.js           # show what would change
 *   node scripts/update-cms-copy.js --apply   # write the changes
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
require('dotenv').config({ path: path.join(__dirname, '../.env.production'), override: true });
const mysql = require('mysql2/promise');

const REPLACEMENTS = {
    'pages/index.json': {
        'Institutional Workforce & Subcontractor Intelligence.': 'Government Contract Work, Matched by NAICS Code.',
        'Initialize Free Profile': 'Create Your Free Profile',
        'Explore Ecosystem Architecture': 'See How Matching Works',
        'Enter Prime Console →': 'Enter Prime Portal →',
        'Enter Prime Console': 'Enter Prime Portal',
        'Automated NAICS Classification': 'Automatic NAICS Matching',
        'Execute Readiness Protocol': 'Get Contract-Ready',
        'Receive Direct Solicitations': 'Respond to Your Matches',
        'Engineered for Public Sector Compliance.': 'Built for Public-Sector Contracting.',
        'Initialize Free Account': 'Create Free Account'
    },
    'pages/for-prime-contractors.json': {
        'Initialize Prime Console': 'Create Prime Account',
        'Executive Sign In': 'Sign In'
    },
    'pages/labor.json': {
        'Initialize Your Free Worker Profile.': 'Create Your Free Worker Profile.'
    }
};

// Replace string values that exactly equal an old default; returns change notes.
function rewrite(node, map, trail, changes) {
    if (Array.isArray(node)) {
        node.forEach((item, i) => {
            if (typeof item === 'string' && map[item]) { changes.push(`${trail}[${i}]: "${item}" → "${map[item]}"`); node[i] = map[item]; }
            else rewrite(item, map, `${trail}[${i}]`, changes);
        });
    } else if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
            if (typeof value === 'string' && map[value]) { changes.push(`${trail}.${key}: "${value}" → "${map[value]}"`); node[key] = map[value]; }
            else rewrite(value, map, `${trail}.${key}`, changes);
        }
        // The hero's second button now points at "How it works".
        if (node.label === 'See How Matching Works' && node.href === '#pathways') {
            changes.push(`${trail}.href: "#pathways" → "#how-it-works"`);
            node.href = '#how-it-works';
        }
    }
}

(async () => {
    const apply = process.argv.includes('--apply');
    const db = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME
    });
    try {
        let total = 0;
        for (const [key, map] of Object.entries(REPLACEMENTS)) {
            const [rows] = await db.execute('SELECT data FROM cms_content WHERE content_key = ? AND deleted = FALSE', [key]);
            if (!rows.length || !rows[0].data) { console.log(`${key}: not stored yet, the updated JSON file will be used.`); continue; }
            const data = JSON.parse(rows[0].data);
            const changes = [];
            rewrite(data, map, key, changes);
            if (!changes.length) { console.log(`${key}: nothing to change.`); continue; }
            changes.forEach(c => console.log('  ' + c));
            total += changes.length;
            if (apply) await db.execute('UPDATE cms_content SET data = ? WHERE content_key = ?', [JSON.stringify(data), key]);
        }
        console.log(apply ? `Updated ${total} text value(s).` : `${total} text value(s) would change. Run with --apply to write them.`);
    } finally {
        await db.end();
    }
})().catch(err => { console.error('CMS copy update failed:', err.code || err.message); process.exitCode = 1; });
