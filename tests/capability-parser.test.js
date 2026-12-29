'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const PDFDocument = require('pdfkit');
const parser = require('../server/services/capability-parser');
const matching = require('../server/services/naics-matching');

function buildPdfBuffer(drawFn) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ margin: 48 });
        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        drawFn(doc);
        doc.end();
    });
}

function createMockDb(initial = {}) {
    const state = {
        naics_codes: initial.naics_codes || [
            { code: '237130', description: 'Power and Communication Line Construction' },
            { code: '238210', description: 'Electrical Contractors and Wiring Installation' },
            { code: '541330', description: 'Engineering Services' },
            { code: '541512', description: 'Computer Systems Design Services' }
        ],
        opportunities: initial.opportunities || [],
        businesses: initial.businesses || [],
        workers: initial.workers || [],
        primes: initial.primes || [],
        worker_matches: initial.worker_matches || [],
        capability_documents: initial.capability_documents || [],
        checklist_progress: initial.checklist_progress || []
    };

    return {
        state,
        async execute(sql, params = []) {
            const norm = sql.replace(/\s+/g, ' ').trim();

            if (/^SELECT id FROM capability_documents/i.test(norm)) {
                const [ownerType, ownerId] = params;
                return [state.capability_documents.filter(d => d.owner_type === ownerType && Number(d.owner_id) === Number(ownerId))];
            }
            if (/^SELECT code(, description)? FROM naics_codes WHERE code IN/i.test(norm)) {
                const set = new Set(params.map(String));
                return [state.naics_codes.filter(n => set.has(String(n.code)))];
            }
            if (/^SELECT code FROM naics_codes$/i.test(norm)) {
                return [state.naics_codes];
            }
            if (/^SELECT states FROM work_preferences/i.test(norm)) return [[]];
            if (/^SELECT naics_codes FROM opportunities/i.test(norm)) {
                return [state.opportunities.filter(o => o.status === 'published')];
            }
            if (/^SELECT id,title,scope_summary,posted_by_name,district_name,due_date,naics_codes,posted_date,district,due_time,source FROM opportunities/i.test(norm)) {
                const listingType = params[0];
                return [state.opportunities.filter(o => o.status === 'published' && o.listing_type === listingType)];
            }
            if (/^SELECT \* FROM businesses WHERE id = \?/i.test(norm) || /^SELECT naics_codes(, sam_uei)? FROM businesses WHERE id = \?/i.test(norm)) {
                const id = Number(params[0]);
                return [state.businesses.filter(b => Number(b.id) === id)];
            }
            if (/^SELECT id,company_name AS name,naics_codes,city,state FROM businesses/i.test(norm)) {
                return [state.businesses.filter(b => b.status === 'active').map(b => ({
                    id: b.id,
                    name: b.company_name,
                    naics_codes: b.naics_codes,
                    city: b.city,
                    state: b.state
                }))];
            }
            if (/^UPDATE businesses SET /i.test(norm)) {
                const setPart = norm.match(/^UPDATE businesses SET (.+) WHERE id = \?$/i)[1];
                const cols = setPart.split(',').map(s => s.split('=')[0].trim());
                const id = Number(params[params.length - 1]);
                const biz = state.businesses.find(b => Number(b.id) === id);
                if (biz) {
                    cols.forEach((col, idx) => { biz[col] = params[idx]; });
                }
                return [{ affectedRows: biz ? 1 : 0 }];
            }
            if (/^SELECT \* FROM workers WHERE id = \?/i.test(norm)) {
                const id = Number(params[0]);
                return [state.workers.filter(w => Number(w.id) === id)];
            }
            if (/^UPDATE workers SET /i.test(norm)) {
                const setPart = norm.match(/^UPDATE workers SET (.+) WHERE id = \?$/i)[1];
                const cols = setPart.split(',').map(s => s.split('=')[0].trim());
                const id = Number(params[params.length - 1]);
                const worker = state.workers.find(w => Number(w.id) === id);
                if (worker) {
                    cols.forEach((col, idx) => { worker[col] = params[idx]; });
                }
                return [{ affectedRows: worker ? 1 : 0 }];
            }
            if (/^SELECT naics_code FROM worker_matches WHERE worker_id = \?/i.test(norm)) {
                const id = Number(params[0]);
                return [state.worker_matches.filter(m => Number(m.worker_id) === id)];
            }
            if (/^INSERT IGNORE INTO worker_matches/i.test(norm)) {
                const [worker_id, naics_code] = params;
                if (!state.worker_matches.some(m => Number(m.worker_id) === Number(worker_id) && String(m.naics_code) === String(naics_code))) {
                    state.worker_matches.push({ worker_id: Number(worker_id), naics_code: String(naics_code) });
                }
                return [{ affectedRows: 1 }];
            }
            if (/^SELECT \* FROM primes WHERE id = \?/i.test(norm)) {
                const id = Number(params[0]);
                return [state.primes.filter(p => Number(p.id) === id)];
            }
            if (/^UPDATE primes SET /i.test(norm)) {
                const setPart = norm.match(/^UPDATE primes SET (.+) WHERE id = \?$/i)[1];
                const cols = setPart.split(',').map(s => s.split('=')[0].trim());
                const id = Number(params[params.length - 1]);
                const prime = state.primes.find(p => Number(p.id) === id);
                if (prime) {
                    cols.forEach((col, idx) => { prime[col] = params[idx]; });
                }
                return [{ affectedRows: prime ? 1 : 0 }];
            }
            if (/^INSERT INTO checklist_progress/i.test(norm)) {
                const [user_id, track, item_key] = params;
                state.checklist_progress.push({ user_type: 'business', user_id, track, item_key, completed: 1 });
                return [{ affectedRows: 1 }];
            }
            throw new Error('Unhandled mock SQL: ' + norm);
        }
    };
}

