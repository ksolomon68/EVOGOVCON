'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const capabilityParser = require('../server/services/capability-parser');
const capabilityPdf = require('../server/services/capability-pdf');
const liveBoard = require('../server/services/live-board');

const viewsDir = path.join(__dirname, '..', 'views');

test('default layout removes dead blocking license-gate.js and embeds SSR CMS bootstrap', async () => {
    const rawLayout = fs.readFileSync(path.join(viewsDir, 'layouts', 'default.ejs'), 'utf8');
    assert.doesNotMatch(rawLayout, /primereachgov\.com\/license-gate\.js/);

    const html = await ejs.renderFile(path.join(viewsDir, 'layouts', 'default.ejs'), {
        title: 'Home',
        activePage: 'home',
        cmsPageSlug: 'index',
        cmsGlobal: { site: { tagline: 'Connect the Contract. Build the Future.' } },
        cmsPageData: { sections: [{ id: 'hero', fields: { eyebrow: 'TEST EYEBROW' } }] },
        csrfToken: 'csrf-123',
        body: '<p>Main content</p>'
    });
    assert.doesNotMatch(html, /license-gate\.js/);
    assert.match(html, /id="evo-cms-bootstrap"/);
    assert.match(html, /TEST EYEBROW/);
});

test('nav highlights active state on Opportunities and Partners', async () => {
    const oppsNav = await ejs.renderFile(path.join(viewsDir, 'partials', 'nav.ejs'), {
        activePage: 'opportunities',
        user: null
    });
    assert.match(oppsNav, /href="\/opportunities"\s+class="active"\s+aria-current="page"/);

    const partnersNav = await ejs.renderFile(path.join(viewsDir, 'partials', 'nav.ejs'), {
        activePage: 'partners',
        user: null
    });
    assert.match(partnersNav, /href="\/partners"\s+class="active"\s+aria-current="page"/);
});

test('capability-statement template renders array NAICS descriptions, certifications, and 1-click save PDF form', async () => {
    const html = await ejs.renderFile(path.join(viewsDir, 'business', 'capability-statement.ejs'), {
        cfg: { baseUrl: 'https://evogovcon.com', domain: 'evogovcon.com' },
        csrfToken: 'csrf-tok',
        capabilityDocument: null,
        business: {
            company_name: 'Lone Star Grid LLC',
            business_type: 'llc',
            years_in_business: 8,
            contact_name: 'Dana Cruz',
            phone: '512-555-0199',
            email: 'dana@lonestargrid.example',
            city: 'Austin',
            state: 'TX',
            zip: '78701',
            sam_uei: 'LSG123456789',
            sam_registered: 'yes',
            service_radius: 'regional',
            service_description: 'Substation electrical construction and fiber splicing.',
            certifications: ['dbe', 'hub', 'none'],
            naics_codes: ['238210', '237130']
        },
        naicsDetails: [
            { code: '238210', description: 'Electrical Contractors and Other Wiring Installation Contractors' },
            { code: '237130', description: 'Power and Communication Line and Related Structures Construction' }
        ]
    });

    assert.match(html, /Electrical Contractors and Other Wiring Installation Contractors/);
    assert.match(html, /Power and Communication Line and Related Structures Construction/);
    assert.match(html, /DBE/);
    assert.match(html, /HUB/);
    assert.doesNotMatch(html, />NONE</);
    assert.match(html, /Regional \(statewide\)/);
    assert.match(html, /action="\/business\/capability-statement\/save-pdf"/);
});

test('generateBusinessCapabilityPdf produces a selectable-text PDF that round-trips through capabilityParser', async () => {
    const pdfBuffer = await capabilityPdf.generateBusinessCapabilityPdf({
        company_name: 'Brazos Fiber Contractors LLC',
        business_type: 'llc',
        years_in_business: 6,
        contact_name: 'Marcus Vance',
        phone: '(713) 555-0148',
        email: 'marcus@brazosfiber.example',
        city: 'Houston',
        state: 'TX',
        zip: '77002',
        sam_uei: 'BRZ987654321',
        sam_registered: 'yes',
        service_radius: 'national',
        service_description: 'Underground fiber optic splicing, directional boring, and broadband infrastructure deployment across public corridors.',
        certifications: ['dbe', 'sdvosb', 'hubzone'],
        naics_codes: ['237130', '517311']
    }, {
        '237130': 'Power and Communication Line Construction',
        '517311': 'Wired Telecommunications Carriers'
    });

    assert.ok(Buffer.isBuffer(pdfBuffer) && pdfBuffer.length > 500);
    const text = capabilityParser.extractPdfText(pdfBuffer);
    const parsed = capabilityParser.parseCapabilityStatement(text, { knownNaics: ['237130', '517311'] });
    assert.equal(parsed.hasText, true);
    assert.equal(parsed.sam_uei, 'BRZ987654321');
    assert.deepEqual(parsed.naics_codes, ['237130', '517311']);
    assert.ok(parsed.business_certifications.includes('dbe'));
    assert.ok(parsed.business_certifications.includes('sdvosb'));
    assert.ok(parsed.business_certifications.includes('hubzone'));
});

