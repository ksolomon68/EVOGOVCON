'use strict';
// Pro and Enterprise tools for primes: new-match alerts, per-posting insights,
// the outreach report (with CSV) and saved searches with a weekly email.
const express = require('express');
const { getDb } = require('../database');
const { requireAuth } = require('../middleware/auth');
const plans = require('../services/plans');
const matching = require('../services/naics-matching');
const search = require('../services/directory-search');
const csv = require('../services/csv');
const router = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const MAX_SAVED = 20;

function csrf(req, res, next) {
    const token = req.body?._csrf || req.get('x-csrf-token');
    if (typeof token !== 'string' || token !== req.session.csrfToken) return res.status(403).send('Please refresh the page and try again.');
    next();
}
function flash(req, type, message) { req.session.flash = { type, message }; }
function takeFlash(req, res) { const value = req.session.flash || res.locals.flash || null; delete req.session.flash; return value; }

// Signed-in, approved prime (or an administrator where allowed).
const account = (...types) => [requireAuth, wrap(async (req, res, next) => {
    if (!types.includes(req.user.type)) return res.status(403).send('Access denied.');
    if (req.user.type === 'prime') {
        const [rows] = await getDb().execute('SELECT * FROM primes WHERE id = ?', [req.user.id]);
        if (!rows.length || rows[0].active !== 1) return res.status(403).send('Account is not active.');
        req.account = rows[0];
        req.tier = plans.effectiveTier(rows[0]);
    } else {
        req.account = null;
        req.tier = 'enterprise';
    }
    next();
})];
const needPaid = (req, res, feature) => {
    if (plans.hasPaidFeatures(req.user.type, req.account)) return true;
    flash(req, 'warning', `${feature} is included with the Pro and Enterprise plans.`);
    res.redirect('/prime/billing');
    return false;
};
const needEnterprise = (req, res, feature) => {
    if (plans.hasEnterprise(req.user.type, req.account)) return true;
    flash(req, 'warning', `${feature} is included with the Enterprise plan.`);
    res.redirect('/prime/billing');
    return false;
};

// ── Plan tools hub ─────────────────────────────────────────────────────────────
router.get('/prime/tools', ...account('prime'), wrap(async (req, res) => {
    const [saved] = await getDb().execute('SELECT * FROM saved_searches WHERE prime_id = ? ORDER BY created_at DESC', [req.user.id]);
    res.render('prime/tools', {
        title: 'Plan tools | EVOGOVCON', tier: req.tier, prime: req.account, flash: takeFlash(req, res),
        paid: plans.hasPaidFeatures('prime', req.account), enterprise: plans.hasEnterprise('prime', req.account),
        saved: saved.map(s => ({ ...s, filters: parseFilters(s.filters), summary: search.describe(s.kind, parseFilters(s.filters)) })),
    });
}));
router.post('/prime/tools/alerts', ...account('prime'), csrf, wrap(async (req, res) => {
    if (!needPaid(req, res, 'New-match email alerts')) return;
    const on = req.body.match_alerts === '1' ? 1 : 0;
    await getDb().execute('UPDATE primes SET match_alerts = ? WHERE id = ?', [on, req.user.id]);
    flash(req, 'success', on ? 'New-match email alerts are on.' : 'New-match email alerts are off.');
    res.redirect('/prime/tools');
}));

// ── Saved searches (Enterprise) ────────────────────────────────────────────────
function parseFilters(value) { try { return JSON.parse(value) || {}; } catch { return {}; } }
function searchUrl(kind, filters) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) for (const v of [].concat(value)) params.append(key, v);
    const qs = params.toString();
    return `/prime/search/${kind}${qs ? '?' + qs : ''}`;
}
router.post('/prime/saved-searches', ...account('prime'), csrf, wrap(async (req, res) => {
    if (!needEnterprise(req, res, 'Saved searches')) return;
    const kind = req.body.kind === 'workers' ? 'workers' : 'businesses';
    const raw = {};
    for (const [key, value] of new URLSearchParams(String(req.body.query || '').slice(0, 2000))) raw[key] = key in raw ? [].concat(raw[key], value) : value;
    const filters = search.cleanFilters(kind, raw);
    const name = String(req.body.name || '').trim().slice(0, 120) || search.describe(kind, filters).slice(0, 120);
    const [[count]] = await getDb().execute('SELECT COUNT(*) AS n FROM saved_searches WHERE prime_id = ?', [req.user.id]);
    if (count.n >= MAX_SAVED) {
        flash(req, 'warning', `You can keep up to ${MAX_SAVED} saved searches. Delete one to save another.`);
        return res.redirect(searchUrl(kind, filters));
    }
    await getDb().execute('INSERT INTO saved_searches (prime_id, name, kind, filters, last_sent_at) VALUES (?, ?, ?, ?, NOW())', [req.user.id, name, kind, JSON.stringify(filters)]);
    flash(req, 'success', `Saved "${name}". We'll email you new members that fit it once a week.`);
    res.redirect(searchUrl(kind, filters));
}));
async function ownSaved(req) {
    const [rows] = await getDb().execute('SELECT * FROM saved_searches WHERE id = ? AND prime_id = ?', [req.params.id, req.user.id]);
    return rows[0] || null;
}
router.get('/prime/saved-searches/:id', ...account('prime'), wrap(async (req, res) => {
    const saved = await ownSaved(req);
    if (!saved) return res.status(404).send('This item is unavailable.');
    res.redirect(searchUrl(saved.kind, parseFilters(saved.filters)));
}));
router.post('/prime/saved-searches/:id/email', ...account('prime'), csrf, wrap(async (req, res) => {
    if (!needEnterprise(req, res, 'Saved searches')) return;
    const saved = await ownSaved(req);
    if (!saved) return res.status(404).send('This item is unavailable.');
    await getDb().execute('UPDATE saved_searches SET weekly_email = ? WHERE id = ?', [saved.weekly_email ? 0 : 1, saved.id]);
    flash(req, 'success', saved.weekly_email ? `Weekly email off for "${saved.name}".` : `Weekly email on for "${saved.name}".`);
    res.redirect('/prime/tools#saved-searches');
}));
router.post('/prime/saved-searches/:id/delete', ...account('prime'), csrf, wrap(async (req, res) => {
    const saved = await ownSaved(req);
    if (!saved) return res.status(404).send('This item is unavailable.');
    await getDb().execute('DELETE FROM saved_searches WHERE id = ?', [saved.id]);
    flash(req, 'success', `Deleted "${saved.name}".`);
    res.redirect('/prime/tools#saved-searches');
}));

