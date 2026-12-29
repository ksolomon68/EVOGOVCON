'use strict';

// Statewide California Department of Transportation (Caltrans) advertised
// construction projects across all 12 California districts, from the official
// Caltrans Contracting Opportunities Portal (CCOP):
// https://ccop.dot.ca.gov/allProjects

const { getImportStates } = require('./regions');
const { classifyText } = require('./categories');
const { localToUtc, stripHtml } = require('./tz');

const URL_ALL = 'https://ccop.dot.ca.gov/allProjects';

function parseRows(html) {
    const out = [];
    const tbodyMatch = String(html || '').match(/<table[^>]*id=["']projectsTable["'][\s\S]*?<tbody>([\s\S]*?)<\/tbody>/i);
    const body = tbodyMatch ? tbodyMatch[1] : String(html || '');

    for (const tr of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const rowHtml = tr[1];
        const cells = {};
        let href = '';
        for (const td of rowHtml.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)) {
            const attrs = td[1];
            const inner = td[2];
            const labelMatch = attrs.match(/data-label=["']([^"']+)["']/i);
            const key = labelMatch ? labelMatch[1].trim().toLowerCase() : '';
            if (!href) {
                const linkMatch = inner.match(/href=["'](https?:\/\/[^"']+)["']/i);
                if (linkMatch) href = stripHtml(linkMatch[1]);
            }
            if (key) cells[key] = stripHtml(inner);
        }
        const projectId = cells['project id'];
        const projectTitle = cells['project title'] || cells['title'];
        const bidDate = cells['bid date'];
        const status = cells['status'] || 'Advertised';
        if (!projectId || !projectTitle) continue;
        if (/closed|awarded|cancelled|canceled/i.test(status)) continue;

        out.push({
            projectId,
            title: projectTitle,
            county: cells['county'] || '',
            license: cells['license'] || '',
            advertiseDate: cells['advertise date'] || '',
            bidDate,
            status,
            url: href || `https://cdotprod.service-now.com/cc?id=cc_advertisement_details&ad_id=${encodeURIComponent(projectId)}&active=true`
        });
    }
    return out;
}

function map(row) {
    // Caltrans construction bids open at 2:00 PM Pacific time.
    const due = localToUtc(row.bidDate, 'America/Los_Angeles', '14:00');
    const districtPrefix = row.projectId.split('-')[0];
    const classified = classifyText(`${row.title} ${row.license}`, 'Caltrans Construction Letting');
    const naics = classified.naics.length ? classified.naics : ['237310'];
    const countyLabel = row.county ? `${row.county} County, CA` : 'California (Statewide), CA';

    const lines = [
        row.title,
        `Caltrans Project ID: ${row.projectId}${districtPrefix ? ` (District ${districtPrefix})` : ''}`,
        row.license ? `Required California CSLB Contractor License(s): ${row.license}` : '',
        row.advertiseDate ? `Advertised: ${row.advertiseDate} · Status: ${row.status}` : '',
        'Official plans, bid book, DVBE/SBE participation goals, and electronic bidding details are published on the Caltrans Contractors Corner.'
    ].filter(Boolean);

    return {
        id: `caltrans-${row.projectId}`.slice(0, 100),
        title: `Caltrans ${row.projectId}: ${row.title}`.slice(0, 255),
        scope_summary: lines.join('\n'),
        district: 'ca',
        district_name: countyLabel.slice(0, 100),
        category: classified.category,
        category_name: classified.category_name,
        estimated_value: null,
        due_date: due.date,
        due_time: due.time,
        submission_method: 'Caltrans Contractors Corner / Electronic Bidding',
        posted_by_name: `Caltrans${districtPrefix ? ` District ${districtPrefix}` : ''}`,
        requirements: row.license ? `California Contractor License: ${row.license}` : null,
        certifications: 'CA SB / DVBE / DBE encouraged',
        naics_codes: JSON.stringify(naics),
        external_url: row.url
    };
}

async function fetchAll({ fetch = globalThis.fetch } = {}) {
    if (!getImportStates().includes('CA')) return [];
    const res = await fetch(URL_ALL, {
        headers: { 'User-Agent': 'EVOGOVCON-Procurement-Sync/1.0', Accept: 'text/html' },
        signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) throw new Error(`Caltrans CCOP responded ${res.status}`);
    const html = typeof res.text === 'function' ? await res.text() : '';
    return parseRows(html).map(map);
}

module.exports = { source: 'caltrans', label: 'Caltrans Statewide (California DOT)', complete: true, fetchAll, parseRows, map };
