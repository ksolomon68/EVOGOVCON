'use strict';
// Plain-language rewrite of CMS page copy already saved in cms_content.
// The CMS copies content/pages/*.json into the database the first time a
// page is read and the stored copy wins after that, so js/cms-renderer.js
// would swap the new server-rendered text back to the old wording on load
// (e.g. the homepage hero title). Only values that still equal an old
// default exactly are replaced, so an administrator's own edits are kept.

const MARKER = 'plain-language-copy-v1';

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
function rewrite(node, map, trail = '', changes = []) {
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
    return changes;
}

// Rewrites every stored page; with dryRun nothing is written. Returns change notes per key.
async function applyAll(db, { dryRun = false } = {}) {
    const report = {};
    for (const [key, map] of Object.entries(REPLACEMENTS)) {
        const [rows] = await db.execute('SELECT data FROM cms_content WHERE content_key = ? AND deleted = FALSE', [key]);
        if (!rows.length || !rows[0].data) continue;
        let data;
        try { data = JSON.parse(rows[0].data); } catch { continue; }
        const changes = rewrite(data, map, key);
        if (!changes.length) continue;
        report[key] = changes;
        if (!dryRun) await db.execute('UPDATE cms_content SET data = ? WHERE content_key = ?', [JSON.stringify(data), key]);
    }
    return report;
}

module.exports = async db => {
    await db.execute('CREATE TABLE IF NOT EXISTS app_migrations (name VARCHAR(100) PRIMARY KEY) ENGINE=InnoDB');
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [claimed] = await connection.execute('INSERT IGNORE INTO app_migrations (name) VALUES (?)', [MARKER]);
        if (claimed.affectedRows) await applyAll(connection);
        await connection.commit();
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
};
module.exports.REPLACEMENTS = REPLACEMENTS;
module.exports.rewrite = rewrite;
module.exports.applyAll = applyAll;
