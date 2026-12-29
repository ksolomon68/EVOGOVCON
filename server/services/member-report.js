'use strict';

const { codes, memberCodes } = require('./naics-matching');
const { inState } = require('./work-location');
const { openSql } = require('./opportunity-lifecycle');
const { listing, deadlineMs } = require('./live-board');

const week = 7 * 86400000;

function leaders(rows, field) {
    const counts = new Map();
    for (const row of rows) {
        const name = row[field]?.trim();
        if (name) counts.set(name, (counts.get(name) || 0) + 1);
    }
    return [...counts].sort(([a,x],[b,y]) => y-x || a.localeCompare(b)).slice(0,5);
}

function summarize(rows, profile, states, query = {}, now = Date.now()) {
    const personal = query.scope !== 'market' && profile.length > 0;
    const offered = new Set(profile);
    const market = rows.filter(row => !states.length || states.some(state => inState(row,state)))
        .map(row => {
            const due = deadlineMs(row);
            const added = Number(row.added_ms);
            return {
                ...row, due: Number.isFinite(due) ? due : Infinity,
                recent: added > now-week && added <= now,
                closing: due >= now && due <= now+week,
                matched: codes(row.naics_codes).filter(code => offered.has(code))
            };
        });
    const matches = market.filter(row => row.matched.length);
    const selected = personal ? matches : market;
    const recent = selected.filter(row => row.recent);
    const closing = selected.filter(row => row.closing);
    const filter = ['recent','closing'].includes(query.filter) ? query.filter : 'all';
    const list = filter === 'closing' ? closing : filter === 'recent' ? recent : selected;
    list.sort((a,b) => (filter === 'recent' ? b.added_ms-a.added_ms : 0) ||
        a.due-b.due || b.matched.length-a.matched.length || String(a.id).localeCompare(String(b.id)));
    const pages = Math.max(1,Math.ceil(list.length/10));
    const page = Math.min(pages,Math.max(1,parseInt(query.page,10)||1));
    return {
        profile, states, personal, filter, pages, page,
        date: new Date(now).toLocaleDateString('en-US',{dateStyle:'long',timeZone:'UTC'}),
        market: market.length, matches: matches.length, total: selected.length,
        recent: recent.length, closing: closing.length, count: list.length,
        buyers: leaders(selected,'posted_by_name'), trades: leaders(selected,'category_name'),
        items: list.slice(10*(page-1),10*page).map(row => listing(row,now))
    };
}

async function load(db, user, account, query) {
    const prime = user.type === 'prime';
    const profile = prime ? codes(account.naics_codes) : await memberCodes(db,user.type,user.id);
    const [prefs] = prime ? [[]] : await db.execute(
        'SELECT states FROM work_preferences WHERE member_type=? AND member_id=?',[user.type,user.id]);
    const states = (prefs[0]?.states || '').split(',').filter(Boolean);
    const [rows] = await db.execute(`SELECT id,title,source,posted_by_name,category_name,district,district_name,
        due_date,due_time,naics_codes,UNIX_TIMESTAMP(posted_date)*1000 AS added_ms
        FROM opportunities WHERE ${openSql} AND listing_type=?
        AND NOT (COALESCE(posted_by_type,'')=? AND COALESCE(posted_by,0)=?)`,
        [user.type === 'worker' ? 'job' : 'opportunity',user.type,user.id]);
    return summarize(rows,profile,states,query);
}

module.exports = { load, summarize };
