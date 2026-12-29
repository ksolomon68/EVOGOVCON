'use strict';
const { openSql } = require('./opportunity-lifecycle');

// Support MySQL JSON arrays and older comma-separated values without substring matches.
function codes(value) {
    if (typeof value === 'string') {
        const raw = value.trim();
        if (!raw) return [];
        try { value = JSON.parse(raw); }
        catch { value = raw.split(/[\s,]+/); }
    }
    if (typeof value === 'number' || typeof value === 'string') value = [value];
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter(v => typeof v === 'string' || typeof v === 'number')
        .map(v => String(v).trim()).filter(v => /^\d{2,6}$/.test(v)))].sort();
}
function score(required, offered) {
    const target = codes(required), available = new Set(codes(offered));
    const matched = target.filter(code => available.has(code));
    return { matched, score: target.length ? Math.round(100 * matched.length / target.length) : 0 };
}
function ranked(rows, required) {
    return rows.map(row => ({ ...row, ...score(required, row.naics_codes) }))
        .filter(row => row.matched.length)
        .sort((a,b) => b.score - a.score || b.matched.length - a.matched.length || a.name.localeCompare(b.name) || String(a.id).localeCompare(String(b.id)));
}
async function memberCodes(db, type, id) {
    if (type === 'worker') {
        const [rows] = await db.execute('SELECT naics_code FROM worker_matches WHERE worker_id = ?', [id]);
        return codes(rows.map(row => row.naics_code));
    }
    if (type !== 'business') throw new Error('Unsupported applicant type');
    const [rows] = await db.execute('SELECT naics_codes FROM businesses WHERE id = ?', [id]);
    return codes(rows[0]?.naics_codes);
}
async function opportunities(db, type, id) {
    const naics = await memberCodes(db, type, id);
    const [prefs] = await db.execute('SELECT states FROM work_preferences WHERE member_type=? AND member_id=?',[type,id]);
    const preferred = (prefs[0]?.states || '').split(',').filter(Boolean);
    const { inState } = require('./work-location');
    if (!naics.length) return { codes: naics, preferred, matches: [] };
    const [rows] = await db.execute(`SELECT id,title,scope_summary,posted_by_name,district_name,due_date,naics_codes,posted_date,district,due_time,source FROM opportunities WHERE ${openSql} AND listing_type=?`,[type==='worker'?'job':'opportunity']);
    const matches = rows.filter(row => !preferred.length || preferred.some(code => inState(row,code))).map(row => ({ ...row, ...score(row.naics_codes, naics) }))
        .filter(row => row.matched.length)
        .sort((a,b) => b.score - a.score || b.matched.length - a.matched.length ||
            (a.due_date || '9999').localeCompare(b.due_date || '9999') || a.title.localeCompare(b.title) || String(a.id).localeCompare(String(b.id)));
    return { codes: naics, preferred, matches };
}
async function activeBusinesses(db) {
    const [businesses] = await db.execute("SELECT id,company_name AS name,naics_codes,city,state FROM businesses WHERE status='active'");
    return businesses.map(row=>({...row,type:'business'}));
}
async function activeWorkers(db) {
    const [workers] = await db.execute(`SELECT w.id,w.full_name AS name,w.city,w.state,wm.naics_code
        FROM workers w JOIN worker_matches wm ON wm.worker_id=w.id WHERE w.status='active'`);
    const byWorker = new Map();
    for (const worker of workers) {
        if (!byWorker.has(worker.id)) byWorker.set(worker.id,{id:worker.id,name:worker.name,city:worker.city,state:worker.state,type:'worker',naics_codes:[]});
        byWorker.get(worker.id).naics_codes.push(worker.naics_code);
    }
    return [...byWorker.values()];
}
async function partners(db, required,kind='opportunity') {
    if (!codes(required).length) return [];
    return ranked(kind==='job' ? await activeWorkers(db) : await activeBusinesses(db), required);
}
// Automatic matches for each of a poster's listings: { [id]: { count, top } }.
// Businesses are matched to opportunities and labor members to jobs.
async function partnerSummaries(db, postings, limit = 3) {
    const summaries = {};
    const withCodes = postings.filter(p => codes(p.naics_codes).length);
    for (const p of postings) summaries[p.id] = { count: 0, top: [], codes: codes(p.naics_codes) };
    if (!withCodes.length) return summaries;
    const needJobs = withCodes.some(p => p.listing_type === 'job');
    const needOpps = withCodes.some(p => p.listing_type !== 'job');
    const workers = needJobs ? await activeWorkers(db) : [];
    const businesses = needOpps ? await activeBusinesses(db) : [];
    for (const p of withCodes) {
        const matches = ranked(p.listing_type === 'job' ? workers : businesses, p.naics_codes);
        summaries[p.id] = { count: matches.length, top: matches.slice(0, limit), codes: codes(p.naics_codes) };
    }
    return summaries;
}
module.exports = { memberCodes, codes, score, opportunities, partners, partnerSummaries };
