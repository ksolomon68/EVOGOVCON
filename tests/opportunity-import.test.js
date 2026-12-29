'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { inDfw } = require('../server/services/opportunity-import/dfw');
const regions = require('../server/services/opportunity-import/regions');
const { categorize, classifyText } = require('../server/services/opportunity-import/categories');
const sam = require('../server/services/opportunity-import/samgov');
const txdot = require('../server/services/opportunity-import/txdot');
const caltrans = require('../server/services/opportunity-import/caltrans');
const laramp = require('../server/services/opportunity-import/laramp');
const nyccrol = require('../server/services/opportunity-import/nyccrol');
const njstart = require('../server/services/opportunity-import/njstart');
const fdot = require('../server/services/opportunity-import/fdot');
const bonfire = require('../server/services/opportunity-import/bonfire');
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
    assert.equal(o.district, 'tx');
    assert.equal(o.district_name, 'Dallas, TX');
    assert.equal(o.category, 'plumbing-hvac');
    assert.equal(o.posted_by_name, 'BUREAU OF PRISONS');
    assert.equal(o.external_url, 'https://sam.gov/opp/abc/view');
});

test('Nationwide coverage imports SAM.gov across all states and DC and statewide TxDOT counties', async () => {
    assert.equal(regions.getImportStates().length, 51);
    assert.deepEqual(regions.getImportStates(['Oregon', 'or', 'District of Columbia']), ['OR','DC']);
    for (const st of ['TX', 'CA', 'NY', 'NJ', 'FL']) {
        assert.ok(regions.STATE_PORTALS[st]?.portalName, `missing portal metadata for ${st}`);
    }

    const queriedStates = [];
    const mockNoticesByState = {
        OR: [{ noticeId: 'or-portland', active: 'Yes', type: 'Solicitation', placeOfPerformance: { city: { name: 'Portland' }, state: { name: 'Oregon' }, zip: '97201' } }],
        TX: [{ noticeId: 'tx-houston', active: 'Yes', title: 'Houston Port Electrical', type: 'Solicitation', responseDeadLine: '2027-03-01', naicsCode: '238210', placeOfPerformance: { city: { name: 'Houston' }, state: { code: 'TX' } } }],
        CA: [{ noticeId: 'ca-la', active: 'Yes', title: 'Los Angeles Metro Fiber', type: 'Combined Synopsis/Solicitation', responseDeadLine: '2027-03-02', naicsCode: '237130', placeOfPerformance: { city: { name: 'Los Angeles' }, state: { code: 'CA' } } }],
        NY: [{ noticeId: 'ny-nyc', active: 'Yes', title: 'NYC Transit HVAC Upgrade', type: 'Solicitation', responseDeadLine: '2027-03-03', naicsCode: '238220', placeOfPerformance: { city: { name: 'New York' }, state: { code: 'NY' } } }],
        NJ: [{ noticeId: 'nj-newark', active: 'Yes', title: 'Newark Terminal Paving', type: 'Solicitation', responseDeadLine: '2027-03-04', naicsCode: '237310', placeOfPerformance: { city: { name: 'Newark' }, state: { code: 'NJ' } } }],
        FL: [{ noticeId: 'fl-miami', active: 'Yes', title: 'Miami Federal Courthouse Roof', type: 'Presolicitation', responseDeadLine: '2027-03-05', naicsCode: '238160', placeOfPerformance: { city: { name: 'Miami' }, state: { code: 'FL' } } }]
    };

    const prevKey = process.env.SAM_API_KEY;
    process.env.SAM_API_KEY = 'test-key';
    try {
        const samResult = await sam.fetchAll({
            fetch: async (url) => {
                const u = new URL(url);
                const st = u.searchParams.get('state');
                queriedStates.push(st);
                const data = mockNoticesByState[st] || [];
                return { ok: true, json: async () => ({ totalRecords: data.length, opportunitiesData: data }) };
            }
        });
        const samItems = Array.isArray(samResult) ? samResult : samResult.items;
        assert.deepEqual(queriedStates, Object.keys(require('../server/services/work-location').states));
        assert.equal(samItems.length, 6);
        const locations = Object.fromEntries(samItems.map(i => [i.district,i.district_name]));
        assert.equal(locations.tx, 'Houston, TX');
        assert.equal(locations.ca, 'Los Angeles, CA');
        assert.equal(locations.fl, 'Miami, FL');
        assert.equal(locations.or, 'Portland, OR, 97201');
    } finally {
        if (prevKey === undefined) delete process.env.SAM_API_KEY;
        else process.env.SAM_API_KEY = prevKey;
    }

    const txdotFeed = [
        { control_section_job_csj: 'HOU-1', project_name: 'IH 45 Widening', county: 'Harris', project_type: 'Construction', bid_received_until_date_and: '2099-04-01T10:00:00.000' },
        { control_section_job_csj: 'AUS-2', project_name: 'US 183 Lighting', county: 'Travis', project_type: 'Traffic Signal', bid_received_until_date_and: '2099-04-02T10:00:00.000' },
        { control_section_job_csj: 'ELP-3', project_name: 'IH 10 Bridge', county: 'El Paso', project_type: 'Bridge', bid_received_until_date_and: '2099-04-03T10:00:00.000' }
    ];
    const txResult = await txdot.fetchAll({ fetch: async () => ({ ok: true, json: async () => txdotFeed }) });
    const txItems = Array.isArray(txResult) ? txResult : txResult.items;
    assert.equal(txItems.length, 3);
    assert.ok(txItems.every(i => i.district === 'tx'));
    assert.deepEqual(txItems.map(i => i.district_name), ['Harris County, TX', 'Travis County, TX', 'El Paso County, TX']);
});

