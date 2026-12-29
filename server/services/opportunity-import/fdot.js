'use strict';

// Statewide Florida Department of Transportation (FDOT) construction and
// highway/bridge letting advertisements across Florida counties, from the
// official FDOT Contracts Administration Letting & Project Information feed:
// https://www.fdot.gov/contracts/lettings/letting-project-info.shtm

const { getImportStates } = require('./regions');
const { classifyText } = require('./categories');
const { localToUtc, stripHtml } = require('./tz');

const LETTINGS_URL = 'https://www.fdot.gov/contracts/lettings/letting-project-info.shtm';

function parseRows(html) {
    const out = [];
    const seen = new Set();
    const src = String(html || '');

    // Split from each <a ... data-sf-role="toggleLink">Month DD, YYYY</a> up to the next toggleLink
    // so nested <div> tags inside table cells (e.g. <td><div>Resurfacing</div></td>) never truncate a letting table.
    const toggleMatches = [...src.matchAll(/<a\b[^>]*data-sf-role=["']toggleLink["'][^>]*>([\s\S]*?)<\/a>/gi)];
    for (let idx = 0; idx < toggleMatches.length; idx++) {
        const headingText = stripHtml(toggleMatches[idx][1]);
        const startPos = toggleMatches[idx].index + toggleMatches[idx][0].length;
        const endPos = idx + 1 < toggleMatches.length ? toggleMatches[idx + 1].index : src.length;
        const bodyHtml = src.slice(startPos, endPos);
        // FDOT Central Office lettings open at 10:30 AM Eastern time
        const due = localToUtc(headingText, 'America/New_York', '10:30');
        if (!due.date) continue;

        const advLinkMatch = bodyHtml.match(/<a\b[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>\s*30\s*Day\s*Advertisement\s*<\/a>/i);
        const advUrl = advLinkMatch ? stripHtml(advLinkMatch[1]) : '';

        for (const tbl of bodyHtml.matchAll(/<table\b[^>]*class=["'][^"']*k-table[^"']*["'][^>]*>([\s\S]*?)<\/table>/gi)) {
            for (const tr of tbl[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
                const tds = [...tr[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
                if (tds.length < 3) continue;
                const proposalId = stripHtml(tds[0][1]);
                if (!proposalId || /^proposal\s*id$/i.test(proposalId)) continue;

                const key = `${due.date}:${proposalId}`;
                if (seen.has(key)) continue;

                const pdfMatch = tds[0][1].match(/href=["'](https?:\/\/[^"']+)["']/i);
                const county = stripHtml(tds[1][1]);
                const workType = stripHtml(tds[2][1]) || 'Highway Construction';
                const addendum = tds[3] ? stripHtml(tds[3][1]) : '';

                seen.add(key);
                out.push({
                    proposalId,
                    lettingDateLabel: headingText,
                    due,
                    county,
                    workType,
                    addendum,
                    url: (pdfMatch && stripHtml(pdfMatch[1])) || advUrl || LETTINGS_URL
                });
            }
        }
    }
    return out;
}

function map(row) {
    const classified = classifyText(row.workType, 'FDOT Construction Letting');
    const naics = classified.naics.length ? classified.naics : ['237310'];
    const countyLabel = row.county ? `${row.county} County, FL` : 'Florida (Statewide), FL';

    const lines = [
        `Florida Department of Transportation (FDOT) construction letting for ${row.workType}${row.county ? ` in ${row.county} County, FL` : ''}.`,
        `Proposal ID: ${row.proposalId} · Letting Date: ${row.lettingDateLabel}`,
        row.addendum ? `Published Addenda: ${row.addendum}` : '',
        'Official Bid Solicitation Notice (BSN), bid items, work class prequalification breakouts, and Contract Proposal Processing (CPP) ordering are on FDOT.'
    ].filter(Boolean);

    return {
        id: `fdot-${row.due.date}-${row.proposalId}`.slice(0, 100),
        title: `FDOT Proposal ${row.proposalId}: ${row.workType}${row.county ? ` (${row.county} County)` : ''}`.slice(0, 255),
        scope_summary: lines.join('\n'),
        district: 'fl',
        district_name: countyLabel.slice(0, 100),
        category: classified.category,
        category_name: classified.category_name,
        estimated_value: null,
        due_date: row.due.date,
        due_time: row.due.time,
        submission_method: 'FDOT Bid Express / Contract Proposal Processing (CPP)',
        posted_by_name: 'Florida Department of Transportation (FDOT)',
        requirements: `FDOT Work Class: ${row.workType}`,
        certifications: 'FDOT DBE / FL MBE encouraged',
        naics_codes: JSON.stringify(naics),
        external_url: row.url
    };
}

async function fetchAll({ fetch = globalThis.fetch } = {}) {
    if (!getImportStates().includes('FL')) return [];
    const res = await fetch(LETTINGS_URL, {
        headers: { 'User-Agent': 'EVOGOVCON-Procurement-Sync/1.0', Accept: 'text/html' },
        signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) throw new Error(`FDOT lettings page responded ${res.status}`);
    const html = typeof res.text === 'function' ? await res.text() : '';
    return parseRows(html).map(map);
}

module.exports = { source: 'fdot', label: 'FDOT Statewide (Florida DOT Lettings)', complete: true, fetchAll, parseRows, map };