test('registration and profile align all 10 certifications, strip none, and wire NAICS autocomplete + quick-start PDF', async () => {
    assert.deepEqual(capabilityParser.cleanCertifications(['DBE', 'none', 'HUBZone', 'AABE', 'dbe', '']), ['dbe', 'hubzone', 'aabe']);

    const regStep1 = await ejs.renderFile(path.join(viewsDir, 'business', 'register.ejs'), {
        step: 1,
        csrfToken: 'csrf-qs',
        values: {},
        errors: []
    });
    assert.match(regStep1, /action="\/business\/register\/quick-start"/);
    assert.match(regStep1, /enctype="multipart\/form-data"/);

    const regStep2 = await ejs.renderFile(path.join(viewsDir, 'business', 'register.ejs'), {
        step: 2,
        csrfToken: 'csrf-qs',
        naicsDirectory: [{ code: '238210', description: 'Electrical Contractors' }],
        values: { certifications: ['hubzone', 'aabe'], naics_codes_json: '["238210"]' },
        errors: []
    });
    const profileHtml = await ejs.renderFile(path.join(viewsDir, 'business', 'profile.ejs'), {
        csrfToken: 'csrf-p',
        user: { id: 1, type: 'business' },
        business: { company_name: 'Test Co', certifications: ['hubzone', 'aabe'], naics_codes: ['238210'], profile_pct: 80 },
        naicsDirectory: [{ code: '238210', description: 'Electrical Contractors' }],
        states: ['TX']
    });

    const expectedCerts = ['dbe', 'mbe', 'wbe', 'hub', 'hubzone', 'sdvosb', '8a', 'vosb', 'sbe', 'aabe'];
    for (const cert of expectedCerts) {
        assert.match(regStep2, new RegExp(`name="certifications"\\s+value="${cert}"`), `register missing ${cert}`);
        assert.match(profileHtml, new RegExp(`name="certifications"\\s+value="${cert}"`), `profile missing ${cert}`);
    }
    assert.doesNotMatch(regStep2, /name="certifications"\s+value="none"/);
    assert.match(regStep2, /id="naics-directory-data"/);
    assert.match(regStep2, /\/js\/naics-autocomplete\.js/);
    assert.match(profileHtml, /id="naics-directory-data"/);
    assert.match(profileHtml, /\/js\/naics-autocomplete\.js/);
});

test('opportunity-detail renders inline application form with capability statement notice and submitted state', async () => {
    const opp = {
        id: 'opp-42',
        title: 'Substation Upgrade Package',
        listing_type: 'opportunity',
        posted_by_type: 'prime',
        posted_by_name: 'Apex Civil Prime',
        status: 'published',
        category_name: 'Electrical',
        district_name: 'Dallas, TX',
        scope_summary: 'Install medium-voltage switchgear.'
    };
    const openHtml = await ejs.renderFile(path.join(viewsDir, 'shared', 'opportunity-detail.ejs'), {
        opp,
        attachments: [],
        publisherProfile: { id: 4, type: 'prime' },
        canSave: true,
        canApply: true,
        isSaved: false,
        existingApplication: null,
        capabilityDocument: { id: 'doc-1', original_name: 'lone-star-cap.pdf' },
        csrfToken: 'csrf-apply',
        returnPath: '/opportunities/opp-42',
        basePath: '/business'
    });
    assert.match(openHtml, /id="apply-form"/);
    assert.match(openHtml, /action="\/business\/applications\/apply"/);
    assert.match(openHtml, /lone-star-cap\.pdf/);

    const appliedHtml = await ejs.renderFile(path.join(viewsDir, 'shared', 'opportunity-detail.ejs'), {
        opp,
        attachments: [],
        publisherProfile: null,
        canSave: true,
        canApply: true,
        isSaved: true,
        existingApplication: { id: 9, status: 'under_review' },
        capabilityDocument: null,
        csrfToken: 'csrf-apply',
        returnPath: '/opportunities/opp-42',
        basePath: '/business'
    });
    assert.match(appliedHtml, /Application Submitted \(under review\)/);
    assert.doesNotMatch(appliedHtml, /id="apply-form"/);
});

test('directory-profile renders SAM.gov status, service radius, and inline Request Connection form', async () => {
    const html = await ejs.renderFile(path.join(viewsDir, 'shared', 'directory-profile.ejs'), {
        csrfToken: 'csrf-conn',
        profile: {
            id: 17,
            type: 'business',
            name: 'Trinity Civil LLC',
            city: 'Fort Worth',
            state: 'TX',
            description: 'Heavy civil and utility trenching.',
            naics: ['237130'],
            certifications: ['dbe', 'hub'],
            sam_registered: 'yes',
            sam_uei: 'TRIN12345678',
            service_radius: 'regional'
        },
        document: { id: 'doc-77' },
        isSelf: false,
        canConnect: true,
        connectionRel: null,
        viewerPortal: 'prime'
    });

    assert.match(html, /SAM\.gov Status/);
    assert.match(html, /TRIN12345678/);
    assert.match(html, /Regional \(statewide\)/);
    assert.match(html, /action="\/prime\/connect"/);
    assert.match(html, /class="directory-contact-form"/);
    assert.match(html, /Send connection request/);
});

