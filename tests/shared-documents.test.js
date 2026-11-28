'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateFile, MAX_BYTES } = require('../server/services/shared-documents');
const { canCommunicate, projectRelationship, recipients } = require('../server/services/role-connections');

test('shared-documents validates allowed document types, magic bytes, and size limits', () => {
    const validPdf = {
        originalname: 'subcontract-agreement.pdf',
        mimetype: 'application/pdf',
        size: 64,
        buffer: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
    };
    const pdfResult = validateFile(validPdf);
    assert.equal(pdfResult.ext, '.pdf');
    assert.equal(pdfResult.mime, 'application/pdf');
    assert.equal(pdfResult.safeName, 'subcontract-agreement.pdf');

    const validCsv = {
        originalname: 'bid-schedule.csv',
        mimetype: 'text/csv',
        size: 20,
        buffer: Buffer.from('item,qty\nconduit,10\n')
    };
    assert.equal(validateFile(validCsv).ext, '.csv');

    const badHtml = {
        originalname: 'xss.html',
        mimetype: 'text/html',
        size: 29,
        buffer: Buffer.from('<script>alert(1)</script>')
    };
    assert.ok(validateFile(badHtml).error);

    const fakePdf = {
        originalname: 'fake.pdf',
        mimetype: 'application/pdf',
        size: 20,
        buffer: Buffer.from('not-a-pdf-header')
    };
    assert.ok(validateFile(fakePdf).error);

    const tooLarge = {
        originalname: 'huge.pdf',
        mimetype: 'application/pdf',
        size: MAX_BYTES + 1,
        buffer: Buffer.from('%PDF-1.4\n%%EOF\n')
    };
    assert.ok(validateFile(tooLarge).error);
});

test('role-connections allows communication for accepted links and approved/awarded project matches', async () => {
    const mockDb = {
        async execute(sql) {
            if (sql.includes('FROM role_connections WHERE left_type=?')) {
                return [[], []];
            }
            if (sql.includes('FROM applications a')) {
                return [[{ opportunity_id: 'opp-1', opportunity_title: 'Highway Electrical', status: 'awarded' }], []];
            }
            return [[], []];
        }
    };
    assert.equal(await canCommunicate(mockDb, { type: 'business', id: 1 }, { type: 'prime', id: 2 }), true);
    assert.equal(await canCommunicate(mockDb, { type: 'worker', id: 1 }, { type: 'prime', id: 2 }), false);
    const rel = await projectRelationship(mockDb, { type: 'business', id: 1 }, { type: 'prime', id: 2 });
    assert.equal(rel.opportunity_id, 'opp-1');
});

test('recipients includes project partners alongside accepted connections', async () => {
    const mockDb = {
        async execute(sql) {
            if (sql.includes('FROM role_connections WHERE')) return [[], []];
            if (sql.includes('FROM applications a')) {
                return [[{ applicant_type: 'business', applicant_id: 5, posted_by_type: 'prime', posted_by: 9, title: 'Bridge Rehab' }], []];
            }
            if (sql.includes('FROM primes WHERE id=?')) {
                return [[{ id: 9, company_name: 'Apex Prime', active: 1 }], []];
            }
            if (sql.includes('FROM admins')) return [[], []];
            return [[], []];
        }
    };
    const list = await recipients(mockDb, { type: 'business', id: 5 });
    assert.equal(list.length, 1);
    assert.equal(list[0].type, 'prime');
    assert.equal(list[0].id, 9);
    assert.match(list[0].label, /Project: Bridge Rehab/);
});
