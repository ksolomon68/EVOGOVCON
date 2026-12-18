'use strict';
// New-match email alerts (Pro and Enterprise). For each open posting by a
// prime on an active paid plan, emails the prime when members whose NAICS codes
// match the posting join or update their codes. Matches a posting already had
// when the job first saw it are recorded without an email.
const matching = require('./naics-matching');
const { openSql } = require('./opportunity-lifecycle');
const { paidSql } = require('./plans');

async function run(db, { send = require('../config/email').sendDigest, baseUrl = require('../agency.config').baseUrl } = {}) {
    const [postings] = await db.execute(`SELECT o.id, o.title, o.naics_codes, o.listing_type, o.posted_by,
            p.email, p.company_name, p.contact_name
        FROM opportunities o JOIN primes p ON p.id = o.posted_by
        WHERE o.posted_by_type = 'prime' AND p.match_alerts = 1 AND ${paidSql('p')} AND o.id IN (SELECT id FROM opportunities WHERE ${openSql})`);
    const byPrime = new Map();
    for (const post of postings) {
        if (!matching.codes(post.naics_codes).length) continue;
        const matches = await matching.partners(db, post.naics_codes, post.listing_type || 'opportunity');
        const [[seen]] = await db.execute('SELECT COUNT(*) AS n FROM match_alert_postings WHERE opportunity_id = ?', [post.id]);
        const [known] = await db.execute('SELECT member_type, member_id FROM match_alerts_sent WHERE opportunity_id = ?', [post.id]);
        const done = new Set(known.map(row => `${row.member_type}:${row.member_id}`));
        const fresh = matches.filter(m => !done.has(`${m.type}:${m.id}`));
        for (const m of fresh) await db.execute('INSERT IGNORE INTO match_alerts_sent (opportunity_id, member_type, member_id, emailed) VALUES (?, ?, ?, ?)', [post.id, m.type, m.id, seen.n ? 1 : 0]);
        if (!seen.n) { await db.execute('INSERT IGNORE INTO match_alert_postings (opportunity_id) VALUES (?)', [post.id]); continue; }
        if (!fresh.length) continue;
        if (!byPrime.has(post.posted_by)) byPrime.set(post.posted_by, { prime: post, sections: [] });
        byPrime.get(post.posted_by).sections.push({
            title: post.title,
            items: fresh.slice(0, 25).map(m => ({ name: m.name, url: `${baseUrl}/directory/${m.type}/${m.id}`, detail: `${m.type === 'worker' ? 'Labor member' : 'Small business'}, NAICS ${m.matched.join(', ')}` })),
            url: `${baseUrl}/prime/opportunities/${encodeURIComponent(post.id)}/matches`,
        });
    }
    let sent = 0;
    for (const { prime, sections } of byPrime.values()) {
        const total = sections.reduce((n, s) => n + s.items.length, 0);
        try {
            await send({
                to: prime.email,
                subject: `${total} new NAICS ${total === 1 ? 'match' : 'matches'} for your EVOGOVCON postings`,
                greeting: `Hi ${prime.contact_name || prime.company_name},`,
                intro: 'These members joined or updated their NAICS codes and now match your open postings.',
                sections,
                cta: { href: sections.length === 1 ? sections[0].url : `${baseUrl}/prime/opportunities`, label: 'Review and invite matches' },
                footnote: 'You can turn these alerts off on the Plan tools page in your Prime dashboard.',
            });
            sent++;
        } catch (err) { console.error('EVOGOVCON match alerts email:', err.message); }
    }
    return { postings: postings.length, emails: sent };
}

// Checks hourly; only the elected scheduler process runs it.
function schedule(db) {
    if (String(process.env.MATCH_ALERTS || '').toLowerCase() === 'off') return false;
    const leader = require('./scheduler-leader');
    const tick = () => leader.isLeader() && run(db).catch(err => console.error('EVOGOVCON match alerts:', err));
    setTimeout(tick, 5 * 60 * 1000).unref();
    setInterval(tick, 60 * 60 * 1000).unref();
    return true;
}
module.exports = { run, schedule };
