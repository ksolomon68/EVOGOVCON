'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { workStates, inState } = require('../server/services/work-location');
const validate = require('../server/services/listing-validation');
const { listing } = require('../server/services/live-board');
const matching = require('../server/services/naics-matching');

test('structured locations take precedence and legacy labels use complete state suffixes', () => {
    assert.deepEqual(workStates({district:'nj',district_name:'West New York, NJ'}),['NJ']);
    assert.equal(inState({district_name:'West New York, NJ'},'NY'),false);
    assert.equal(inState({district_name:'Newark, New Jersey'},'NJ'),true);
    assert.equal(inState({district:'dfw'},'TX'),true);
    assert.deepEqual(workStates({district_name:'Miami'}),[]);
    assert.equal(inState({district:'US'},'CA'),true);
    assert.equal(inState({district:'NY,NJ'},'NJ'),true);
});
test('posting a city requires work states and rejects mixed nationwide selections', () => {
    const post = {title:'Bid',scope_summary:'Roads',category:'Civil',district_name:'Miami',status:'draft'};
    assert.match(validate(post).error,/work states/);
    assert.equal(validate({...post,work_state:'fl'}).data.district,'FL');
    assert.equal(validate({...post,work_state:['NJ','NY']}).data.district,'NJ,NY');
    assert.ok(validate({...post,work_state:['US','CA']}).error);
});
test('the California deadline uses agency calendar days and handles daylight saving time', () => {
    const item = listing({source:'caltrans',due_date:'2027-03-10',due_time:'01:00'}, Date.parse('2027-03-09T20:00Z'));
    assert.match(item.when,/Mar 9, 2027.*5:00 PM PST/);
    assert.equal(item.remaining,'Due today');
    assert.equal(item.instant,'2027-03-10T01:00:00.000Z');
    assert.match(listing({source:'caltrans',due_date:'2027-07-10',due_time:'01:00'}).when,/6:00 PM PDT/);
    assert.equal(listing({due_date:'2027-03-10'}).instant,'');
});
test('automatic matches respect work states and include nationwide contracts', async () => {
    const rows = ['CA','NY,NJ','US'].map(district => ({district,title:district,naics_codes:'237130'}));
    const db = {execute:async sql => {
        if(sql.includes('work_preferences')) return [[{states:'NJ'}]];
        if(sql.includes('businesses')) return [[{naics_codes:'237130'}]];
        return [rows];
    }};
    const result = await matching.opportunities(db,'business',1);
    assert.deepEqual(result.matches.map(row=>row.district),['NY,NJ','US']);
});
