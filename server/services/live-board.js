'use strict';
const { openSql } = require('./opportunity-lifecycle');
const { codes } = require('./naics-matching');
const day = 86400000;

const agencyZones = {
    txdot: 'America/Chicago', caltrans: 'America/Los_Angeles', laramp: 'America/Los_Angeles',
    nyccrol: 'America/New_York', njstart: 'America/New_York', fdot: 'America/New_York'
};
function deadlineMs(row) {
    const date = String(row.due_date || '').slice(0,10);
    const time = String(row.due_time || '').slice(0,5);
    return Date.parse(date + 'T' + (time || '23:59') + ':59.999Z');
}
// Some feeds store certifications as a JSON list, so an empty one reads "[]".
function certificationText(value) {
    const text = Array.isArray(value) ? JSON.stringify(value) : String(value || '').trim();
    if (!text.startsWith('[')) return text;
    try { return JSON.parse(text).filter(Boolean).join(', '); } catch { return text; }
}

function listing(row, now = Date.now()) {
    const deadline = deadlineMs(row);
    const dated = Number.isFinite(deadline);
    const timed = dated && !!row.due_time;
    const timeZone = timed && agencyZones[row.source] || 'UTC';
    const calendar = new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone});
    const days = dated ? (Date.parse(calendar.format(deadline)) - Date.parse(calendar.format(now))) / day : null;
    const options = {month:'short',day:'numeric',year:'numeric',timeZone};
    if (timed) Object.assign(options,{hour:'numeric',minute:'2-digit',timeZoneName:'short'});
    return {
        ...row, codes: codes(row.naics_codes), certifications: certificationText(row.certifications),
        closing: dated && deadline >= now && deadline <= now + 7*day,
        instant: timed ? new Date(deadline - 59999).toISOString() : '',
        when: dated ? new Intl.DateTimeFormat('en-US',options).format(deadline) : 'Deadline not listed',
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
        ORDER BY due_date, COALESCE(NULLIF(due_time,''),'23:59'), id`);
    const now = Date.now();
    const distinctCodes = new Set();
    let closingCount = 0;
    const upcomingRows = [];
    for (const row of rows) {
        for (const c of codes(row.naics_codes)) distinctCodes.add(c);
        const deadline = deadlineMs(row);
        if (!Number.isFinite(deadline) || deadline < now) continue;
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
module.exports = { deadlineMs, listing, snapshot, invalidate };
