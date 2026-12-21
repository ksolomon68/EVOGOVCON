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

async function snapshot(db) {
    const [rows] = await db.execute(`SELECT id,title,source,certifications,posted_by_name,naics_codes,due_date,due_time
        FROM opportunities WHERE listing_type='opportunity' AND ${openSql}
        ORDER BY due_date, due_time, id`);
    const now = Date.now();
    const items = rows.map(row=>listing(row,now));
    const upcoming = items.filter(item=>item.remaining && item.remaining !== 'Closed');
    return {
        total: items.length,
        distinct: new Set(items.flatMap(item=>item.codes)).size,
        closing: items.filter(item=>item.closing).length,
        next: upcoming.slice(0,3),
        rotation: upcoming.slice(3,12)
    };
}
module.exports = { listing, snapshot };