test('uploading a capability statement PDF auto-populates business profile, reaches 100% completion, and triggers automatch immediately', async () => {
    const db = createMockDb({
        businesses: [{
            id: 1,
            company_name: 'Your Company Name',
            contact_name: '',
            email: 'mvance@apexinfra.example',
            phone: '0',
            business_type: null,
            certifications: '[]',
            sam_uei: null,
            sam_registered: 'no',
            naics_codes: '[]',
            service_description: '',
            city: '',
            state: '',
            zip: '',
            service_radius: 'local',
            profile_pct: 21,
            status: 'active'
        }],
        opportunities: [
            {
                id: 'opp-fiber-grid',
                title: 'BEAD Regional Fiber & Electrical Infrastructure',
                scope_summary: 'Underground conduit and electrical substation upgrades.',
                posted_by_name: 'Lone Star Prime Constructors',
                district_name: 'Dallas',
                due_date: '2099-06-01',
                naics_codes: '["237130","238210"]',
                posted_date: '2026-12-01',
                status: 'published',
                listing_type: 'opportunity'
            },
            {
                id: 'opp-unmatched-janitorial',
                title: 'Municipal Custodial Contract',
                scope_summary: 'Janitorial services.',
                posted_by_name: 'City Facilities',
                district_name: 'Austin',
                due_date: '2099-06-15',
                naics_codes: '["561720"]',
                posted_date: '2026-12-01',
                status: 'published',
                listing_type: 'opportunity'
            }
        ],
        capability_documents: [{ id: 'doc-1', owner_type: 'business', owner_id: 1 }]
    });

    // Before upload auto-population: 0 NAICS matches
    const beforeMatches = await matching.opportunities(db, 'business', 1);
    assert.equal(beforeMatches.codes.length, 0);
    assert.equal(beforeMatches.matches.length, 0);

    const pdfBuffer = await buildPdfBuffer((doc) => {
        doc.font('Helvetica-Bold').fontSize(20).text('Apex Infrastructure Solutions, LLC');
        doc.moveDown(0.5);
        doc.font('Helvetica').fontSize(11).text('Primary Contact: Marcus Vance');
        doc.text('Phone: (214) 555-0184');
        doc.text('Location: 1400 Commerce St Suite 500, Dallas, TX 75201');
        doc.text('SAM.gov UEI: J8K2M9N4P7Q1 | SAM.gov Status: Active');
        doc.moveDown();
        doc.font('Helvetica-Bold').fontSize(13).text('Core Capabilities');
        doc.font('Helvetica').fontSize(10.5).text(
            'Turnkey underground fiber optic conduit construction, directional boring, commercial electrical substation installation, and civil engineering across Texas and nationwide federal installations.'
        );
        doc.moveDown();
        doc.font('Helvetica-Bold').fontSize(13).text('Certifications & Designations');
        doc.font('Helvetica').fontSize(10.5).text('SDVOSB, Texas HUB, DBE, SBA 8(a), HUBZone');
        doc.moveDown();
        doc.font('Helvetica-Bold').fontSize(13).text('NAICS Codes');
        doc.font('Helvetica').fontSize(10.5).text('237130 - Power and Communication Line Construction');
        doc.text('238210 - Electrical Contractors and Wiring Installation');
        doc.text('541330 - Engineering Services');
    });

    const result = await parser.populateProfileFromPdf(db, 'business', 1, pdfBuffer);
    const updatedBiz = db.state.businesses[0];

    assert.equal(updatedBiz.company_name, 'Apex Infrastructure Solutions, LLC');
    assert.equal(updatedBiz.contact_name, 'Marcus Vance');
    assert.equal(updatedBiz.phone, '(214) 555-0184');
    assert.equal(updatedBiz.business_type, 'llc');
    assert.equal(updatedBiz.sam_uei, 'J8K2M9N4P7Q1');
    assert.equal(updatedBiz.sam_registered, 'yes');
    assert.equal(updatedBiz.city, 'Dallas');
    assert.equal(updatedBiz.state, 'TX');
    assert.equal(updatedBiz.zip, '75201');
    assert.equal(updatedBiz.service_radius, 'national');
    assert.deepEqual(JSON.parse(updatedBiz.naics_codes), ['237130', '238210', '541330']);
    assert.deepEqual(JSON.parse(updatedBiz.certifications).sort(), ['8a', 'dbe', 'hub', 'hubzone', 'sdvosb']);
    assert.match(updatedBiz.service_description, /Turnkey underground fiber optic conduit construction/);

    // Profile percentage is now 100%
    assert.equal(result.completion.pct, 100);
    assert.equal(updatedBiz.profile_pct, 100);
    assert.deepEqual(result.completion.missing, []);
    assert.ok(result.populatedFields.length >= 8);

    // Automatch works immediately afterwards!
    const afterMatches = await matching.opportunities(db, 'business', 1);
    assert.deepEqual(afterMatches.codes, ['237130', '238210', '541330']);
    assert.equal(afterMatches.matches.length, 1);
    assert.equal(afterMatches.matches[0].id, 'opp-fiber-grid');
    assert.equal(afterMatches.matches[0].score, 100);
    assert.deepEqual(afterMatches.matches[0].matched, ['237130', '238210']);

    // Prime partner automatch immediately discovers this business too
    const primeSuggested = await matching.partners(db, ['237130', '238210'], 'opportunity');
    assert.equal(primeSuggested.length, 1);
    assert.equal(primeSuggested[0].name, 'Apex Infrastructure Solutions, LLC');
    assert.equal(primeSuggested[0].score, 100);
});

