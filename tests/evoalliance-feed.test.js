'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const feed = require('../server/services/evoalliance-feed');

const SECRET = 'test-secret-that-is-at-least-32-characters-long';

test('maps an imported SAM.gov opportunity to an EVOALLIANCE feed item', () => {
    const item = feed.toFeedItem({
        id: 'sam-abc123', title: 'HVAC Maintenance', scope_summary: 'Preventive maintenance of HVAC systems at the federal building.',
        posted_by_type: 'external', posted_by_name: 'GSA', district_name: 'Dallas, TX', estimated_value: null,
        due_date: '2027-01-06', due_time: '19:00', certifications: 'Total Small Business Set-Aside (FAR 19.5)',
        naics_codes: '["238220"]', requirements: null,
    }, 'https://evogovcon.com/');
    assert.deepEqual(item, {
        id: 'sam-abc123',
        title: 'HVAC Maintenance',
        summary: 'Preventive maintenance of HVAC systems at the federal building.',
        category: 'gov_contract',
        naics_codes: ['238220'],
        set_asides: ['Total Small Business Set-Aside (FAR 19.5)'],
        agency: 'GSA',
        location: 'Dallas, TX',
        response_deadline: '2027-01-06T19:00:00Z',
        url: 'https://evogovcon.com/opportunities/sam-abc123',
    });
});

test('prime RFQs map to rfq; short summaries are padded; odd ids are hashed; http base urls are omitted', () => {
    const item = feed.toFeedItem({ id: 'id with spaces', title: 'Paving', scope_summary: 'Short', posted_by_type: 'prime',
        district_name: 'Fort Worth', due_date: '2027-02-01', certifications: '8(a), HUBZone', naics_codes: '["237310","bad"]' }, 'http://localhost:3001');
    assert.equal(item.category, 'rfq');
    assert.ok(item.summary.length >= 15);
    assert.match(item.id, /^h-[0-9a-f]{40}$/);
    assert.equal(item.response_deadline, '2027-02-01');
    assert.deepEqual(item.set_asides, ['8(a)', 'HUBZone']);
    assert.deepEqual(item.naics_codes, ['237310']);
    assert.equal(item.url, undefined);
});

test('signature matches the EVOALLIANCE scheme: sha256 HMAC over "timestamp.body"', () => {
    const body = '{"opportunities":[]}';
    const expected = 'sha256=' + crypto.createHmac('sha256', SECRET).update(`1800000000.${body}`).digest('hex');
    assert.equal(feed.sign(SECRET, '1800000000', body), expected);
});

test('sync is off without configuration', async () => {
    delete process.env.EVOALLIANCE_FEED_URL;
    assert.deepEqual(await feed.syncAll({}), { skipped: true });
    assert.equal(feed.schedule({}), false);
});

