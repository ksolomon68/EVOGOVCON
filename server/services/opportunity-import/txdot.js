'use strict';

// Statewide Texas TxDOT construction and local district/agency lettings across
// all 254 Texas counties, from the Texas Open Data Portal "Project Information"
// dataset (refreshed hourly):
// https://data.texas.gov/dataset/Project-Information/drau-zphx
// No key needed. Set SOCRATA_APP_TOKEN to raise the anonymous rate limit.
// Optional IMPORT_COUNTIES="Dallas,Tarrant,..." restricts counties if explicitly set.

const { getImportStates } = require('./regions');
const { categorize, classifyText } = require('./categories');

const RESOURCE = 'https://data.texas.gov/resource/drau-zphx.json';
const DATASET_PAGE = 'https://data.texas.gov/dataset/Project-Information/drau-zphx';
const WINDOW_DAYS = Number(process.env.TXDOT_WINDOW_DAYS || 120);
const LET_TYPES = ['Statewide Let', 'Local District Let', 'Local Agency Let'];

const q = s => `'${String(s).replace(/'/g, "''")}'`;

// TxDOT times are Texas (Central) local time without an offset.
function centralToUtc(local) {
    if (!local) return { date: null, time: null };
    const [d, t = '00:00'] = String(local).split('T');
    const guess = new Date(`${d}T${t.slice(0, 5)}:00Z`);
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        .formatToParts(guess).map(p => [p.type, p.value]));
    const asCentral = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const utc = new Date(guess.getTime() + (guess.getTime() - asCentral));
    return { date: utc.toISOString().slice(0, 10), time: utc.toISOString().slice(11, 16) };
}

const money = v => (Number(v) > 0 ? `$${Math.round(Number(v)).toLocaleString('en-US')} (engineer's estimate)` : null);

function map(p) {
    const hasBidDeadline = !!p.bid_received_until_date_and;
    const due = hasBidDeadline ? centralToUtc(p.bid_received_until_date_and) : { date: String(p.project_estimated_let_date || '').slice(0, 10) || null, time: null };
    const roadWork = /roadway|bridge/i.test(`${p.project_sub_type_description} ${p.type_of_work}`) && p.project_type === 'Construction';
    const fallbackClassified = !roadWork ? classifyText(`${p.project_name || ''} ${p.project_sub_type_description || ''} ${p.type_of_work || ''}`, 'Transportation Project') : null;
    const naics = roadWork ? ['237310'] : (fallbackClassified?.naics || []);
    const { category, category_name } = roadWork
        ? categorize('237310')
        : { category: fallbackClassified.category, category_name: fallbackClassified.category_name };
    const letDate = String(p.project_estimated_let_date || '').slice(0, 10);
    const lines = [
        `${p.type_of_work || p.short_description || 'Transportation project'}${p.highway ? ` on ${p.highway}` : ''}.`,
        p.project_description && p.project_description !== p.type_of_work ? p.project_description : '',
        p.project_limits_from || p.project_limits_to ? `Limits: ${[p.project_limits_from, p.project_limits_to].filter(Boolean).join(' to ')}` : '',
        `${p.let_type_description}${letDate ? ` · ${hasBidDeadline ? 'letting' : 'scheduled letting (estimated)'} ${letDate}` : ''}`,
        `CSJ: ${p.control_section_job_csj}${p.contract_number ? ` · Contract ${p.contract_number}` : ''}`,
        hasBidDeadline ? '' : 'Bid deadline not yet published; TxDOT posts it with the official advertisement.',
        'Plans, proposal and bidding are through TxDOT and the Texas ESBD.'
    ].filter(Boolean);
    const reqs = [
        Number(p.dbe_goal_percent) > 0 ? `DBE goal: ${Number(p.dbe_goal_percent)}%` : '',
        p.bidder_pre_qualification ? 'TxDOT bidder prequalification required' : '',
        p.maximum_number_of_working ? `Up to ${Number(p.maximum_number_of_working)} ${String(p.working_day_type_ccsj || 'working days').toLowerCase()}` : ''
    ].filter(Boolean);
    const countyLabel = p.county ? `${p.county} County, TX` : 'Texas';
    return {
        id: `txdot-${p.control_section_job_csj}`,
        title: String(p.project_name || p.type_of_work || `TxDOT project ${p.control_section_job_csj}`).slice(0, 255),
        scope_summary: lines.join('\n'),
        district: 'tx',
        district_name: `${p.city && p.city !== 'NA' ? `${p.city}, ` : ''}${countyLabel}`,
        category, category_name,
        estimated_value: money(p.sealed_engineer_s_estimate_1) || money(p.a_b_estimate_amount),
        due_date: due.date,
        due_time: due.time,
        submission_method: 'TxDOT letting (see ESBD / TxDOT bid proposal)',
        posted_by_name: p.local_agency_name || `TxDOT ${p.district_division || ''} District`.replace(/\s+/g, ' '),
        requirements: reqs.join('\n') || null,
        certifications: Number(p.dbe_goal_percent) > 0 ? `DBE ${Number(p.dbe_goal_percent)}%` : null,
        naics_codes: JSON.stringify(naics),
        external_url: DATASET_PAGE
    };
}

async function fetchAll({ fetch = globalThis.fetch, now = new Date() } = {}) {
    if (!getImportStates().includes('TX')) return [];
    const today = now.toISOString().slice(0, 10);
    const until = new Date(now.getTime() + WINDOW_DAYS * 864e5).toISOString().slice(0, 10);
    const explicitCounties = String(process.env.IMPORT_COUNTIES || '').split(',').map(s => s.trim()).filter(Boolean);
    const where = [
        ...(explicitCounties.length ? [`county IN (${explicitCounties.map(q).join(',')})`] : []),
        `let_type_description IN (${LET_TYPES.map(q).join(',')})`,
        "project_status = 'Active'",
        "(letting_status_description IS NULL OR letting_status_description != 'Bids Entered/Verified')",
        `project_estimated_let_date >= ${q(today)}`,
        `project_estimated_let_date <= ${q(until)}`
    ].join(' AND ');
    const params = new URLSearchParams({ $where: where, $limit: '5000', $order: 'project_estimated_let_date' });
    const headers = { Accept: 'application/json' };
    if (process.env.SOCRATA_APP_TOKEN) headers['X-App-Token'] = process.env.SOCRATA_APP_TOKEN;
    const res = await fetch(`${RESOURCE}?${params}`, { headers, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`data.texas.gov responded ${res.status}`);
    const rows = await res.json();
    const seen = new Map();
    for (const r of rows) if (r.control_section_job_csj && !seen.has(r.control_section_job_csj)) seen.set(r.control_section_job_csj, map(r));
    return [...seen.values()];
}

// complete: each run returns every currently open Texas letting, so listings
// that drop out (bid, cancelled, rescheduled out of window) can be archived.
module.exports = { source: 'txdot', label: 'TxDOT Statewide (All Texas Counties)', fetchAll, map, centralToUtc, complete: true };
