'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize } = require('../server/services/member-report');
const now = Date.parse('2030-06-01T00:00:00Z');
const rows = [
    {id:'a',district:'NJ',posted_by_name:'County',naics_codes:'238210',added_ms:now-500,due_date:'2030-06-03'},
    {id:'b',district:'NY',posted_by_name:'City',naics_codes:'238210'},
    {id:'c',district:'NJ',posted_by_name:'County',naics_codes:'23821'},
    {id:'d',district:'US',posted_by_name:'Agency',naics_codes:'["238210","238220"]'}
];

test('report applies exact codes, coverage, rolling dates and independent list filters',()=>{
    const r=summarize(rows,['238210'],['NJ'],{filter:'closing'},now);
    assert.deepEqual([r.market,r.matches,r.recent,r.closing,r.total],[3,2,1,1,2]);
    assert.deepEqual(r.items.map(i=>i.id),['a']);
    const all=summarize(rows,['238210'],['NJ'],{scope:'market'},now);
    assert.deepEqual(all.buyers,[['County',2],['Agency',1]]);
    assert.equal(all.total,3);
});
test('uncoded accounts see labeled market totals and pages stay in bounds',()=>{
    const r=summarize(Array(3).fill(rows).flat(),[],[],{page:'9'},now);
    assert.equal(r.personal,false);
    assert.equal(r.matches,0);
    assert.equal(r.page,2);
    assert.equal(r.items.length,2);
});
