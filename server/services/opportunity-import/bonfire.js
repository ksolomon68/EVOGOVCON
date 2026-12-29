'use strict';

// Public regional, county, municipal, and transit agency eProcurement feeds
// across Texas, California, New York, New Jersey, and Florida via the public
// Bonfire Open Opportunities JSON endpoint (no key or login required).

const { getImportStates } = require('./regions');
const { classifyText } = require('./categories');
const { utcPartsDirect } = require('./tz');

const PORTALS = [
    // New York & New Jersey bi-state + county/state authorities
    { sub: 'panynj', name: 'Port Authority of NY & NJ', state: 'NY', states: ['NY', 'NJ'], location: 'New York / New Jersey Metro, NY · NJ', biStateNj: true },
    { sub: 'co-bergen-nj', name: 'County of Bergen & NJ Co-op', state: 'NJ', states: ['NJ'], location: 'Bergen County, NJ' },
    { sub: 'njhmfa', name: 'NJ Housing & Mortgage Finance Agency', state: 'NJ', states: ['NJ'], location: 'Trenton, NJ' },
    { sub: 'suffolkcountyny', name: 'Suffolk County Purchasing', state: 'NY', states: ['NY'], location: 'Suffolk County, NY' },
    { sub: 'centro', name: 'Central NY Regional Transportation Authority', state: 'NY', states: ['NY'], location: 'Syracuse, NY' },
    // Florida municipal & county procurement portals
    { sub: 'marionfl', name: 'Marion County Procurement Services', state: 'FL', states: ['FL'], location: 'Marion County, FL' },
    { sub: 'palmbayflorida', name: 'City of Palm Bay Procurement', state: 'FL', states: ['FL'], location: 'Palm Bay, FL' },
    { sub: 'palmcoastgov', name: 'City of Palm Coast Purchasing', state: 'FL', states: ['FL'], location: 'Palm Coast, FL' },
    { sub: 'suwanneecountyfl', name: 'Suwannee County Board of County Commissioners', state: 'FL', states: ['FL'], location: 'Suwannee County, FL' },
    // California county procurement portal
    { sub: 'ventura', name: 'County of Ventura Procurement', state: 'CA', states: ['CA'], location: 'Ventura County, CA' },
    // Texas state professional/goods & major metro municipal/county portals
    { sub: 'txdot', name: 'TxDOT Procurement (Goods & Professional Services)', state: 'TX', states: ['TX'], location: 'Texas (Statewide), TX' },
    { sub: 'harriscountytx', name: 'Harris County Purchasing (Houston Metro)', state: 'TX', states: ['TX'], location: 'Houston / Harris County, TX' },
    { sub: 'dallascityhall', name: 'City of Dallas Office of Procurement Services', state: 'TX', states: ['TX'], location: 'Dallas, TX' },
    { sub: 'fortworthtexas', name: 'City of Fort Worth Purchasing', state: 'TX', states: ['TX'], location: 'Fort Worth, TX' }
];

function inferPortalState(portal, projectName) {
    if (portal.biStateNj && /\b(?:New\s+Jersey|\bNJ\b|Newark|EWR|Teterboro|TEB|Port\s+Elizabeth|Jersey\s+City|Hoboken|Bayonne|Harrison)\b/i.test(projectName)) {
        return 'NJ';
    }
    return portal.state;
}

