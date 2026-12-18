'use strict';
// Weekly saved-search email (Enterprise). Once a week per saved search, emails
// the prime the members who joined since the last email and fit its filters.
const search = require('./directory-search');
const { paidSql } = require('./plans');
function parse(value) { try { return JSON.parse(value) || {}; } catch { return {}; } }

async function run(db, { send = require('../config/email').sendDigest, baseUrl = require('../agency.config').baseUrl } = {}) {
    // A teammate's saved search is emailed to that teammate while they are
    // still on the team; otherwise to the account owner.
    const [rows] = await db.execute(`SELECT s.*, p.company_name,
            CASE WHEN t.status = 'active' THEN t.email ELSE p.email END AS email,
            CASE WHEN t.status = 'active' THEN COALESCE(t.name, t.email) ELSE p.contact_name END AS contact_name
        FROM saved_searches s JOIN primes p ON p.id = s.prime_id
        LEFT JOIN prime_seats t ON t.id = s.seat_id AND t.prime_id = s.prime_id
        WHERE s.weekly_email = 1 AND ${paidSql('p', ['enterprise'])}
          AND (s.last_sent_at IS NULL OR s.last_sent_at <= NOW() - INTERVAL 7 DAY)`);
    const byPrime = new Map();
    for (const saved of rows) {
        const since = saved.last_sent_at || saved.created_at;
        const filters = { ...parse(saved.filters), since };
        const found = saved.kind === 'workers' ? await search.searchWorkers(db, filters, 100) : await search.searchBusinesses(db, filters, 100);
        await db.execute('UPDATE saved_searches SET last_sent_at = NOW() WHERE id = ?', [saved.id]);
        if (!found.length) continue;
        const type = saved.kind === 'workers' ? 'worker' : 'business';
        if (!byPrime.has(saved.email)) byPrime.set(saved.email, { prime: saved, sections: [] });
        byPrime.get(saved.email).sections.push({
            title: `${saved.name} (${found.length} new)`,
            items: found.slice(0, 25).map(m => ({ name: m.company_name || m.full_name, url: `${baseUrl}/directory/${type}/${m.id}`,
                detail: [m.city, m.state].filter(Boolean).join(', ') + (m.certifications?.length ? ` · ${m.certifications.join(', ')}` : '') })),
        });
    }
    let sent = 0;
    for (const { prime, sections } of byPrime.values()) {
        try {
            await send({
                to: prime.email,
                subject: 'New members for your EVOGOVCON saved searches',
                greeting: `Hi ${prime.contact_name || prime.company_name},`,
                intro: 'These members joined EVOGOVCON this week and fit your saved searches. Certifications are self-reported.',
                sections,
                cta: { href: `${baseUrl}/prime/tools#saved-searches`, label: 'Open saved searches' },
                footnote: 'You can turn off or delete any saved search on the Plan tools page.',
            });
            sent++;
        } catch (err) { console.error('EVOGOVCON saved search email:', err.message); }
    }
    return { searches: rows.length, emails: sent };
}
function schedule(db) {
    if (String(process.env.SAVED_SEARCH_EMAILS || '').toLowerCase() === 'off') return false;
    const leader = require('./scheduler-leader');
    const tick = () => leader.isLeader() && run(db).catch(err => console.error('EVOGOVCON saved searches:', err));
    setTimeout(tick, 10 * 60 * 1000).unref();
    setInterval(tick, 60 * 60 * 1000).unref();
    return true;
}
module.exports = { run, schedule };
