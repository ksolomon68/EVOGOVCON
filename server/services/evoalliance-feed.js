'use strict';

// Pushes open EVOGOVCON opportunities to the EVOALLIANCE Business Opportunity
// Center, where Alliance members find teaming partners for them.
//
// Wire format (signed JSON, upsert by id, withdraw) is defined by EVOALLIANCE:
// docs/EVOGOVCON_FEED.md in the evoalliance repository.
//
// Only changed opportunities are sent: a hash of each item's payload is kept in
// evoalliance_feed_state. Opportunities that close, are archived or are
// unpublished are withdrawn. Off unless EVOALLIANCE_FEED_URL and
// EVOALLIANCE_FEED_SECRET are set.

const crypto = require('crypto');
const { openSql } = require('./opportunity-lifecycle');

const BATCH = 100;
const ID_PATTERN = /^[A-Za-z0-9._:\-/]+$/;

/**
 * Why the feed is off, or null when it is configured. Never includes the
 * secret itself, so it is safe to log.
 */
function configProblem() {
    const url = String(process.env.EVOALLIANCE_FEED_URL || '').trim();
    const secret = String(process.env.EVOALLIANCE_FEED_SECRET || '').trim();
    const missing = [!url && 'EVOALLIANCE_FEED_URL', !secret && 'EVOALLIANCE_FEED_SECRET'].filter(Boolean);
    if (missing.length) return `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not set`;
    let parsed;
    try { parsed = new URL(url); } catch { parsed = null; }
    if (!parsed || !/^https?:$/.test(parsed.protocol)) return 'EVOALLIANCE_FEED_URL is not a valid http(s) URL';
    if (secret.length < 32) return `EVOALLIANCE_FEED_SECRET is too short (${secret.length} characters; at least 32 required)`;
    return null;
}

function config() {
    if (configProblem()) return null;
    const url = String(process.env.EVOALLIANCE_FEED_URL).trim();
    return { url, secret: String(process.env.EVOALLIANCE_FEED_SECRET).trim(), allianceOrigin: new URL(url).origin };
}

