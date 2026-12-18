'use strict';
/**
 * Removes retired demo content from the live database on startup.
 *
 * The site used to ship a public demo sandbox (one-click demo logins backed by
 * demo_* tables), development demo accounts, and a fixed set of illustrative
 * opportunity and job listings that were upserted into the live table on every
 * start. All of that is gone; this migration deletes whatever it left behind.
 * Every step is idempotent and safe to run on each start.
 */

const DEMO_EMAILS = [
    'demo-labor@evoconnect.io',
    'demo-business@evoconnect.io',
    'demo-prime@evoconnect.io',
    'demo-pending-prime@evoconnect.io'
];
const DEMO_ADMIN_EMAIL = 'demo-admin@evoconnect.io';

// Listings the old seeders and sandbox inserted. None are real solicitations.
const DEMO_OPPORTUNITY_IDS = [
    'OPP-2026-001', 'OPP-2026-002', 'OPP-2026-003', 'OPP-2026-004',
    'demo-labor-job', 'demo-electrical', 'demo-environmental',
    'NTIA-BEAD-TX-2026-014', 'USACE-SWF-2026-0089', 'DOD-AF-2026-0312', 'VA-VISN17-2026-044',
    'GSA-PBS-R7-2026-0155', 'FHWA-ERFO-TX-2026-09', 'TXDOT-2026-1044-HOU', 'TXDOT-2026-0881-DAL',
    'TXDOT-2026-0842-AUS', 'DIR-TELECOM-2026-302', 'TFC-CAPITOL-2026-077', 'TXDOT-2026-0511-SAT',
    'JOB-TX-2026-FIBER', 'JOB-TX-2026-ELEC', 'JOB-TX-2026-CDL', 'JOB-TX-2026-TOWER',
    'JOB-TX-2026-WELD', 'JOB-TX-2026-BORING', 'JOB-TX-2026-CONC', 'JOB-TX-2026-HVAC'
];

// Tables the retired sandbox created as demo_<name>.
const SANDBOX_TABLES = ['workers', 'businesses', 'primes', 'admins', 'naics_codes', 'worker_matches', 'connections',
    'role_connections', 'checklist_progress', 'subcontractor_requests', 'password_reset_tokens', 'resources',
    'announcements', 'opportunities', 'applications', 'saved_opportunities', 'messages', 'notifications',
    'site_issues', 'cms_faqs', 'capability_documents', 'opportunity_attachments', 'performance_events',
    'shared_documents'];

const placeholders = list => list.map(() => '?').join(',');

async function step(label, fn) {
    try { await fn(); } catch (err) { console.warn(`EVOGOVCON demo purge (${label}):`, err.message); }
}

module.exports = async function purgeDemoContent(db) {
    const oppIds = DEMO_OPPORTUNITY_IDS;
    await step('applications', () => db.execute(`DELETE FROM applications WHERE opportunity_id IN (${placeholders(oppIds)})`, oppIds));
    await step('saved', () => db.execute(`DELETE FROM saved_opportunities WHERE opportunity_id IN (${placeholders(oppIds)})`, oppIds));
    await step('attachments', () => db.execute(`DELETE FROM opportunity_attachments WHERE opportunity_id IN (${placeholders(oppIds)})`, oppIds));
    await step('opportunities', () => db.execute(`DELETE FROM opportunities WHERE id IN (${placeholders(oppIds)})`, oppIds));

    for (const [type, table] of [['worker', 'workers'], ['business', 'businesses'], ['prime', 'primes']]) {
        let ids = [];
        await step(table, async () => {
            const [rows] = await db.execute(`SELECT id FROM ${table} WHERE LOWER(email) IN (${placeholders(DEMO_EMAILS)})`, DEMO_EMAILS);
            ids = rows.map(r => r.id);
        });
        if (!ids.length) continue;
        const inIds = placeholders(ids);
        const related = [
            [`DELETE FROM applications WHERE applicant_type=? AND applicant_id IN (${inIds})`, [type, ...ids]],
            [`DELETE FROM saved_opportunities WHERE user_type=? AND user_id IN (${inIds})`, [type, ...ids]],
            [`DELETE FROM notifications WHERE user_type=? AND user_id IN (${inIds})`, [type, ...ids]],
            [`DELETE FROM messages WHERE (sender_type=? AND sender_id IN (${inIds})) OR (receiver_type=? AND receiver_id IN (${inIds}))`, [type, ...ids, type, ...ids]],
            [`DELETE FROM role_connections WHERE (left_type=? AND left_id IN (${inIds})) OR (right_type=? AND right_id IN (${inIds}))`, [type, ...ids, type, ...ids]],
            [`DELETE FROM shared_documents WHERE (sender_type=? AND sender_id IN (${inIds})) OR (receiver_type=? AND receiver_id IN (${inIds}))`, [type, ...ids, type, ...ids]],
            [`DELETE FROM opportunities WHERE posted_by_type=? AND posted_by IN (${inIds})`, [type, ...ids]]
        ];
        if (type !== 'prime') related.push([`DELETE FROM connections WHERE target_type=? AND target_id IN (${inIds})`, [type, ...ids]]);
        if (type !== 'prime') related.push([`DELETE FROM checklist_progress WHERE user_type=? AND user_id IN (${inIds})`, [type, ...ids]]);
        if (type === 'prime') related.push([`DELETE FROM connections WHERE prime_id IN (${inIds})`, ids]);
        for (const [sql, args] of related) await step(`${table} related`, () => db.execute(sql, args));
        await step(table, () => db.execute(`DELETE FROM ${table} WHERE id IN (${inIds})`, ids));
    }

    await step('site issues', () => db.execute(`DELETE FROM site_issues WHERE LOWER(email) IN (${placeholders(DEMO_EMAILS)})`, DEMO_EMAILS));
    await step('demo admin', () => db.execute('DELETE FROM admins WHERE LOWER(email)=?', [DEMO_ADMIN_EMAIL]));

    for (const table of SANDBOX_TABLES) {
        await step(`demo_${table}`, () => db.execute(`DROP TABLE IF EXISTS demo_${table}`));
    }
};

module.exports.DEMO_EMAILS = DEMO_EMAILS;
module.exports.DEMO_OPPORTUNITY_IDS = DEMO_OPPORTUNITY_IDS;