test('extractPdfText decodes custom /ToUnicode CMap glyph streams (Chrome/Word Print-to-PDF format)', () => {
    // Glyph 0001..0010 mapped to "NAICS: 237130 UEI: K7M4P9Q2L8N1"
    const targetText = 'NAICS: 237130 UEI: K7M4P9Q2L8N1';
    const bfchars = [...targetText].map((ch, i) => {
        const gid = (i + 1).toString(16).padStart(4, '0').toUpperCase();
        const uni = ch.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase();
        return `<${gid}> <${uni}>`;
    }).join('\n');
    const encodedHex = [...targetText].map((_, i) => (i + 1).toString(16).padStart(4, '0').toUpperCase()).join('');

    const cmapStream = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${targetText.length} beginbfchar\n${bfchars}\nendbfchar\nendcmap\n`;
    const contentStream = `BT /F1 12 Tf 50 700 Td <${encodedHex}> Tj ET`;

    const rawPdf = Buffer.from(
        `%PDF-1.4\n` +
        `1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
        `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
        `3 0 obj << /Type /Page /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >> endobj\n` +
        `4 0 obj << /Type /Font /Subtype /Type0 /ToUnicode 5 0 R >> endobj\n` +
        `5 0 obj << /Length ${cmapStream.length} >>\nstream\n${cmapStream}\nendstream\nendobj\n` +
        `6 0 obj << /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream\nendobj\n` +
        `%%EOF\n`,
        'latin1'
    );

    const extractedText = parser.extractPdfText(rawPdf);
    assert.equal(extractedText, targetText);
    const parsed = parser.parseCapabilityStatement(extractedText, { knownNaics: ['237130'] });
    assert.deepEqual(parsed.naics_codes, ['237130']);
    assert.equal(parsed.sam_uei, 'K7M4P9Q2L8N1');
    assert.equal(parsed.sam_registered, 'yes');
});

test('minimal or image-only PDFs preserve existing profile fields while updating completion percentage', async () => {
    const emptyPdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    const db = createMockDb({
        businesses: [{
            id: 7,
            company_name: 'Existing Electric Co',
            contact_name: 'Pat Lee',
            email: 'pat@existing.example',
            phone: '512-555-0199',
            business_type: 's_corp',
            certifications: '["DBE","SBE"]',
            sam_uei: 'EXIST1234567',
            sam_registered: 'yes',
            naics_codes: '["238210"]',
            service_description: 'Commercial electrical contracting.',
            city: 'Austin',
            state: 'TX',
            zip: '78701',
            service_radius: 'regional',
            profile_pct: 93,
            status: 'active'
        }],
        capability_documents: [{ id: 'doc-7', owner_type: 'business', owner_id: 7 }]
    });

    const res = await parser.populateProfileFromPdf(db, 'business', 7, emptyPdf);
    const biz = db.state.businesses[0];
    assert.equal(biz.company_name, 'Existing Electric Co');
    assert.equal(biz.certifications, '["DBE","SBE"]');
    assert.equal(biz.naics_codes, '["238210"]');
    assert.equal(res.populatedFields.length, 0);
    assert.equal(res.completion.pct, 100);
    assert.equal(biz.profile_pct, 100);
});

test('a capability PDF fills blanks and adds codes but never overwrites details the business entered', async () => {
    const db = createMockDb({
        businesses: [{
            id: 8,
            company_name: 'Existing Electric Co',
            contact_name: 'Pat Lee',
            email: 'pat@existing.example',
            phone: '512-555-0199',
            business_type: 's_corp',
            certifications: '["dbe"]',
            sam_uei: 'EXIST1234567',
            sam_registered: 'yes',
            naics_codes: '["238210"]',
            service_description: 'Commercial electrical contracting.',
            city: 'Austin',
            state: 'TX',
            zip: '78701',
            service_radius: 'regional',
            profile_pct: 93,
            status: 'active'
        }],
        capability_documents: [{ id: 'doc-8', owner_type: 'business', owner_id: 8 }]
    });
    const pdfBuffer = await buildPdfBuffer((doc) => {
        doc.font('Helvetica-Bold').fontSize(20).text('Company Name: Different Name, LLC');
        doc.font('Helvetica').fontSize(11).text('Primary Contact: Someone Else');
        doc.text('Phone: (214) 555-0184');
        doc.text('Location: 1400 Commerce St, Dallas, TX 75201');
        doc.text('SAM.gov UEI: J8K2M9N4P7Q1');
        doc.font('Helvetica-Bold').fontSize(13).text('Core Capabilities');
        doc.font('Helvetica').fontSize(10.5).text('Directional boring and fiber optic conduit construction across Texas and nationwide federal installations.');
        doc.font('Helvetica-Bold').fontSize(13).text('Certifications');
        doc.font('Helvetica').fontSize(10.5).text('HUBZone');
        doc.font('Helvetica-Bold').fontSize(13).text('NAICS Codes');
        doc.font('Helvetica').fontSize(10.5).text('237130 - Power and Communication Line Construction');
    });

    await parser.populateProfileFromPdf(db, 'business', 8, pdfBuffer);
    const biz = db.state.businesses[0];
    assert.equal(biz.company_name, 'Existing Electric Co');
    assert.equal(biz.contact_name, 'Pat Lee');
    assert.equal(biz.phone, '512-555-0199');
    assert.equal(biz.business_type, 's_corp');
    assert.equal(biz.sam_uei, 'EXIST1234567');
    assert.equal(biz.service_description, 'Commercial electrical contracting.');
    assert.equal(biz.city, 'Austin');
    assert.equal(biz.zip, '78701');
    // Lists still grow: new codes and certifications are added alongside the old ones.
    assert.deepEqual(JSON.parse(biz.naics_codes), ['237130', '238210']);
    assert.ok(JSON.parse(biz.certifications).includes('dbe'));
    assert.ok(JSON.parse(biz.certifications).includes('hubzone'));
});

test('worker resume PDF upload auto-populates skills, certifications, worker_matches, percentage, and immediate job automatch', async () => {
    const db = createMockDb({
        workers: [{
            id: 3,
            full_name: 'Jordan Rivera',
            email: 'jordan@worker.example',
            phone: '0',
            trade_category: 'electrical',
            skills: '[]',
            certifications: '[]',
            years_experience: 0,
            sam_registered: 'no',
            business_entity: 'none',
            city: '',
            state: '',
            zip: '',
            travel_willingness: 'local',
            experience_summary: '',
            resume_path: '/uploads/resumes/resume.pdf',
            profile_pct: 35,
            status: 'active'
        }],
        opportunities: [{
            id: 'job-substation-1',
            title: 'Journeyman Electrical & Fiber Technician',
            scope_summary: 'Substation wiring and fiber optic splicing.',
            posted_by_name: 'Apex Infrastructure',
            district_name: 'Houston',
            due_date: '2099-07-01',
            naics_codes: '["238210","237130"]',
            posted_date: '2026-12-01',
            status: 'published',
            listing_type: 'job'
        }],
        capability_documents: [{ id: 'wdoc-3', owner_type: 'worker', owner_id: 3 }]
    });

    const resumePdf = await buildPdfBuffer((doc) => {
        doc.font('Helvetica-Bold').fontSize(18).text('Jordan Rivera — LLC Independent Trade Contractor');
        doc.font('Helvetica').fontSize(11).text('Phone: (713) 555-0142 | Houston, TX 77002');
        doc.text('12 years of experience in electrical substation and fiber optic splicing');
        doc.text('SAM.gov Status: Active | Nationwide deployment');
        doc.text('Certifications: OSHA 30, Journeyman Electrician, CDL, Fiber Optic (FOA)');
        doc.text('NAICS: 238210, 237130, 999999');
        doc.font('Helvetica-Bold').text('Experience Summary');
        doc.font('Helvetica').text(' Commercial substation construction, medium voltage terminations, and underground fiber optic splicing across federal and DOT projects.');
    });

    const out = await parser.populateProfileFromPdf(db, 'worker', 3, resumePdf);
    const w = db.state.workers[0];
    assert.equal(w.phone, '(713) 555-0142');
    assert.equal(w.city, 'Houston');
    assert.equal(w.state, 'TX');
    assert.equal(w.zip, '77002');
    assert.equal(w.years_experience, 12);
    assert.equal(w.business_entity, 'llc');
    assert.equal(w.sam_registered, 'yes');
    assert.equal(w.travel_willingness, 'national');
    assert.equal(out.completion.pct, 100);
    assert.equal(w.profile_pct, 100);

    // Invalid code 999999 excluded cleanly; valid directory NAICS codes inserted into worker_matches
    const jobMatches = await matching.opportunities(db, 'worker', 3);
    assert.deepEqual(jobMatches.codes, ['237130', '238210']);
    assert.equal(jobMatches.matches.length, 1);
    assert.equal(jobMatches.matches[0].id, 'job-substation-1');
    assert.equal(jobMatches.matches[0].score, 100);
});

test('updated profile and document EJS templates render percentage complete and immediate NAICS matches cleanly', async () => {
    const viewsRoot = path.join(__dirname, '..', 'views');
    const completion = { pct: 93, completed: 13, total: 14, missing: ['Certifications'] };
    const matchResult = {
        codes: ['237130', '238210'],
        matches: [{ id: 'opp-1', title: 'Regional Fiber Conduit RFQ', matched: ['237130'], score: 100, due_date: '2099-05-01' }]
    };
    const naicsDirectory = [{ code: '237130', description: 'Power & Communication Line Construction' }];
    const doc = { id: 'doc-uuid-1', original_name: 'statement.pdf', size_bytes: 40960, created_at: new Date().toISOString() };

    const bizProfileHtml = await ejs.renderFile(path.join(viewsRoot, 'business', 'profile.ejs'), {
        title: 'My Profile',
        user: { id: 1, type: 'business' },
        csrfToken: 'test-csrf',
        uploadLimitMB: 10,
        flash: { type: 'success', message: 'Capability statement uploaded. Profile is 93% complete.' },
        business: {
            company_name: 'Apex LLC',
            contact_name: 'Marcus Vance',
            phone: '(214) 555-0184',
            business_type: 'LLC',
            certifications: ['DBE'],
            sam_registered: 'yes',
            sam_uei: 'J8K2M9N4P7Q1',
            naics_codes: ['237130', '238210'],
            service_description: 'Fiber and electrical infrastructure.',
            city: 'Dallas',
            state: 'TX',
            zip: '75201',
            service_radius: 'national',
            profile_pct: 93
        },
        capabilityDocument: doc,
        completion,
        matchResult,
        naicsDirectory,
        states: ['TX']
    });

    assert.match(bizProfileHtml, /93%/);
    assert.match(bizProfileHtml, /Remaining to reach 100%: Certifications/);
    assert.match(bizProfileHtml, /id="capability-statement"/);
    assert.match(bizProfileHtml, /statement\.pdf/);
    assert.match(bizProfileHtml, /Regional Fiber Conduit RFQ/);

    const docsHtml = await ejs.renderFile(path.join(viewsRoot, 'shared', 'documents.ejs'), {
        title: 'Capability Statement',
        user: { id: 1, type: 'business' },
        csrfToken: 'test-csrf',
        uploadLimitMB: 10,
        basePath: '/business',
        document: doc,
        completion,
        matchResult,
        naicsDirectory,
        flash: null
    });

    assert.match(docsHtml, /Profile Completion:/);
    assert.match(docsHtml, /93%/);
    assert.match(docsHtml, /Regional Fiber Conduit RFQ/);
    assert.match(docsHtml, /action="\/business\/documents\/autofill"/);
});

test('PDF parser handles name arrays, inline binary images, image streams, per-glyph Tm, Form XObjects, and ActualText without stalling', () => {
    const pageStream = [
        '[/PDF /Text /ImageC] [[1 2] /Nested] << /MCID 0 >> BDC',
        'BT',
        '/F1 12 Tf',
        '1 0 0 1 72 740 Tm (Pacific Crest Solutions LLC) Tj',
        // Per-glyph Tm positioning on the same Y coordinate (Canva / Illustrator style) must not split digits with spaces
        '1 0 0 1 72 720 Tm (5) Tj 1 0 0 1 78 720 Tm (4) Tj 1 0 0 1 84 720 Tm (1) Tj 1 0 0 1 90 720 Tm (6) Tj 1 0 0 1 96 720 Tm (1) Tj 1 0 0 1 102 720 Tm (1) Tj',
        '1 0 0 1 118 720 Tm (- Administrative Management Consulting) Tj',
        'ET',
        'EMC',
        // Outlined vector text rescued via /ActualText
        '/Span << /ActualText (UEI: K9M4P2R7T8W1) >> BDC 0 0 m 10 10 l S EMC',
        // Inline binary image containing misleading delimiter bytes
        'BI /W 2 /H 2 /CS /RGB /BPC 8 ID \x00[/<<TJ(999999)\xff EI',
        '/Fm0 Do'
    ].join('\n');

    // Form XObject defines its own /F1 with a custom ToUnicode CMap (0x01 -> 'S', 0x02 -> 'a', 0x03 -> 'n')
    const cmapStream = [
        '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
        '1 begincodespacerange <00> <FF> endcodespacerange',
        '4 beginbfchar',
        '<01> <004C>',
        '<02> <0041>',
        '<03> <002C>',
        '<04> <0020>',
        'endbfchar endcmap'
    ].join('\n');
    const formStream = [
        'BT /F1 11 Tf 1 0 0 1 72 698 Tm <0102> Tj',
        '/F2 11 Tf 1 0 0 1 72 680 Tm (Los Angeles, CA 90012 | DVBE | MWBE | CMAS | NYS OGS | NJSTART) Tj',
        '1 0 0 1 72 660 Tm (Primary Contact: Elena Morales | Phone: (213) 555-0192 | elena@pacificcrest.example) Tj',
        'ET'
    ].join('\n');

    // Binary image stream containing "BT ... Tj ... [/Trap] TJ" that would hang or pollute if scanned as text
    const fakeImageStream = 'BT (921110 GARBAGE) Tj [/DeviceCMYK << /K 1 >>] TJ ET';

    const rawPdf = [
        '%PDF-1.7',
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
        '3 0 obj << /Type /Page /Resources 4 0 R /Contents 5 0 R >> endobj',
        '4 0 obj << /Font << /F1 6 0 R >> /XObject << /Fm0 7 0 R /Im0 11 0 R >> >> endobj',
        `5 0 obj << /Length ${pageStream.length} >>\nstream\n${pageStream}\nendstream\nendobj`,
        '6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
        `7 0 obj << /Type /XObject /Subtype /Form /Resources << /Font << /F1 8 0 R /F2 6 0 R >> >> /Length ${formStream.length} >>\nstream\n${formStream}\nendstream\nendobj`,
        '8 0 obj << /Type /Font /Subtype /Type0 /ToUnicode 9 0 R >> endobj',
        `9 0 obj << /Length ${cmapStream.length} >>\nstream\n${cmapStream}\nendstream\nendobj`,
        `11 0 obj << /Type /XObject /Subtype /Image /Width 10 /Height 10 /BitsPerComponent 8 /Length ${fakeImageStream.length} >>\nstream\n${fakeImageStream}\nendstream\nendobj`,
        '%%EOF'
    ].join('\n');

    const started = Date.now();
    const extractedText = parser.extractPdfText(Buffer.from(rawPdf, 'latin1'));
    const elapsedMs = Date.now() - started;

    assert.ok(elapsedMs < 250, `PDF extraction took too long (${elapsedMs}ms)`);
    assert.doesNotMatch(extractedText, /921110|GARBAGE/);
    assert.match(extractedText, /Pacific Crest Solutions LLC/);
    assert.match(extractedText, /541611 - Administrative Management Consulting/);
    assert.match(extractedText, /UEI: K9M4P2R7T8W1/);
    assert.match(extractedText, /LA/);

    const parsed = parser.parseCapabilityStatement(extractedText, { knownNaics: new Set() });
    assert.equal(parsed.company_name, 'Pacific Crest Solutions LLC');
    assert.equal(parsed.sam_uei, 'K9M4P2R7T8W1');
    assert.equal(parsed.sam_registered, 'yes');
    assert.deepEqual(parsed.naics_codes, ['541611']);
    assert.equal(parsed.city, 'Los Angeles');
    assert.equal(parsed.state, 'CA');
    assert.equal(parsed.zip, '90012');
    assert.equal(parsed.contact_name, 'Elena Morales');
    assert.equal(parsed.phone, '(213) 555-0192');
    assert.equal(parsed.email, 'elena@pacificcrest.example');
    assert.ok(parsed.business_certifications.includes('sdvosb'));
    assert.ok(parsed.business_certifications.includes('mbe'));
    assert.ok(parsed.business_certifications.includes('wbe'));
    assert.match(parsed.contract_vehicles, /California CMAS/);
    assert.match(parsed.contract_vehicles, /NYS OGS/);
    assert.match(parsed.contract_vehicles, /NJSTART/);
});

test('large images are not decompressed while reading PDF text', () => {
    const zlib = require('zlib');
    const cp = require('../server/services/capability-parser');
    const image = zlib.deflateSync(Buffer.alloc(15 * 1024 * 1024));
    const content = Buffer.from('BT /F1 12 Tf 72 720 Td (NAICS Codes: 513210, 518210) Tj ET');
    const pdf = Buffer.concat([
        Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'),
        ...Array.from({ length: 20 }, (_, i) => Buffer.concat([
            Buffer.from(`${i + 2} 0 obj\n<< /Type /XObject /Subtype /Image /Width 1000 /Height 5000 /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.length} >>\nstream\n`),
            image, Buffer.from('\nendstream\nendobj\n')])),
        Buffer.from(`30 0 obj\n<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('\nendstream\nendobj\n'),
        Buffer.from('31 0 obj\n<< /Type /Page /Contents 30 0 R /Resources << /Font << /F1 1 0 R >> >> >>\nendobj\ntrailer\n<< >>\n%%EOF\n')
    ]);
    const before = process.memoryUsage().external;
    const started = Date.now();
    const text = cp.extractPdfText(pdf);
    assert.match(text, /513210, 518210/);
    assert.ok(Date.now() - started < 1000, 'read quickly');
    assert.ok(process.memoryUsage().external - before < 64 * 1024 * 1024, 'did not inflate the images');
});

test('letter-spaced NAICS codes and Information-sector codes are recognized', () => {
    const cp = require('../server/services/capability-parser');
    const parsed = cp.parseCapabilityStatement('NAICS Codes\n513210 – Software Publishers\n54151 1 – Custom Computer Programming\nPhone: (214) 555-0100', {});
    assert.deepEqual(parsed.naics_codes, ['513210', '541511']);
    const directory = require('../server/services/naics-directory').CODES;
    assert.equal(Object.keys(directory).length, 1012);
    assert.equal(directory['513210'], 'Software Publishers');
    assert.ok(Object.keys(directory).filter(code => code.startsWith('51')).length > 20);
});
