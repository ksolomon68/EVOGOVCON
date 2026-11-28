'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateReadiness } = require('../server/services/business-readiness');

test('evaluateReadiness scores getting-started, partial, and contract-ready businesses accurately', () => {
    const starter = evaluateReadiness({ company_name: 'Starter Co' }, false, {});
    assert.equal(starter.score, 8);
    assert.equal(starter.level, 'Getting Started');
    assert.equal(starter.samReady, false);
    assert.equal(starter.nextSteps.length, 3);

    const partial = evaluateReadiness({
        company_name: 'Partial LLC',
        contact_name: 'Jane Doe',
        phone: '512-555-0100',
        city: 'Austin',
        state: 'TX',
        service_description: 'Electrical contracting',
        naics_codes: JSON.stringify(['238210']),
        sam_registered: 'yes',
        sam_uei: ''
    }, false, { federal: ['sam-register', 'uei-number', 'naics-identify', 'cage-code'] });
    assert.equal(partial.score, 50);
    assert.equal(partial.level, 'Getting Started');
    assert.equal(partial.samReady, false);

    const ready = evaluateReadiness({
        company_name: 'Ready Electric LLC',
        contact_name: 'Jane Doe',
        phone: '512-555-0100',
        city: 'Austin',
        state: 'TX',
        service_description: 'Commercial and federal electrical contracting',
        naics_codes: ['238210', '237130'],
        sam_registered: 'yes',
        sam_uei: 'K7M4P9Q2L8N1',
        certifications: ['HUB', 'WOSB'],
        capability_statement_generated_at: '2026-01-01T00:00:00Z'
    }, true, {
        federal: ['a', 'b', 'c', 'd', 'e'],
        state: ['a', 'b', 'c', 'd'],
        subcontractor: ['a', 'b', 'c']
    });
    assert.equal(ready.score, 100);
    assert.equal(ready.level, 'Contract Ready');
    assert.equal(ready.samReady, true);
    assert.equal(ready.nextSteps.length, 0);
});
