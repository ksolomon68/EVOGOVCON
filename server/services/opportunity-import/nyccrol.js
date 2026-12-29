'use strict';

// New York City Record Online (CROL) active municipal procurement solicitations
// across NYC agencies (DEP, DOT, DDC, DCAS, Parks, NYCHA, SBS, etc.), from the
// official NYC Open Data Socrata API:
// https://data.cityofnewyork.us/resource/dg92-zbpx.json

const { getImportStates } = require('./regions');
const { classifyText } = require('./categories');
const { localToUtc, stripHtml } = require('./tz');

const RESOURCE = 'https://data.cityofnewyork.us/resource/dg92-zbpx.json';

const money = v => (Number(v) > 0 ? `$${Math.round(Number(v)).toLocaleString('en-US')}` : null);

function map(row) {
    // NYC City Record timestamps are New York (Eastern) local time.
    const due = localToUtc(row.due_date, 'America/New_York', '17:00');
    const desc = [row.additional_description_1, row.additional_description_2, row.other_info_1]
        .map(stripHtml)
        .filter(Boolean)
        .join('\n');
    const title = stripHtml(row.short_title || `NYC Solicitation ${row.pin || row.request_id}`);
    const classified = classifyText(`${title} ${row.category_description || ''} ${desc}`, row.category_description || 'NYC Solicitation');
    const agency = row.agency_name ? `NYC ${row.agency_name}` : 'City of New York';
    const contact = [row.contact_name, row.email, row.contact_phone].filter(Boolean).join(' · ');

    const lines = [
        `${row.selection_method_description || 'Procurement solicitation'} issued by ${agency}${row.category_description ? ` (${row.category_description})` : ''}.`,
        row.pin ? `EPIN / Solicitation PIN: ${row.pin}` : '',
        desc ? desc.slice(0, 1400) : '',
        contact ? `Agency Contact: ${contact}` : '',
        'Official solicitation documents and electronic responses are managed through NYC City Record Online and NYC PASSPort.'
    ].filter(Boolean);

    const certs = /M\/?WBE|MWBE|Minority\/Women/i.test(desc) ? 'NYC M/WBE participation' : null;
    const externalUrl = row.request_id
        ? `https://a856-cityrecord.nyc.gov/RequestDetail/${encodeURIComponent(row.request_id)}`
        : 'https://passport.cityofnewyork.us/page.aspx/en/rfp/request_browse_public';

    return {
        id: `nyccrol-${row.request_id}`.slice(0, 100),
        title: title.slice(0, 255),
        scope_summary: lines.join('\n'),
        district: 'ny',
        district_name: 'New York, NY',
        category: classified.category,
        category_name: classified.category_name,
        estimated_value: money(row.contract_amount),
        due_date: due.date,
        due_time: due.time,
        submission_method: 'NYC PASSPort / City Record Online',
        posted_by_name: agency.slice(0, 255),
        requirements: row.selection_method_description || null,
        certifications: certs,
        naics_codes: JSON.stringify(classified.naics),
        external_url: externalUrl
    };
}

async function fetchAll({ fetch = globalThis.fetch, now = new Date() } = {}) {
    if (!getImportStates().includes('NY')) return [];
    const today = now.toISOString().slice(0, 10);
    const where = `section_name='Procurement' AND type_of_notice_description='Solicitation' AND due_date >= '${today}T00:00:00'`;
    const headers = { Accept: 'application/json' };
    if (process.env.SOCRATA_APP_TOKEN) headers['X-App-Token'] = process.env.SOCRATA_APP_TOKEN;

    const url = `${RESOURCE}?${new URLSearchParams({ $where: where, $order: 'due_date ASC', $limit: '2000' })}`;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`NYC City Record Open Data responded ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows)) return [];

    const seen = new Set();
    const out = [];
    for (const r of rows) {
        if (!r || !r.request_id || seen.has(r.request_id)) continue;
        seen.add(r.request_id);
        out.push(map(r));
    }
    return out;
}

module.exports = { source: 'nyccrol', label: 'NYC City Record (data.cityofnewyork.us)', complete: true, fetchAll, map };