function mapProject(portal, proj, departments) {
    const title = String(proj.ProjectName || `Solicitation ${proj.ReferenceID || proj.ProjectID}`).trim();
    const stateCode = inferPortalState(portal, title);
    // Bonfire DateClose ("YYYY-MM-DD HH:MM:SS") is already in UTC.
    const due = utcPartsDirect(proj.DateClose);
    const deptName = departments.get(String(proj.DepartmentID || '')) || '';
    const classified = classifyText(`${title} ${deptName}`, 'Regional & Municipal Solicitation');
    const agencyLabel = deptName && !portal.name.toLowerCase().includes(deptName.toLowerCase())
        ? `${portal.name} – ${deptName}`
        : portal.name;
    const url = `https://${portal.sub}.bonfirehub.com/opportunities/${encodeURIComponent(proj.ProjectID)}`;

    const lines = [
        `Open public solicitation posted by ${agencyLabel}.`,
        proj.ReferenceID ? `Solicitation / Reference #: ${proj.ReferenceID}` : '',
        `Project: ${title}`,
        'Official bid documents, Q&A addenda, and electronic proposal submission are hosted on the agency Bonfire procurement portal.'
    ].filter(Boolean);

    return {
        id: `bonfire-${portal.sub}-${proj.ProjectID}`.slice(0, 100),
        title: title.slice(0, 255),
        scope_summary: lines.join('\n'),
        district: stateCode.toLowerCase(),
        district_name: portal.location,
        category: classified.category,
        category_name: classified.category_name,
        estimated_value: null,
        due_date: due.date,
        due_time: due.time,
        submission_method: `${portal.name} Portal (${portal.sub}.bonfirehub.com)`,
        posted_by_name: agencyLabel.slice(0, 255),
        requirements: proj.ReferenceID ? `Reference ID: ${proj.ReferenceID}` : null,
        certifications: null,
        naics_codes: JSON.stringify(classified.naics),
        external_url: url
    };
}

async function fetchPortal(portal, fetchFn) {
    const url = `https://${portal.sub}.bonfirehub.com/PublicPortal/getOpenPublicOpportunitiesSectionData`;
    const res = await fetchFn(url, {
        headers: { 'User-Agent': 'EVOGOVCON-Procurement-Sync/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(20000)
    });
    if (!res.ok) throw new Error(`${portal.sub}.bonfirehub.com responded ${res.status}`);
    const body = await res.json();
    const projectsObj = body?.payload?.projects;
    if (!projectsObj || typeof projectsObj !== 'object') return [];

    const departments = new Map();
    const rawDepts = body?.payload?.departments;
    if (Array.isArray(rawDepts)) {
        for (const d of rawDepts) {
            if (d && d.DepartmentID && d.DepartmentName) departments.set(String(d.DepartmentID), String(d.DepartmentName).trim());
        }
    } else if (rawDepts && typeof rawDepts === 'object') {
        for (const [k, d] of Object.entries(rawDepts)) {
            const name = typeof d === 'string' ? d : d?.DepartmentName;
            if (name) departments.set(String(d?.DepartmentID || k), String(name).trim());
        }
    }

    const items = [];
    for (const proj of Object.values(projectsObj)) {
        if (!proj || !proj.ProjectID || !proj.ProjectName) continue;
        if (/^business\s+resources\s*[-–:]\s*doing\s+business\s+with\b/i.test(String(proj.ProjectName).trim())) continue;
        items.push(mapProject(portal, proj, departments));
    }
    return items;
}

async function fetchAll({ fetch = globalThis.fetch } = {}) {
    const enabledStates = new Set(getImportStates());
    const activePortals = PORTALS.filter(p => p.states.some(st => enabledStates.has(st)));
    if (!activePortals.length) return [];

    const settled = await Promise.allSettled(activePortals.map(p => fetchPortal(p, fetch)));
    const out = [];
    const errors = [];
    for (let i = 0; i < settled.length; i++) {
        const r = settled[i];
        if (r.status === 'fulfilled') out.push(...r.value);
        else errors.push(`${activePortals[i].sub}: ${r.reason?.message || r.reason}`);
    }
    if (!out.length && errors.length === activePortals.length) {
        throw new Error(`Bonfire portals failed (${errors.slice(0, 3).join('; ')})`);
    }
    return out;
}

module.exports = {
    source: 'bonfire',
    label: 'Municipal & Regional Portals (TX · CA · NY · NJ · FL)',
    // Individual municipal portals can time out transiently; expired rows close automatically via due_date.
    complete: false,
    PORTALS,
    fetchAll,
    mapProject
};