test('live-board snapshot caches per db handle and invalidates cleanly', async () => {
    let calls = 0;
    const mockDb = {
        async execute() {
            calls++;
            return [[{ id: '1', title: 'Test RFQ', due_date: '2099-06-01', naics_codes: '["238210"]' }]];
        }
    };
    const first = await liveBoard.snapshot(mockDb);
    const second = await liveBoard.snapshot(mockDb);
    assert.equal(calls, 1);
    assert.equal(first.total, 1);
    assert.equal(second.total, 1);

    liveBoard.invalidate();
    await liveBoard.snapshot(mockDb);
    assert.equal(calls, 2);
});

test('opportunities-search renders full-width card feed, source pills, NAICS match highlight, and slide-out drawer', async () => {
    const html = await ejs.renderFile(path.join(viewsDir, 'shared', 'opportunities-search.ejs'), {
        opportunities: [
            {
                id: 'sam-1',
                title: 'Fort Cavazos Substation Modernization',
                source: 'sam',
                posted_by_name: 'Dept. of the Army',
                district_name: 'Killeen, TX',
                codes: ['238210', '237130'],
                certifications: 'SDVOSB, Small Business',
                estimated_value: '$1.4M',
                remaining: '6 days left',
                when: 'Jan 15, 2030',
                closing: true,
                scope_summary: 'Replace medium-voltage breakers and fiber telemetry.',
                external_url: 'https://sam.gov/opp/1',
                canSave: true,
                eligible: false
            },
            {
                id: 'rfq-2',
                title: 'Dallas Corridor Fiber Splicing Subcontract',
                source: null,
                posted_by_name: 'Lone Star Prime',
                district_name: 'Dallas, TX',
                codes: ['237130'],
                certifications: 'DBE, HUB',
                estimated_value: '$320,000',
                remaining: '14 days left',
                when: 'Jan 23, 2030',
                closing: false,
                scope_summary: 'Splice 144-count single-mode fiber along I-35E.',
                canSave: true,
                eligible: true
            }
        ],
        memberCodes: ['237130'],
        user: { id: 5, type: 'business' },
        csrfToken: 'csrf-board',
        basePath: '/business',
        savedIds: ['sam-1'],
        appliedIds: [],
        workLocation: require('../server/services/work-location'),
        filters: { source: '', location: 'Portland', state: 'OR' }
    });

    assert.match(html, /class="opp-feed"/);
    assert.match(html, /SAM\.gov Federal/);
    assert.match(html, /Prime RFQ/);
    assert.match(html, /opp-naics-chip is-match">NAICS 237130/);
    assert.match(html, /id="opp-drawer"/);
    assert.match(html, /opp-source-tabs/);
    assert.match(html, /State &amp; Local Open Data/);
    assert.match(html, /name="state"/);
    assert.match(html, /name="location" value="Portland"/);
    assert.match(html, /value="OR" selected>Oregon/);
    assert.match(html, /location=Portland&amp;state=OR/);
    assert.match(html, /Texas/);
    assert.match(html, /California/);
    assert.match(html, /New York/);
    assert.match(html, /New Jersey/);
    assert.match(html, /Florida/);
});

test('5-state checklists and business directory state filter render cleanly across TX, CA, NY, NJ, FL', async () => {
    const caDashHtml = await ejs.renderFile(path.join(viewsDir, 'business', 'dashboard.ejs'), {
        business: { id: 2, company_name: 'Golden Gate Civil LLC', state: 'CA', profile_pct: 85 },
        autoMatches: { codes: ['237310'], matches: [] },
        checklistByTrack: {},
        connections: [],
        naicsDetails: [],
        csrfToken: 'csrf-dash'
    });
    assert.match(caDashHtml, /State \(California\)/);
    assert.match(caDashHtml, /Cal eProcure/);

    const nyLaborChecklistHtml = await ejs.renderFile(path.join(viewsDir, 'labor', 'checklist.ejs'), {
        worker: { id: 4, state: 'NY' },
        checklistByTrack: {},
        csrfToken: 'csrf-labor'
    });
    assert.match(nyLaborChecklistHtml, /New York State/);
    assert.match(nyLaborChecklistHtml, /NYS MWBE/);

    const primeSearchHtml = await ejs.renderFile(path.join(viewsDir, 'prime', 'search-businesses.ejs'), {
        prime: { id: 1, tier: 'pro' },
        filters: { state: 'NJ', cert: ['sdvosb'] },
        results: [],
        csrfToken: 'csrf-prime'
    });
    assert.match(primeSearchHtml, /Core Coverage States/);
    assert.match(primeSearchHtml, /<option value="NJ" selected>New Jersey \(NJ\)<\/option>/);
    assert.match(primeSearchHtml, /Florida \(FL\)/);
});

