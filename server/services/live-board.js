'use strict';
const { openSql } = require('./opportunity-lifecycle');
const { codes } = require('./naics-matching');
const day = 86400000;

function listing(row, now = Date.now()) {
    const date = String(row.due_date || '').slice(0,10);
    const time = String(row.due_time || '').slice(0,5);
    const deadline = Date.parse(date + 'T' + (time || '23:59') + ':59.999Z');
    const dated = !!date && Number.isFinite(deadline);
    const days = dated ? Math.floor(deadline/day) - Math.floor(now/day) : null;
    return {
        ...row, codes: codes(row.naics_codes),
        closing: dated && deadline >= now && deadline <= now + 7*day,
        when: dated ? new Date(deadline).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}) + (time ? ' · '+time+' UTC' : '') : 'Deadline not listed',
        remaining: !dated ? '' : deadline < now ? 'Closed' : days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow' : days+' days left'
    };
}

const SNAPSHOT_TTL_MS = 60 * 1000;
let snapshotCache = new WeakMap();

function invalidate() {
    snapshotCache = new WeakMap();
}

async function snapshot(db) {
    if (db && typeof db === 'object') {
        const cached = snapshotCache.get(db);
        if (cached && cached.expiresAt > Date.now()) return cached.value;
    }
    const [rows] = await db.execute(`SELECT id,title,source,certifications,posted_by_name,naics_codes,due_date,due_time
        FROM opportunities WHERE listing_type='opportunity' AND ${openSql}
        ORDER BY due_date, due_time, id`);
    const now = Date.now();
    const distinctCodes = new Set();
    let closingCount = 0;
    const upcomingRows = [];
    for (const row of rows) {
        for (const c of codes(row.naics_codes)) distinctCodes.add(c);
        const date = String(row.due_date || '').slice(0, 10);
        const time = String(row.due_time || '').slice(0, 5);
        const deadline = Date.parse(date + 'T' + (time || '23:59') + ':59.999Z');
        const dated = !!date && Number.isFinite(deadline);
        if (!dated || deadline < now) continue;
        if (deadline <= now + 7 * day) closingCount++;
        if (upcomingRows.length < 12) upcomingRows.push(row);
    }
    // Only format Intl locale dates on the 12 displayed items instead of every row.
    const upcoming = upcomingRows.map(row => listing(row, now));
    const value = {
        total: rows.length,
        distinct: distinctCodes.size,
        closing: closingCount,
        next: upcoming.slice(0, 3),
        rotation: upcoming.slice(3, 12)
    };
    if (db && typeof db === 'object') {
        snapshotCache.set(db, { value, expiresAt: Date.now() + SNAPSHOT_TTL_MS });
    }
    return value;
}
module.exports = { listing, snapshot, invalidate };
