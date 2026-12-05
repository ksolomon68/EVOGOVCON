'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { inDfw } = require('../server/services/opportunity-import/dfw');
const { categorize } = require('../server/services/opportunity-import/categories');
const sam = require('../server/services/opportunity-import/samgov');
const txdot = require('../server/services/opportunity-import/txdot');
const importer = require('../server/services/opportunity-import');

test('DFW filter uses ZIP prefixes, then city names, and rejects other states', () => {
    assert.equal(inDfw({ zip: '75216', state: 'TX' }), true);
    assert.equal(inDfw({ zip: '76127', state: 'TX' }), true);
    assert.equal(inDfw({ zip: '78240', state: 'TX' }), false);
    assert.equal(inDfw({ city: 'Fort Worth', state: 'TX' }), true);
    assert.equal(inDfw({ city: 'Houston', state: 'TX' }), false);
    assert.equal(inDfw({ zip: '75216', state: 'OK' }), false);
});

test('NAICS codes map onto existing site categories', () => {
    assert.equal(categorize('237310').category, 'concrete-cement');
    assert.equal(categorize('238220').category, 'plumbing-hvac');
    assert.deepEqual(categorize('311812', 'Federal Solicitation'), { category: 'general', category_name: 'Federal Solicitation' });
});

test('TxDOT Central times convert to UTC across daylight saving', () => {
    assert.deepEqual(txdot.centralToUtc('2026-12-16T10:00:00.000'), { date: '2026-12-16', time: '16:00' });
    assert.deepEqual(txdot.centralToUtc('2027-06-16T10:00:00.000'), { date: '2027-06-16', time: '15:00' });
});

test('SAM.gov notices map to UTC deadlines and the official link', () => {
    const o = sam.map({ noticeId: 'abc', title: 'Boiler repair', type: 'Solicitation', fullParentPathName: 'JUSTICE, DEPARTMENT OF.FEDERAL PRISON SYSTEM / BUREAU OF PRISONS.BUREAU OF PRISONS.FAO', responseDeadLine: '2027-01-05T13:00:00-06:00',
        naicsCode: '238220', uiLink: 'https://sam.gov/opp/abc/view', placeOfPerformance: { city: { name: 'Dallas' }, state: { code: 'TX' }, zip: 'USA' } });
    assert.equal(o.id, 'sam-abc');
    assert.equal(o.due_date, '2027-01-05');
    assert.equal(o.due_time, '19:00');
    assert.equal(o.district_name, 'Dallas, TX');
    assert.equal(o.category, 'plumbing-hvac');
    assert.equal(o.posted_by_name, 'BUREAU OF PRISONS');
    assert.equal(o.external_url, 'https://sam.gov/opp/abc/view');
});

test('import upserts, archives dropped TxDOT lettings, and respects admin changes', async t => {
    const cfg = { host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'dev', password: process.env.DB_PASSWORD };
    let admin;
    try { admin = await mysql.createConnection(cfg); } catch { return t.skip('MySQL not available'); }
    const name = `evo_import_test_${process.pid}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const db = mysql.createPool({ ...cfg, database: name });
    try {
        await db.query(`CREATE TABLE opportunities (id VARCHAR(100) PRIMARY KEY, title VARCHAR(255) NOT NULL, scope_summary TEXT NOT NULL,
            district VARCHAR(50), district_name VARCHAR(100), category VARCHAR(100) NOT NULL, category_name VARCHAR(100) NOT NULL,
            estimated_value VARCHAR(100), due_date VARCHAR(50), due_time VARCHAR(50), submission_method VARCHAR(255), status VARCHAR(50) NOT NULL DEFAULT 'published',
            posted_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP, posted_by INT, posted_by_name VARCHAR(255), requirements TEXT, certifications TEXT, naics_codes TEXT,
            posted_by_type VARCHAR(20) NOT NULL DEFAULT 'prime', listing_type VARCHAR(20) NOT NULL DEFAULT 'opportunity')`);
        await importer.migrate(db);
        const row = csj => ({ control_section_job_csj: csj, project_name: `Project ${csj}`, county: 'Dallas', let_type_description: 'Statewide Let',
            project_type: 'Construction', project_sub_type_description: 'Roadway', bid_received_until_date_and: '2099-01-06T13:00:00.000', sealed_engineer_s_estimate_1: '1000000' });
        let feed = [row('A'), row('B')];
        const fetch = async url => ({ ok: true, json: async () => (url.includes('sam.gov') ? { totalRecords: 0, opportunitiesData: [] } : feed) });
        process.env.SAM_API_KEY = 'test';
        await importer.runAll(db, { fetch });
        await importer.runAll(db, { fetch });
        const count = async (where = '1') => (await db.query(`SELECT COUNT(*) AS n FROM opportunities WHERE ${where}`))[0][0].n;
        assert.equal(await count("source='txdot' AND status='published'"), 2, 'second run must not duplicate');

        await db.query("UPDATE opportunities SET status='closed' WHERE id='txdot-B'");   // admin closed B
        feed = [row('B')];                                                               // A dropped from the feed
        await importer.runAll(db, { fetch });
        assert.equal((await db.query("SELECT status FROM opportunities WHERE id='txdot-A'"))[0][0].status, 'archived');
        assert.equal((await db.query("SELECT status FROM opportunities WHERE id='txdot-B'"))[0][0].status, 'closed', 'admin close is kept');

        feed = [row('A'), row('B')];                                                     // A rescheduled back in
        await importer.runAll(db, { fetch });
        assert.equal((await db.query("SELECT status FROM opportunities WHERE id='txdot-A'"))[0][0].status, 'published');
        const [[a]] = await db.query("SELECT posted_by_type, external_url, naics_codes, due_time FROM opportunities WHERE id='txdot-A'");
        assert.deepEqual(a, { posted_by_type: 'external', external_url: 'https://data.texas.gov/dataset/Project-Information/drau-zphx', naics_codes: '["237310"]', due_time: '19:00' });
    } finally {
        await db.end();
        await admin.query(`DROP DATABASE ${name}`);
        await admin.end();
    }
});
