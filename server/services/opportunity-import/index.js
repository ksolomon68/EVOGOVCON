'use strict';

// Imports federal, state and local notices into the opportunities table. Imported rows
// have posted_by_type='external', a `source`, and an `external_url` pointing
// at the official posting; deadlines are stored in UTC like every other
// opportunity, so search, NAICS matching and automatic archiving treat them
// the same way.

const SOURCES = [
    require('./samgov'),
    require('./txdot'),
    require('./caltrans'),
    require('./laramp'),
    require('./nyccrol'),
    require('./njstart'),
    require('./fdot'),
    require('./bonfire')
];

async function hasColumn(db, column) {
    const [rows] = await db.execute("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'opportunities' AND COLUMN_NAME = ?", [column]);
    return rows.length > 0;
}

async function migrate(db) {
    if (!await hasColumn(db, 'source')) await db.execute('ALTER TABLE opportunities ADD COLUMN source VARCHAR(30) NULL');
    if (!await hasColumn(db, 'external_url')) await db.execute('ALTER TABLE opportunities ADD COLUMN external_url VARCHAR(500) NULL');
    if (!await hasColumn(db, 'source_archived')) await db.execute('ALTER TABLE opportunities ADD COLUMN source_archived TINYINT NOT NULL DEFAULT 0');
    await db.execute(`CREATE TABLE IF NOT EXISTS opportunity_import_runs (
        id INT AUTO_INCREMENT PRIMARY KEY, source VARCHAR(30) NOT NULL,
        started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, ok TINYINT NOT NULL DEFAULT 0,
        fetched INT NOT NULL DEFAULT 0, created INT NOT NULL DEFAULT 0, updated INT NOT NULL DEFAULT 0,
        archived INT NOT NULL DEFAULT 0, error VARCHAR(500) NULL, KEY source_started (source, started_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
}

const FIELDS = ['title', 'scope_summary', 'district', 'district_name', 'category', 'category_name', 'estimated_value',
    'due_date', 'due_time', 'submission_method', 'posted_by_name', 'requirements', 'certifications', 'naics_codes', 'external_url'];

async function save(db, source, items) {
    let created = 0, updated = 0;
    for (const item of items) {
        const [existing] = await db.execute('SELECT id, source, status, source_archived FROM opportunities WHERE id = ?', [item.id]);
        if (item.external_url && !/^https:\/\//i.test(item.external_url)) item.external_url = null;
        const values = FIELDS.map(f => item[f] ?? null);
        if (!existing.length) {
            await db.execute(`INSERT INTO opportunities (id, ${FIELDS.join(', ')}, status, posted_by, posted_by_type, listing_type, source)
                VALUES (?, ${FIELDS.map(() => '?').join(', ')}, 'published', NULL, 'external', 'opportunity', ?)`, [item.id, ...values, source]);
            created++;
        } else if (existing[0].source === source) {
            // Refresh the details; re-open it only if this importer archived it,
            // never if an admin archived or unpublished it.
            await db.execute(`UPDATE opportunities SET ${FIELDS.map(f => `${f} = ?`).join(', ')},
                status = IF(source_archived = 1, 'published', status), source_archived = 0 WHERE id = ?`, [...values, item.id]);
            updated++;
        }
    }
    return { created, updated };
}

async function archiveMissing(db, source, seenIds) {
    const [rows] = await db.execute("SELECT id FROM opportunities WHERE source = ? AND status = 'published'", [source]);
    const seen = new Set(seenIds);
    let archived = 0;
    for (const { id } of rows) {
        if (seen.has(id)) continue;
        await db.execute("UPDATE opportunities SET status = 'archived', source_archived = 1 WHERE id = ? AND status = 'published'", [id]);
        archived++;
    }
    return archived;
}

async function runSource(db, src, opts) {
    const result = { source: src.source, ok: false, fetched: 0, created: 0, updated: 0, archived: 0, error: null };
    try {
        // Skip anything whose deadline has already passed.
        const nowIso = (opts.now || new Date()).toISOString().slice(0, 16).replace('T', ' ');
        const batch = await src.fetchAll(opts);
        const items = (Array.isArray(batch) ? batch : batch.items).filter(i => !i.due_date || `${i.due_date} ${i.due_time || '23:59'}` >= nowIso);
        result.fetched = items.length;
        Object.assign(result, await save(db, src.source, items));
        if (batch.error) throw new Error(batch.error);
        if (src.complete) result.archived = await archiveMissing(db, src.source, items.map(i => i.id));
        result.ok = true;
    } catch (err) {
        result.error = String(err.message || err).slice(0, 500);
    }
    await db.execute('INSERT INTO opportunity_import_runs (source, ok, fetched, created, updated, archived, error) VALUES (?,?,?,?,?,?,?)',
        [result.source, result.ok ? 1 : 0, result.fetched, result.created, result.updated, result.archived, result.error]);
    console.log(`EVOGOVCON import [${src.label}]: ${result.ok ? `${result.fetched} found, ${result.created} new, ${result.updated} updated, ${result.archived} archived` : `FAILED – ${result.error}`}`);
    return result;
}

let running = false;
async function runAll(db, opts = {}) {
    if (running) return [];
    running = true;
    try {
        const results = [];
        const list = Array.isArray(opts.sources) ? opts.sources : SOURCES;
        for (const src of list) results.push(await runSource(db, src, opts));
        try { require('../live-board').invalidate(); } catch {}
        return results;
    } finally {
        running = false;
    }
}

// Runs shortly after startup and then every OPPORTUNITY_IMPORT_HOURS (default 6).
// On by default in production; set OPPORTUNITY_IMPORT=on/off to override.
function schedule(db, { isLive }) {
    const setting = String(process.env.OPPORTUNITY_IMPORT || '').toLowerCase();
    if (setting === 'off' || (!isLive && setting !== 'on')) return false;
    const hours = Math.max(1, Number(process.env.OPPORTUNITY_IMPORT_HOURS || 6));
    const leader = require('../scheduler-leader');
    const tick = () => leader.isLeader() && runAll(db).catch(err => console.error('EVOGOVCON import error:', err));
    setTimeout(tick, 60 * 1000).unref();
    setInterval(tick, hours * 3600 * 1000).unref();
    return true;
}

module.exports = { migrate, runAll, schedule, SOURCES };