test('sync sends new and changed items once, then withdraws closed ones', async t => {
    const cfg = { host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'dev', password: process.env.DB_PASSWORD };
    let admin;
    try { admin = await mysql.createConnection(cfg); } catch { return t.skip('MySQL not available'); }
    const name = `evo_alliance_feed_test_${process.pid}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const db = mysql.createPool({ ...cfg, database: name });
    process.env.EVOALLIANCE_FEED_URL = 'https://alliance.example.org/api/v1/ecosystem/evogovcon/opportunities';
    process.env.EVOALLIANCE_FEED_SECRET = SECRET;
    try {
        await db.query(`CREATE TABLE opportunities (id VARCHAR(100) PRIMARY KEY, title VARCHAR(255) NOT NULL, scope_summary TEXT NOT NULL,
            district_name VARCHAR(100), estimated_value VARCHAR(100), due_date VARCHAR(50), due_time VARCHAR(50), status VARCHAR(50) NOT NULL DEFAULT 'published',
            posted_by_name VARCHAR(255), requirements TEXT, certifications TEXT, naics_codes TEXT,
            posted_by_type VARCHAR(20) NOT NULL DEFAULT 'external', listing_type VARCHAR(20) NOT NULL DEFAULT 'opportunity')`);
        await feed.migrate(db);
        const add = (id, extra = {}) => db.query('INSERT INTO opportunities SET ?', [{ id, title: `Opportunity ${id}`,
            scope_summary: `Scope of work for opportunity ${id}.`, due_date: '2099-01-01', naics_codes: '["541512"]', ...extra }]);
        await add('A');
        await add('B');
        await add('JOB', { listing_type: 'job' });
        await add('PAST', { due_date: '2000-01-01' });

        const calls = [];
        const fetchImpl = async (url, init) => {
            const body = JSON.parse(init.body);
            calls.push({ url, headers: init.headers, items: body.opportunities });
            assert.equal(init.headers['X-EVOGOVCON-Signature'], feed.sign(SECRET, init.headers['X-EVOGOVCON-Timestamp'], init.body));
            const results = body.opportunities.map(i => i.action === 'withdraw'
                ? { id: i.id, outcome: 'withdrawn' }
                : { id: i.id, outcome: 'created', opportunity_id: `alliance-${i.id}` });
            return { ok: true, status: 200, json: async () => ({ results }) };
        };

        let run = await feed.syncAll(db, { fetchImpl, baseUrl: 'https://evogovcon.com' });
        assert.equal(run.ok, true);
        assert.deepEqual(calls[0].items.map(i => i.id).sort(), ['A', 'B'], 'only open opportunities, never jobs or past deadlines');
        assert.equal(await feed.allianceTeamingUrl(db, 'A'),
            'https://alliance.example.org/portal/opportunities?team=alliance-A#teaming');

        run = await feed.syncAll(db, { fetchImpl, baseUrl: 'https://evogovcon.com' });
        assert.equal(run.sent, 0, 'unchanged items are not re-sent');

        await db.query("UPDATE opportunities SET title = 'Opportunity A (amended)' WHERE id = 'A'");
        await db.query("UPDATE opportunities SET status = 'archived' WHERE id = 'B'");
        run = await feed.syncAll(db, { fetchImpl, baseUrl: 'https://evogovcon.com' });
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[1].items.map(i => i.action ? `${i.action}:${i.id}` : `upsert:${i.id}`).sort(), ['upsert:A', 'withdraw:B']);
        assert.equal(run.withdrawn, 1);
        assert.equal(await feed.allianceTeamingUrl(db, 'B'), null);

        const failing = async () => ({ ok: false, status: 401, json: async () => ({ error: 'Signature mismatch.' }) });
        await db.query("UPDATE opportunities SET title = 'Changed again' WHERE id = 'A'");
        run = await feed.syncAll(db, { fetchImpl: failing, baseUrl: 'https://evogovcon.com' });
        assert.equal(run.ok, false);
        assert.match(run.error, /401: Signature mismatch/);
        const [[last]] = await db.query('SELECT ok, error FROM evoalliance_feed_runs ORDER BY id DESC LIMIT 1');
        assert.equal(last.ok, 0);
    } finally {
        delete process.env.EVOALLIANCE_FEED_URL;
        delete process.env.EVOALLIANCE_FEED_SECRET;
        await db.end();
        await admin.query(`DROP DATABASE ${name}`);
        await admin.end();
    }
});

test('explains why the feed is off, without revealing the secret', () => {
    const set = (url, secret) => {
        if (url === undefined) delete process.env.EVOALLIANCE_FEED_URL; else process.env.EVOALLIANCE_FEED_URL = url;
        if (secret === undefined) delete process.env.EVOALLIANCE_FEED_SECRET; else process.env.EVOALLIANCE_FEED_SECRET = secret;
    };
    try {
        set(undefined, undefined);
        assert.equal(feed.configProblem(), 'EVOALLIANCE_FEED_URL and EVOALLIANCE_FEED_SECRET are not set');
        set('https://alliance.example.org/feed', undefined);
        assert.equal(feed.configProblem(), 'EVOALLIANCE_FEED_SECRET is not set');
        set('https://', SECRET);
        assert.equal(feed.configProblem(), 'EVOALLIANCE_FEED_URL is not a valid http(s) URL');
        assert.equal(feed.config(), null, 'a malformed URL must not throw');
        set('https://alliance.example.org/feed', 'short-secret');
        assert.equal(feed.configProblem(), 'EVOALLIANCE_FEED_SECRET is too short (12 characters; at least 32 required)');
        assert.doesNotMatch(feed.configProblem(), /short-secret/);
        set('https://alliance.example.org/feed', SECRET);
        assert.equal(feed.configProblem(), null);
    } finally {
        set(undefined, undefined);
    }
});
