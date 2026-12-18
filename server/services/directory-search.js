'use strict';
// Prime directory searches, shared by the result pages, CSV export and the
// weekly saved-search email.
function list(value) {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') { try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; } }
    return [];
}
const certMatches = (certFilter, certs) => {
    if (!certFilter) return true;
    const selected = Array.isArray(certFilter) ? certFilter : [certFilter];
    const normalize = value => String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
    return selected.every(cert => certs.map(normalize).includes(normalize(cert)));
};
async function searchWorkers(db, query, limit = 50) {
    const { trade, state } = query;
    const travel_willingness = (query.travel_willingness || query.travel || '').replace('local_only', 'local');
    const sam_registered = query.sam_registered || query.sam;
    const conditions = ['w.status = ?'];
    const params = ['active'];
    if (trade)              { conditions.push('w.trade_category = ?');     params.push(trade); }
    if (state)              { conditions.push('w.state = ?');              params.push(state); }
    if (travel_willingness) { conditions.push('w.travel_willingness = ?'); params.push(travel_willingness); }
    if (sam_registered)     { conditions.push('w.sam_registered = ?');     params.push(sam_registered); }
    if (query.since)        { conditions.push('w.created_at > ?');         params.push(query.since); }
    const [results] = await db.execute(
        `SELECT id, full_name, trade_category, skills, certifications,
                years_experience, sam_registered, business_entity,
                city, state, zip, travel_willingness, profile_pct, experience_summary, created_at
         FROM workers w WHERE ${conditions.join(' AND ')}
         ORDER BY profile_pct DESC LIMIT ${Number(limit)}`,
        params
    );
    return results.map(w => ({ ...w, skills: list(w.skills), certifications: list(w.certifications) }))
        .filter(w => certMatches(query.certifications || query.cert, w.certifications));
}
async function searchBusinesses(db, query, limit = 50) {
    const { state, service_radius } = query;
    const naics_code = query.naics_code || query.naics;
    const sam_registered = query.sam_registered || query.sam;
    const conditions = ['status = ?'];
    const params = ['active'];
    if (state)          { conditions.push('state = ?');          params.push(state); }
    if (service_radius) { conditions.push('service_radius = ?'); params.push(service_radius); }
    if (sam_registered) { conditions.push('sam_registered = ?'); params.push(sam_registered); }
    if (query.since)    { conditions.push('created_at > ?');     params.push(query.since); }
    const [results] = await db.execute(
        `SELECT id, company_name, contact_name, business_type, certifications,
                sam_registered, naics_codes, service_description,
                city, state, zip, service_radius, profile_pct, created_at
         FROM businesses WHERE ${conditions.join(' AND ')}
         ORDER BY profile_pct DESC LIMIT ${Number(limit)}`,
        params
    );
    return results.map(b => ({ ...b, certifications: list(b.certifications), naics_codes: list(b.naics_codes) }))
        .filter(b => certMatches(query.certifications || query.cert, b.certifications))
        .filter(b => !naics_code || b.naics_codes.map(String).includes(String(naics_code)));
}
// Filters a saved search may keep, per directory.
const FILTERS = {
    businesses: ['naics', 'state', 'sam', 'cert', 'service_radius'],
    workers: ['trade', 'state', 'travel', 'sam', 'cert'],
};
function cleanFilters(kind, source) {
    const out = {};
    for (const key of FILTERS[kind] || []) {
        let value = source[key];
        if (Array.isArray(value)) value = value.map(String).map(v => v.trim().slice(0, 40)).filter(Boolean).slice(0, 10);
        else if (value != null) value = String(value).trim().slice(0, 40);
        if (Array.isArray(value) ? value.length : value) out[key] = value;
    }
    return out;
}
function describe(kind, filters) {
    const parts = Object.entries(filters).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
    return `${kind === 'workers' ? 'Labor' : 'Businesses'}${parts.length ? ' — ' + parts.join('; ') : ' — all'}`;
}
module.exports = { searchWorkers, searchBusinesses, cleanFilters, describe, FILTERS };
