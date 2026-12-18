'use strict';
// One-time, idempotent correction of site copy that made false or
// unsupported claims (verified/vetted members, audit-ready compliance,
// ZIP-radius matching, inflated stats, paid features that do not exist,
// wrong prices). The same text pairs were applied to views/ and content/;
// this rewrites copies already saved in cms_content and cms_faqs. FAQ
// answers are only replaced when they still hold the original text, so
// an administrator's own edits are kept.

const sanitize = require('sanitize-html');
const PAIRS = require('./data/claims-copy.json');
const FAQS = require('./data/claims-faq.json');
const MARKER = 'remove-unsupported-claims-v1';

function rewrite(value, pairs = PAIRS) {
    if (typeof value === 'string') {
        let out = value;
        for (const [from, to] of pairs) if (out.includes(from)) out = out.split(from).join(to);
        return out;
    }
    if (Array.isArray(value)) return value.map(v => rewrite(v, pairs));
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value)) out[key] = rewrite(value[key], pairs);
        return out;
    }
    return value;
}
const faqHtml = text => '<p>' + sanitize(text, { allowedTags: [], allowedAttributes: {} }) + '</p>';

async function migrate(db, { marker = MARKER, pairs = PAIRS, faqs = FAQS } = {}) {
    await db.execute('CREATE TABLE IF NOT EXISTS app_migrations (name VARCHAR(100) PRIMARY KEY) ENGINE=InnoDB');
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [claimed] = await connection.execute('INSERT IGNORE INTO app_migrations (name) VALUES (?)', [marker]);
        if (claimed.affectedRows) {
            const [rows] = await connection.execute('SELECT content_key, data FROM cms_content WHERE deleted = FALSE FOR UPDATE');
            for (const row of rows) {
                let value;
                try { value = JSON.parse(row.data); } catch { continue; }
                const updated = rewrite(value, pairs);
                if (JSON.stringify(updated) !== JSON.stringify(value)) {
                    await connection.execute('UPDATE cms_content SET data = ? WHERE content_key = ?', [JSON.stringify(updated), row.content_key]);
                }
            }
            for (const faq of faqs) {
                await connection.execute('UPDATE cms_faqs SET answer = ? WHERE question = ? AND answer = ?',
                    [faqHtml(faq.newAnswer), faq.question, faqHtml(faq.oldAnswer)]);
            }
        }
        await connection.commit();
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
}

module.exports = db => migrate(db);
module.exports.migrate = migrate;
module.exports.rewrite = rewrite;