test('dedicated CA, NY, NJ, FL, and regional open-data importers parse and classify real agency payloads', async () => {
    // 1. California Statewide: Caltrans CCOP HTML table
    const calHtml = `
      <table id="projectsTable" class="responsive-table table small-text">
        <tbody>
          <tr>
            <td data-label="Project ID"><a href="https://cdotprod.service-now.com/cc?id=cc_advertisement_details&ad_id=07-354904&active=true">07-354904</a></td>
            <td data-label="Project Title">Install fiber optic cable, traffic signal and electrical lighting systems.</td>
            <td data-label="County">Los Angeles</td>
            <td data-label="License">A, C-10</td>
            <td data-label="Advertise Date">2026-12-01</td>
            <td data-label="Bid Date">2027-02-11</td>
            <td data-label="Status">Advertised</td>
          </tr>
        </tbody>
      </table>`;
    const calItems = await caltrans.fetchAll({ fetch: async () => ({ ok: true, text: async () => calHtml }) });
    assert.equal(calItems.length, 1);
    assert.equal(calItems[0].id, 'caltrans-07-354904');
    assert.equal(calItems[0].district, 'ca');
    assert.equal(calItems[0].district_name, 'Los Angeles County, CA');
    assert.equal(calItems[0].category, 'fiber-broadband');
    assert.equal(calItems[0].naics_codes, '["237130"]');
    assert.equal(calItems[0].due_date, '2027-02-11');
    assert.equal(calItems[0].due_time, '22:00'); // 2:00 PM PST -> 22:00 UTC

    // 2. California Municipal: Los Angeles RAMP Socrata JSON
    const laItems = await laramp.fetchAll({
        fetch: async () => ({
            ok: true,
            json: async () => [{
                rampid: '233668',
                title: 'Substation Transformer & Medium Voltage Switchgear Upgrade',
                stagename: 'Open',
                category: 'Construction',
                type: 'IFB - Invitation for Bid',
                bidpost: '2026-12-28T23:00:00.000',
                closedate: '2027-01-20T19:00:00.000',
                department: 'Water & Power',
                url: { url: 'https://www.rampla.org/s/opportunity-details?id=006Ql00000qTPwLIAW' }
            }]
        })
    });
    assert.equal(laItems.length, 1);
    assert.equal(laItems[0].id, 'laramp-233668');
    assert.equal(laItems[0].district, 'ca');
    assert.equal(laItems[0].category, 'electrical');
    assert.equal(laItems[0].naics_codes, '["238210"]');
    assert.equal(laItems[0].external_url, 'https://www.rampla.org/s/opportunity-details?id=006Ql00000qTPwLIAW');

    // 3. New York Municipal: NYC City Record Online Socrata JSON
    const nycItems = await nyccrol.fetchAll({
        fetch: async () => ({
            ok: true,
            json: async () => [{
                request_id: '20261028024',
                agency_name: 'Environmental Protection',
                type_of_notice_description: 'Solicitation',
                category_description: 'Construction/Construction Services',
                short_title: 'HVAC & Boiler Replacement at Wastewater Facility',
                selection_method_description: 'Competitive Sealed Bids',
                section_name: 'Procurement',
                pin: '82627B0020',
                due_date: '2027-01-15T11:00:00.000',
                contract_amount: '2450000',
                additional_description_1: '<p>Includes Minority/Women Business Enterprise goals &amp; mechanical piping.</p>'
            }]
        })
    });
    assert.equal(nycItems.length, 1);
    assert.equal(nycItems[0].id, 'nyccrol-20261028024');
    assert.equal(nycItems[0].district, 'ny');
    assert.equal(nycItems[0].district_name, 'New York, NY');
    assert.equal(nycItems[0].category, 'plumbing-hvac');
    assert.equal(nycItems[0].naics_codes, '["238220"]');
    assert.equal(nycItems[0].estimated_value, '$2,450,000');
    assert.equal(nycItems[0].due_time, '16:00'); // 11:00 AM EST -> 16:00 UTC

    // 4. New Jersey Statewide: NJSTART Open Bids HTML grid
    const njsHtml = `
      <tr data-ri="0">
        <td role="gridcell"><a href="/bso/external/bidDetail.sda?docId=27DPP01359&amp;external=true">27DPP01359</a></td>
        <td role="gridcell" style="display:none">27DPP01359</td>
        <td role="gridcell">Division of Purchase and Property</td>
        <td role="gridcell"></td>
        <td role="gridcell" style="display:none"></td>
        <td role="gridcell">Colleen Luckie</td>
        <td role="gridcell">T1954 - Statewide Asphalt Paving and Roadway Resurfacing</td>
        <td role="gridcell">09/24/2026 9:00 AM</td>
        <td role="gridcell">01/08/2027 2:00 PM</td>
        <td role="gridcell"></td>
        <td role="gridcell">Sent</td>
      </tr>`;
    const njsItems = await njstart.fetchAll({ fetch: async () => ({ ok: true, text: async () => njsHtml }) });
    assert.equal(njsItems.length, 1);
    assert.equal(njsItems[0].id, 'njstart-27DPP01359');
    assert.equal(njsItems[0].district, 'nj');
    assert.equal(njsItems[0].category, 'concrete-cement');
    assert.equal(njsItems[0].naics_codes, '["237310"]');
    assert.equal(njsItems[0].due_date, '2027-01-08');
    assert.equal(njsItems[0].due_time, '19:00'); // 2:00 PM EST -> 19:00 UTC
    assert.match(njsItems[0].external_url, /^https:\/\/www\.njstart\.gov\/bso\/external\/bidDetail\.sda\?docId=27DPP01359/);

    // 5. Florida Statewide: FDOT Central Office Lettings HTML accordion
    const fdotHtml = `
      <a href="javascript:void(0)" data-sf-role="toggleLink">January 27, 2027</a>
      <div class="sf-Long-text" style="display:none;">
        <table class="table k-table table-hover table-striped">
          <tbody>
            <tr><td><strong>Proposal ID</strong></td><td><strong>County</strong></td><td><strong>Major Work Type</strong></td><td><strong>Addendum</strong></td></tr>
            <tr>
              <td><a href="https://ftp.fdot.gov/public/file/abc/T2A85BSN.pdf">T2A85</a></td>
              <td>Duval</td>
              <td><div>Resurfacing / Drainage</div></td>
              <td>&nbsp;</td>
            </tr>
            <tr>
              <td><a href="https://ftp.fdot.gov/public/file/def/T3957BSN.pdf">T3957</a></td>
              <td>Walton</td>
              <td>Bridge Replacement</td>
              <td>1</td>
            </tr>
          </tbody>
        </table>
      </div>`;
    const fdotItems = await fdot.fetchAll({ fetch: async () => ({ ok: true, text: async () => fdotHtml }) });
    assert.equal(fdotItems.length, 2);
    assert.equal(fdotItems[0].id, 'fdot-2027-01-27-T2A85');
    assert.equal(fdotItems[0].district, 'fl');
    assert.equal(fdotItems[0].district_name, 'Duval County, FL');
    assert.equal(fdotItems[0].category, 'concrete-cement');
    assert.equal(fdotItems[0].naics_codes, '["237310"]');
    assert.equal(fdotItems[0].due_time, '15:30'); // 10:30 AM EST -> 15:30 UTC

    // 6. Regional & Municipal Bonfire JSON (bi-state PANYNJ + Florida County)
    const bonfireItems = await bonfire.fetchAll({
        fetch: async (url) => {
            if (url.includes('panynj.bonfirehub.com')) {
                return {
                    ok: true,
                    json: async () => ({
                        success: 1,
                        payload: {
                            projects: {
                                '266083': { ProjectID: '266083', ReferenceID: 'EWR-2027-1', ProjectName: 'Newark Airport Structural Steel & Welding Rehab', DateClose: '2027-02-10 19:00:00', DepartmentID: '1' }
                            }
                        }
                    })
                };
            }
            if (url.includes('marionfl.bonfirehub.com')) {
                return {
                    ok: true,
                    json: async () => ({
                        success: 1,
                        payload: {
                            projects: {
                                '252831': { ProjectID: '252831', ReferenceID: '27-017', ProjectName: '27Q-017 Electrical Trades Contract Services', DateClose: '2027-01-05 20:00:00', DepartmentID: '1' }
                            }
                        }
                    })
                };
            }
            return { ok: true, json: async () => ({ success: 1, payload: { projects: {} } }) };
        }
    });
    assert.equal(bonfireItems.length, 2);
    const ewr = bonfireItems.find(i => i.id === 'bonfire-panynj-266083');
    const marion = bonfireItems.find(i => i.id === 'bonfire-marionfl-252831');
    assert.equal(ewr.district, 'nj'); // Newark Airport inferred as NJ on bi-state PANYNJ
    assert.equal(ewr.naics_codes, '["332312"]');
    assert.equal(marion.district, 'fl');
    assert.equal(marion.naics_codes, '["238210"]');
    assert.equal(classifyText('Roof Replacement Project').naics[0], '238160');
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
        const fetch = async url => ({
            ok: true,
            text: async () => '',
            json: async () => {
                if (url.includes('sam.gov')) return { totalRecords: 0, opportunitiesData: [] };
                if (url.includes('data.texas.gov')) return feed;
                if (url.includes('bonfirehub.com')) return { success: 1, payload: { projects: {} } };
                return [];
            }
        });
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

test('a failed SAM state is reported without losing notices from other states', async () => {
    const prev = process.env.SAM_API_KEY;
    process.env.SAM_API_KEY = 'test';
    const inserted = [];
    const db = { execute: async (sql, params) => {
        if (sql.startsWith('INSERT INTO opportunities ')) inserted.push(params[0]);
        return [[]];
    }};
    try {
        const [run] = await importer.runAll(db, {
            sources: [sam], states: ['AK','HI','WA'],
            fetch: async url => {
                const state = new URL(url).searchParams.get('state');
                if (state === 'HI') throw new Error('timeout');
                return {ok:true, json:async () => ({opportunitiesData:[
                    {noticeId:state, active:'Yes', type:'Solicitation'}
                ]})};
            }
        });
        assert.deepEqual(inserted, ['sam-AK','sam-WA']);
        assert.equal(run.ok, false);
        assert.match(run.error, /HI: timeout/);
    } finally {
        if (prev === undefined) delete process.env.SAM_API_KEY;
        else process.env.SAM_API_KEY = prev;
    }
});