async function migrate(db) {
    await db.execute(`CREATE TABLE IF NOT EXISTS evoalliance_feed_state (
        opportunity_id VARCHAR(100) NOT NULL PRIMARY KEY,
        feed_id VARCHAR(191) NOT NULL,
        payload_hash CHAR(64) NULL,
        alliance_opportunity_id VARCHAR(36) NULL,
        withdrawn TINYINT NOT NULL DEFAULT 0,
        synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await db.execute(`CREATE TABLE IF NOT EXISTS evoalliance_feed_runs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        ok TINYINT NOT NULL DEFAULT 0,
        sent INT NOT NULL DEFAULT 0, created INT NOT NULL DEFAULT 0, updated INT NOT NULL DEFAULT 0,
        withdrawn INT NOT NULL DEFAULT 0, rejected INT NOT NULL DEFAULT 0,
        error VARCHAR(500) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
}

function feedId(id) {
    const s = String(id);
    return s.length <= 191 && ID_PATTERN.test(s) ? s : `h-${crypto.createHash('sha256').update(s).digest('hex').slice(0, 40)}`;
}

function clip(value, max) {
    const s = value == null ? '' : String(value).trim();
    return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function parseList(raw) {
    if (Array.isArray(raw)) return raw.map(String);
    if (typeof raw !== 'string' || !raw.trim()) return [];
    if (raw.trim().startsWith('[')) {
        try { const v = JSON.parse(raw); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
    }
    return raw.split(/[,;\n]/);
}

function category(opp) {
    if (opp.posted_by_type === 'prime') return 'rfq';
    if (opp.posted_by_type === 'business') return 'subcontracting';
    return 'gov_contract';
}

function deadline(opp) {
    const date = String(opp.due_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
    const time = String(opp.due_time || '').slice(0, 5);
    // EVOGOVCON stores deadlines in UTC.
    return /^\d{2}:\d{2}$/.test(time) ? `${date}T${time}:00Z` : date;
}

/** Maps an EVOGOVCON opportunity row to an EVOALLIANCE feed item. */
function toFeedItem(opp, baseUrl) {
    const title = clip(opp.title, 255) || 'Government opportunity';
    let summary = clip(opp.scope_summary, 5000);
    if (summary.length < 15) summary = clip(`${title}${opp.district_name ? ` — ${opp.district_name}` : ''}. Posted on EVOGOVCON.`, 5000);

    const item = {
        id: feedId(opp.id),
        title,
        summary,
        category: category(opp),
        naics_codes: [...new Set(parseList(opp.naics_codes).map(c => c.trim()).filter(c => /^\d{2,6}$/.test(c)))].slice(0, 50),
        set_asides: [...new Set(parseList(opp.certifications).map(c => clip(c, 120)).filter(Boolean))].slice(0, 50),
    };
    const agency = clip(opp.posted_by_name, 255);
    if (agency) item.agency = agency;
    const location = clip(opp.district_name, 255);
    if (location) item.location = location;
    const value = clip(opp.estimated_value, 100);
    if (value) item.estimated_value_band = value;
    const requirements = clip(opp.requirements, 5000);
    if (requirements) item.requirements = requirements;
    const due = deadline(opp);
    if (due) item.response_deadline = due;
    if (/^https:\/\//i.test(baseUrl || '')) item.url = `${baseUrl.replace(/\/$/, '')}/opportunities/${encodeURIComponent(opp.id)}`;
    return item;
}

function hashItem(item) {
    return crypto.createHash('sha256').update(JSON.stringify(item)).digest('hex');
}

function sign(secret, timestamp, body) {
    return `sha256=${crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

async function post(cfg, items, fetchImpl) {
    const body = JSON.stringify({ opportunities: items });
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await fetchImpl(cfg.url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-EVOGOVCON-Timestamp': ts,
            'X-EVOGOVCON-Signature': sign(cfg.secret, ts, body),
        },
        body,
        signal: AbortSignal.timeout(30000),
    });
    let json = null;
    try { json = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok) throw new Error(`EVOALLIANCE responded ${res.status}${json?.error ? `: ${json.error}` : ''}`);
    if (!Array.isArray(json?.results)) throw new Error('EVOALLIANCE response had no results.');
    return json.results;
}

let running = false;

/**
 * One sync pass. Returns a summary; never throws (errors are recorded in
 * evoalliance_feed_runs). `fetchImpl` is injectable for tests.
 */
async function syncAll(db, { fetchImpl = globalThis.fetch, baseUrl } = {}) {
    const cfg = config();
    if (!cfg) return { skipped: true };
    if (running) return { skipped: true, reason: 'already running' };
    running = true;
    const run = { ok: false, sent: 0, created: 0, updated: 0, withdrawn: 0, rejected: 0, error: null };
    try {
        baseUrl = baseUrl ?? require('../agency.config').baseUrl;
        const [open] = await db.execute(`SELECT * FROM opportunities WHERE ${openSql} AND listing_type = 'opportunity'`);
        const [stateRows] = await db.execute('SELECT * FROM evoalliance_feed_state');
        const state = new Map(stateRows.map(r => [String(r.opportunity_id), r]));
        const openIds = new Set(open.map(o => String(o.id)));

        const queue = [];
        for (const opp of open) {
            const item = toFeedItem(opp, baseUrl);
            const hash = hashItem(item);
            const prev = state.get(String(opp.id));
            if (!prev || prev.withdrawn || prev.payload_hash !== hash) queue.push({ oppId: String(opp.id), item, hash });
        }
        for (const [oppId, prev] of state) {
            if (!prev.withdrawn && !openIds.has(oppId)) queue.push({ oppId, item: { id: prev.feed_id, action: 'withdraw' } });
        }

        for (let i = 0; i < queue.length; i += BATCH) {
            const batch = queue.slice(i, i + BATCH);
            const results = await post(cfg, batch.map(q => q.item), fetchImpl);
            run.sent += batch.length;
            for (let j = 0; j < batch.length; j++) {
                const q = batch[j];
                const r = results[j] || {};
                if (r.error || !r.outcome) {
                    run.rejected++;
                    console.error(`EVOALLIANCE feed rejected ${q.oppId}: ${r.error || 'no result'}`);
                    continue;
                }
                if (q.item.action === 'withdraw') {
                    if (r.outcome === 'withdrawn') run.withdrawn++;
                    await db.execute('UPDATE evoalliance_feed_state SET withdrawn = 1, payload_hash = NULL WHERE opportunity_id = ?', [q.oppId]);
                } else {
                    if (r.outcome === 'created') run.created++;
                    else if (r.outcome === 'updated') run.updated++;
                    await db.execute(`INSERT INTO evoalliance_feed_state (opportunity_id, feed_id, payload_hash, alliance_opportunity_id, withdrawn)
                        VALUES (?, ?, ?, ?, 0)
                        ON DUPLICATE KEY UPDATE feed_id = VALUES(feed_id), payload_hash = VALUES(payload_hash),
                            alliance_opportunity_id = COALESCE(VALUES(alliance_opportunity_id), alliance_opportunity_id), withdrawn = 0`,
                    [q.oppId, q.item.id, q.hash, r.opportunity_id || null]);
                }
            }
        }
        run.ok = true;
    } catch (err) {
        run.error = String(err.message || err).slice(0, 500);
    } finally {
        running = false;
    }
    try {
        await db.execute('INSERT INTO evoalliance_feed_runs (ok, sent, created, updated, withdrawn, rejected, error) VALUES (?,?,?,?,?,?,?)',
            [run.ok ? 1 : 0, run.sent, run.created, run.updated, run.withdrawn, run.rejected, run.error]);
    } catch { /* table missing: migrate() not run */ }
    console.log(`EVOALLIANCE feed: ${run.ok ? `${run.sent} sent, ${run.created} new, ${run.updated} updated, ${run.withdrawn} withdrawn, ${run.rejected} rejected` : `FAILED – ${run.error}`}`);
    return run;
}

// Runs two minutes after startup, then every EVOALLIANCE_FEED_MINUTES (default 60).
function schedule(db) {
    const problem = configProblem();
    if (problem) {
        console.log(`EVOALLIANCE feed: OFF – ${problem}. Set both in the app's environment variables and restart.`);
        return false;
    }
    const cfg = config();
    const minutes = Math.max(5, Number(process.env.EVOALLIANCE_FEED_MINUTES || 60));
    console.log(`EVOALLIANCE feed: ON – sending to ${cfg.url}; first sync in 2 minutes, then every ${minutes} minutes.`);
    const leader = require('./scheduler-leader');
    const tick = () => leader.isLeader() && syncAll(db).catch(err => console.error('EVOALLIANCE feed error:', err));
    setTimeout(tick, 2 * 60 * 1000).unref();
    setInterval(tick, minutes * 60 * 1000).unref();
    return true;
}

/** Link to this opportunity's teaming-partner panel on EVOALLIANCE, if it has been synced. */
async function allianceTeamingUrl(db, opportunityId) {
    const cfg = config();
    if (!cfg) return null;
    try {
        const [rows] = await db.execute('SELECT alliance_opportunity_id FROM evoalliance_feed_state WHERE opportunity_id = ? AND withdrawn = 0', [String(opportunityId)]);
        const id = rows[0]?.alliance_opportunity_id;
        return id ? `${cfg.allianceOrigin}/portal/opportunities?team=${encodeURIComponent(id)}#teaming` : null;
    } catch {
        return null;
    }
}

module.exports = { migrate, syncAll, schedule, toFeedItem, sign, feedId, allianceTeamingUrl, config, configProblem };
