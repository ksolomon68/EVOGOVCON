'use strict';

// Statewide State of New Jersey eProcurement open bid solicitations from the
// public NJSTART Open Bids bulletin (Division of Purchase & Property and
// participating state agencies):
// https://www.njstart.gov/bso/view/search/external/advancedSearchBid.xhtml?openBids=true

const { getImportStates } = require('./regions');
const { classifyText } = require('./categories');
const { localToUtc, stripHtml } = require('./tz');

const OPEN_BIDS_URL = 'https://www.njstart.gov/bso/view/search/external/advancedSearchBid.xhtml?openBids=true';

function parseRows(html) {
    const out = [];
    const seen = new Set();
    for (const tr of String(html || '').matchAll(/<tr\b[^>]*\bdata-ri=["']\d+["'][^>]*>([\s\S]*?)<\/tr>/gi)) {
        const rowHtml = tr[1];
        const tds = [];
        for (const td of rowHtml.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)) {
            if (/display\s*:\s*none/i.test(td[1])) continue;
            tds.push({ raw: td[2], text: stripHtml(td[2]) });
        }
        if (tds.length < 7) continue;

        const docId = tds[0].text;
        if (!docId || seen.has(docId)) continue;
        const hrefMatch = tds[0].raw.match(/href=["']([^"']+)["']/i);
        const relHref = hrefMatch ? stripHtml(hrefMatch[1]) : `/bso/external/bidDetail.sda?docId=${encodeURIComponent(docId)}&external=true`;
        const url = relHref.startsWith('http') ? relHref : `https://www.njstart.gov${relHref.startsWith('/') ? '' : '/'}${relHref}`;

        // Visible columns on NJSTART openBids grid:
        // [0] Bid Solicitation #, [1] Organization Name, [2] Contract #, [3] Buyer,
        // [4] Description, [5] Bid Opening Date (or Available Date / Opening Date), ...
        const agency = tds[1]?.text || 'State of New Jersey';
        const buyer = tds[3]?.text || '';
        const description = tds[4]?.text || '';
        // Pick the latest date cell on the row (Bid Opening Date follows Available Date)
        const dateCells = tds.slice(5).map(c => c.text).filter(t => /\d{1,2}\/\d{1,2}\/\d{4}/.test(t));
        const bidOpeningDate = dateCells[dateCells.length - 1] || '';
        const status = tds[tds.length - 1]?.text || 'Sent';
        if (!description) continue;

        seen.add(docId);
        out.push({ docId, agency, buyer, description, bidOpeningDate, status, url });
    }
    return out;
}

function map(row) {
    const due = localToUtc(row.bidOpeningDate, 'America/New_York', '14:00');
    const classified = classifyText(`${row.description} ${row.agency}`, 'New Jersey State Solicitation');
    const org = row.agency.includes('New Jersey') || row.agency.startsWith('NJ')
        ? row.agency
        : `NJ ${row.agency}`;

    const lines = [
        `State of New Jersey open bid solicitation issued by ${org} on NJSTART.`,
        `Bid Solicitation #: ${row.docId}${row.status ? ` · Status: ${row.status}` : ''}`,
        row.buyer ? `Procurement Buyer: ${row.buyer}` : '',
        `Scope: ${row.description}`,
        'Official RFP/bid attachments, Q&A addenda, NJ SBE/MWBE/VOB set-aside details, and electronic quote submission are on NJSTART.'
    ].filter(Boolean);

    return {
        id: `njstart-${row.docId}`.slice(0, 100),
        title: `${row.description} (${row.docId})`.slice(0, 255),
        scope_summary: lines.join('\n'),
        district: 'nj',
        district_name: 'New Jersey (Statewide), NJ',
        category: classified.category,
        category_name: classified.category_name,
        estimated_value: null,
        due_date: due.date,
        due_time: due.time,
        submission_method: 'NJSTART State eProcurement Portal (njstart.gov)',
        posted_by_name: org.slice(0, 255),
        requirements: 'NJ Business Registration Certificate (BRC) & NJSTART vendor account',
        certifications: null,
        naics_codes: JSON.stringify(classified.naics),
        external_url: row.url
    };
}

async function fetchAll({ fetch = globalThis.fetch } = {}) {
    if (!getImportStates().includes('NJ')) return [];
    const res = await fetch(OPEN_BIDS_URL, {
        headers: { 'User-Agent': 'EVOGOVCON-Procurement-Sync/1.0', Accept: 'text/html' },
        signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) throw new Error(`NJSTART responded ${res.status}`);
    const html = typeof res.text === 'function' ? await res.text() : '';
    return parseRows(html).map(map);
}

module.exports = { source: 'njstart', label: 'NJSTART Statewide (New Jersey eProcurement)', complete: true, fetchAll, parseRows, map };