// ── Outreach report (Enterprise) ───────────────────────────────────────────────
// Every invitation and connection request the prime sent, with the outcome, so
// a prime can document small business outreach.
const RANGES = { 30: 30, 90: 90, 365: 365 };
async function outreach(db, primeId, days) {
    const since = days ? `AND x.created_at >= UTC_TIMESTAMP() - INTERVAL ${Number(days)} DAY` : '';
    const [invites] = await db.execute(`SELECT x.created_at, x.receiver_type AS member_type, x.receiver_id AS member_id, x.opportunity_id,
            o.title AS opportunity_title,
            COALESCE(b.company_name, w.full_name) AS member_name, COALESCE(b.certifications, w.certifications) AS certifications,
            COALESCE(b.city, w.city) AS city, COALESCE(b.state, w.state) AS state,
            (SELECT a.status FROM applications a WHERE a.opportunity_id = x.opportunity_id AND a.applicant_type = x.receiver_type AND a.applicant_id = x.receiver_id ORDER BY a.applied_date DESC LIMIT 1) AS application_status
        FROM messages x LEFT JOIN opportunities o ON o.id = x.opportunity_id
        LEFT JOIN businesses b ON x.receiver_type = 'business' AND b.id = x.receiver_id
        LEFT JOIN workers w ON x.receiver_type = 'worker' AND w.id = x.receiver_id
        WHERE x.sender_type = 'prime' AND x.sender_id = ? AND x.message_type = 'invite' ${since}
        ORDER BY x.created_at DESC`, [primeId]);
    const [requests] = await db.execute(`SELECT x.created_at, x.updated_at, x.status,
            CASE WHEN x.left_type = 'prime' THEN x.right_type ELSE x.left_type END AS member_type,
            CASE WHEN x.left_type = 'prime' THEN x.right_id ELSE x.left_id END AS member_id
        FROM role_connections x
        WHERE x.requester_type = 'prime' AND x.requester_id = ? ${since}
        ORDER BY x.created_at DESC`, [primeId]);
    for (const r of requests) {
        const table = { business: 'businesses', worker: 'workers' }[r.member_type];
        if (!table) continue;
        const [rows] = await db.execute(`SELECT ${r.member_type === 'business' ? 'company_name' : 'full_name'} AS name, certifications, city, state FROM ${table} WHERE id = ?`, [r.member_id]);
        Object.assign(r, { member_name: rows[0]?.name || 'Former member', certifications: rows[0]?.certifications, city: rows[0]?.city, state: rows[0]?.state });
    }
    const list = value => { try { const v = typeof value === 'string' ? JSON.parse(value) : value; return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
    const rows = [
        ...invites.map(i => ({ date: i.created_at, kind: 'Invitation to apply', member_type: i.member_type, member_id: i.member_id, member: i.member_name || 'Former member', certifications: list(i.certifications), city: i.city, state: i.state, about: i.opportunity_title || i.opportunity_id || '', outcome: i.application_status ? `Applied (${i.application_status.replace(/_/g, ' ')})` : 'No application yet', responded: !!i.application_status })),
        ...requests.map(r => ({ date: r.created_at, kind: 'Connection request', member_type: r.member_type, member_id: r.member_id, member: r.member_name, certifications: list(r.certifications), city: r.city, state: r.state, about: '', outcome: { pending: 'Pending', accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn' }[r.status] || r.status, responded: r.status === 'accepted' })),
    ].sort((a, b) => new Date(b.date) - new Date(a.date));
    const reached = new Map();
    for (const row of rows) reached.set(`${row.member_type}:${row.member_id}`, row);
    const byCert = {};
    for (const row of reached.values()) for (const cert of row.certifications) { const key = cert.toUpperCase(); byCert[key] = (byCert[key] || 0) + 1; }
    const summary = {
        invites: invites.length,
        invitesApplied: rows.filter(r => r.kind === 'Invitation to apply' && r.responded).length,
        requests: requests.length,
        requestsAccepted: requests.filter(r => r.status === 'accepted').length,
        members: reached.size,
        businesses: [...reached.values()].filter(r => r.member_type === 'business').length,
        byCert: Object.entries(byCert).sort((a, b) => b[1] - a[1]),
    };
    return { rows, summary };
}
const rangeOf = req => RANGES[req.query.days] || (req.query.days === 'all' ? 0 : 90);
router.get('/prime/outreach', ...account('prime'), wrap(async (req, res) => {
    if (!needEnterprise(req, res, 'The outreach report')) return;
    const days = rangeOf(req);
    const report = await outreach(getDb(), req.user.id, days);
    res.render('prime/outreach', { title: 'Outreach report | EVOGOVCON', days, ...report, prime: req.account, flash: takeFlash(req, res) });
}));
router.get('/prime/outreach.csv', ...account('prime'), wrap(async (req, res) => {
    if (!needEnterprise(req, res, 'The outreach report')) return;
    const { rows } = await outreach(getDb(), req.user.id, rangeOf(req));
    const base = require('../agency.config').baseUrl;
    csv.send(res, 'evogovcon-outreach-report.csv',
        ['Date (UTC)', 'Outreach', 'Member', 'Member type', 'Certifications (self-reported)', 'City', 'State', 'Opportunity', 'Outcome', 'Profile link'],
        rows.map(r => [new Date(r.date).toISOString().slice(0, 16).replace('T', ' '), r.kind, r.member, r.member_type === 'worker' ? 'Labor member' : 'Small business', r.certifications, r.city, r.state, r.about, r.outcome, `${base}/directory/${r.member_type}/${r.member_id}`]));
}));

// ── Per-posting insights (Pro and Enterprise) ──────────────────────────────────
router.get('/:portal(prime|admin)/opportunities/:id/insights', ...account('prime', 'admin'), wrap(async (req, res) => {
    if (req.params.portal !== (req.user.type === 'admin' ? 'admin' : 'prime')) return res.status(403).send('Access denied.');
    const db = getDb();
    const [opps] = await db.execute('SELECT * FROM opportunities WHERE id = ?', [req.params.id]);
    const opp = opps[0];
    if (!opp || (req.user.type !== 'admin' && !(opp.posted_by_type === 'prime' && Number(opp.posted_by) === Number(req.user.id)))) return res.status(404).send('This item is unavailable.');
    if (!needPaid(req, res, 'Posting insights')) return;
    const [[views]] = await db.execute("SELECT COUNT(*) AS total, COUNT(DISTINCT visitor_hash) AS visitors FROM performance_events WHERE entity_type = 'opportunity' AND entity_id = ? AND event_type = 'view'", [opp.id]);
    const [daily] = await db.execute("SELECT DATE_FORMAT(event_day, '%Y-%m-%d') AS day, COUNT(*) AS total FROM performance_events WHERE entity_type = 'opportunity' AND entity_id = ? AND event_type = 'view' AND event_day >= UTC_DATE() - INTERVAL 29 DAY GROUP BY event_day ORDER BY event_day", [opp.id]);
    const [[saves]] = await db.execute('SELECT COUNT(*) AS total FROM saved_opportunities WHERE opportunity_id = ?', [opp.id]);
    const [apps] = await db.execute('SELECT status, applicant_type, applicant_id FROM applications WHERE opportunity_id = ?', [opp.id]);
    const [invites] = await db.execute("SELECT DISTINCT receiver_type, receiver_id FROM messages WHERE opportunity_id = ? AND message_type = 'invite'", [opp.id]);
    const applied = new Set(apps.map(a => `${a.applicant_type}:${a.applicant_id}`));
    const matches = await matching.partners(db, opp.naics_codes, opp.listing_type || 'opportunity');
    const matchKeys = new Set(matches.map(m => `${m.type}:${m.id}`));
    const byStatus = {};
    for (const a of apps) byStatus[a.status] = (byStatus[a.status] || 0) + 1;
    const days = [];
    const counts = new Map(daily.map(d => [d.day, Number(d.total)]));
    for (let i = 29; i >= 0; i--) { const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10); days.push({ day: d, total: counts.get(d) || 0 }); }
    const stats = {
        views: Number(views.total), visitors: Number(views.visitors), saves: Number(saves.total),
        applications: apps.length, matches: matches.length,
        matchedApplicants: apps.filter(a => matchKeys.has(`${a.applicant_type}:${a.applicant_id}`)).length,
        invites: invites.length,
        invitedApplied: invites.filter(i => applied.has(`${i.receiver_type}:${i.receiver_id}`)).length,
        byStatus: Object.entries(byStatus),
    };
    res.render('prime/insights', { title: 'Posting insights | EVOGOVCON', opp, stats, days, basePath: `/${req.params.portal}` });
}));

module.exports = router;
