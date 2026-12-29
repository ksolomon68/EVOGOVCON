'use strict';

// Federal contract opportunities from the official SAM.gov Opportunities API
// Defaults to all US states and DC. IMPORT_STATES can narrow the feed.

const { STATE_NAMES, normalizeStateCode, getImportStates } = require('./regions');
const { categorize } = require('./categories');

const API = 'https://api.sam.gov/opportunities/v2/search';
// SAM.gov rejects ranges of a full year or more.
const LOOKBACK_DAYS = Math.min(364, Number(process.env.SAM_LOOKBACK_DAYS || 364));
// Notices a vendor can still act on; award notices and J&As are skipped.
const TYPES = new Set(['Solicitation', 'Combined Synopsis/Solicitation', 'Presolicitation', 'Sources Sought']);

const mdy = d => `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;

function utcParts(value) {
    if (!value) return { date: null, time: null };
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return { date: String(value).slice(0, 10) || null, time: null };
    // Date-only values (archive dates) keep the whole day.
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return { date: value, time: null };
    return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
}

function map(n, fallbackState = '') {
    const pop = n.placeOfPerformance || {};
    const city = pop.city?.name || '';
    const zip = pop.zip || pop.zipCode || '';
    const stateCode = normalizeStateCode(pop.state?.code || pop.state?.name) || fallbackState;
    const due = utcParts(n.responseDeadLine || n.archiveDate);
    const agency = String(n.fullParentPathName || n.department || 'Federal agency').split('.').filter(Boolean);
    const { category, category_name } = categorize(n.naicsCode, 'Federal Solicitation');
    const contact = (n.pointOfContact || []).find(c => c.type === 'primary') || (n.pointOfContact || [])[0];
    const lines = [
        `${n.type} posted on SAM.gov by ${agency.join(' / ')}.`,
        n.solicitationNumber ? `Solicitation number: ${n.solicitationNumber}` : '',
        n.typeOfSetAsideDescription ? `Set-aside: ${n.typeOfSetAsideDescription}` : 'Set-aside: none (full and open competition)',
        n.naicsCode ? `NAICS: ${n.naicsCode}` : '',
        contact ? `Contact: ${[contact.fullName, contact.email].filter(Boolean).join(' · ')}` : '',
        'Full description, attachments and submission instructions are on SAM.gov.'
    ].filter(Boolean);
    return {
        id: `sam-${n.noticeId}`,
        title: String(n.title || 'Federal opportunity').slice(0, 255),
        scope_summary: lines.join('\n'),
        district: stateCode.toLowerCase(),
        district_name: [city, stateCode, /^\d{5}/.test(zip) ? zip : ''].filter(Boolean).join(', ') || STATE_NAMES[stateCode] || stateCode,
        category, category_name,
        estimated_value: null,
        due_date: due.date,
        due_time: due.time,
        submission_method: 'See SAM.gov notice',
        // Last path segment is the buying office; short codes like "FAO" fall back to its parent.
        posted_by_name: (agency.length > 1 && agency[agency.length - 1].length < 12 ? agency[agency.length - 2] : agency[agency.length - 1]) || 'Federal agency',
        requirements: n.typeOfSetAsideDescription || null,
        certifications: n.typeOfSetAsideDescription || null,
        naics_codes: n.naicsCode ? JSON.stringify([n.naicsCode]) : '[]',
        external_url: n.uiLink || `https://sam.gov/opp/${n.noticeId}/view`
    };
}

async function fetchState(stateCode, { fetch, key, fromStr, toStr, allowedSet, seen, out }) {
    for (let offset = 0; ; offset += 1000) {
        const url = `${API}?${new URLSearchParams({ limit: '1000', offset: String(offset), state: stateCode, postedFrom: fromStr, postedTo: toStr })}`;
        const res = await fetch(url, { headers: { 'X-Api-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(60000) });
        if (!res.ok) {
            const detail = await res.text().then(t => { try { return JSON.parse(t).errorMessage || JSON.parse(t).error?.message || ''; } catch { return ''; } }).catch(() => '');
            const error = new Error(`SAM.gov [${stateCode}] responded ${res.status}${detail ? `: ${detail}` : ''}${res.status === 403 ? ' (check SAM_API_KEY)' : ''}`);
            error.status = res.status;
            throw error;
        }
        const body = await res.json();
        const page = body.opportunitiesData || [];
        for (const n of page) {
            if (!n || !n.noticeId || seen.has(n.noticeId)) continue;
            const pop = n.placeOfPerformance || {};
            const popState = normalizeStateCode(pop.state?.code || pop.state?.name) || stateCode;
            if (n.active === 'Yes' && TYPES.has(n.type) && allowedSet.has(popState)) {
                seen.add(n.noticeId);
                out.push(map(n, stateCode));
            }
        }
        if (page.length < 1000 || offset + 1000 >= (body.totalRecords || 0)) break;
    }
}

async function fetchAll({ fetch = globalThis.fetch, now = new Date(), states } = {}) {
    const key = process.env.SAM_API_KEY;
    if (!key) throw new Error('SAM_API_KEY is not set; skipping SAM.gov.');
    const targetStates = getImportStates(states);
    const allowedSet = new Set(targetStates);
    const from = new Date(now.getTime() - LOOKBACK_DAYS * 864e5);
    const fromStr = mdy(from);
    const toStr = mdy(now);
    const seen = new Set();
    const out = [];
    const errors = [];
    for (const stateCode of targetStates) {
        try {
            await fetchState(stateCode, { fetch, key, fromStr, toStr, allowedSet, seen, out });
        } catch (err) {
            errors.push(`${stateCode}: ${err.message}`);
            // Authentication and quota failures apply to the entire key.
            if ([401, 403, 429].includes(err.status)) break;
        }
    }
    if (errors.length) {
        const error = errors.join('; ');
        if (!out.length) throw new Error(error);
        return { items: out, error };
    }
    return out;
}

module.exports = { source: 'sam', label: 'SAM.gov', fetchAll, map, complete: false };
