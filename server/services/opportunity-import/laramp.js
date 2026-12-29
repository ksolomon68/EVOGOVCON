'use strict';

// City of Los Angeles & Southern California Regional Alliance Marketplace for
// Procurement (RAMP) open bid opportunities, from the official LA Open Data
// Socrata API (refreshed daily):
// https://data.lacity.org/resource/hf3r-utnq.json

const { getImportStates } = require('./regions');
const { classifyText } = require('./categories');
const { utcPartsDirect } = require('./tz');

const RESOURCE = 'https://data.lacity.org/resource/hf3r-utnq.json';
const PORTAL_FALLBACK = 'https://www.rampla.org';

function map(row) {
    const due = utcPartsDirect(row.closedate);
    const classified = classifyText(`${row.title || ''} ${row.category || ''} ${row.department || ''}`, row.category || 'Municipal Solicitation');
    const dept = String(row.department || 'City of Los Angeles').trim();
    const externalUrl = (typeof row.url === 'string' ? row.url : row.url?.url) || PORTAL_FALLBACK;
    const lines = [
        `${row.type || 'Solicitation'} posted by ${dept} on Los Angeles RAMP (${row.stagename || 'Open'}).`,
        row.category ? `Procurement category: ${row.category}` : '',
        row.rampid ? `RAMP Opportunity ID: ${row.rampid}` : '',
        row.bidpost ? `Published: ${String(row.bidpost).slice(0, 10)}` : '',
        'Full solicitation documents, SBE/EBE/DVBE/LBE outreach requirements, and submission instructions are on RAMP LA.'
    ].filter(Boolean);

    return {
        id: `laramp-${row.rampid}`.slice(0, 100),
        title: String(row.title || `LA RAMP Solicitation ${row.rampid}`).slice(0, 255),
        scope_summary: lines.join('\n'),
        district: 'ca',
        district_name: 'Los Angeles, CA',
        category: classified.category,
        category_name: classified.category_name,
        estimated_value: null,
        due_date: due.date,
        due_time: due.time,
        submission_method: 'Los Angeles RAMP Portal (rampla.org)',
        posted_by_name: dept.includes('Los Angeles') ? dept : `City of Los Angeles – ${dept}`,
        requirements: row.type || null,
        certifications: null,
        naics_codes: JSON.stringify(classified.naics),
        external_url: externalUrl
    };
}

async function fetchAll({ fetch = globalThis.fetch, now = new Date() } = {}) {
    if (!getImportStates().includes('CA')) return [];
    const today = now.toISOString().slice(0, 10);
    const where = `stagename IN ('Open','Amended') AND closedate >= '${today}T00:00:00'`;
    const headers = { Accept: 'application/json' };
    if (process.env.SOCRATA_APP_TOKEN) headers['X-App-Token'] = process.env.SOCRATA_APP_TOKEN;

    const url = `${RESOURCE}?${new URLSearchParams({ $where: where, $order: 'closedate ASC', $limit: '2000' })}`;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`LA RAMP Open Data responded ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows)) return [];
    return rows.filter(r => r && r.rampid && r.title).map(map);
}

module.exports = { source: 'laramp', label: 'Los Angeles RAMP (data.lacity.org)', complete: true, fetchAll, map };
