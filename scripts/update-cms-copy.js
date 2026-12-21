'use strict';
/*
 * Manual run of the plain-language copy update (it also runs once at startup
 * from server/services/plain-copy-migration.js).
 *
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

const { applyAll } = require('../server/services/plain-copy-migration');

(async () => {
    const apply = process.argv.includes('--apply');
    const db = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME
    });
    try {
        const report = await applyAll(db, { dryRun: !apply });
        let total = 0;
        for (const [key, changes] of Object.entries(report)) {
            console.log(key + ':');
            changes.forEach(c => console.log('  ' + c));
            total += changes.length;
        }
        console.log(apply ? `Updated ${total} text value(s).` : `${total} text value(s) would change. Run with --apply to write them.`);
    } finally {
        await db.end();
    }
})().catch(err => { console.error('CMS copy update failed:', err.code || err.message); process.exitCode = 1; });
