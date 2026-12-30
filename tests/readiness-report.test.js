'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {build,targets}=require('../server/services/readiness-report');
const {evaluateReadiness}=require('../server/services/business-readiness');

test('business scoring stays aligned with the center and separates unknowns from zero ratings',()=>{
    const business={company_name:'Example',naics_codes:['238210'],sam_registered:'yes'};
    const tracks={state:['a','b','c','d']};
    const r=build('business',business,['238210'],true,tracks,{finance:0,performance:3},[]);
    assert.equal(r.score,evaluateReadiness(business,true,tracks).score);
    assert.equal(r.rated,2);
    assert.deepEqual(r.weak.map(c=>c.key),['finance']);
    assert.equal(r.plan.length,4);
    assert.equal(r.plan[1][2],r.weak[0].action);
});
test('research targets use exact codes, work locations and distinct named publishers',()=>{
    const listing={district:'TX',naics_codes:'238210',posted_by_name:'County'};
    const rows=[listing,{...listing,posted_by_name:'county'}, {...listing,district:'CA'}, {...listing,naics_codes:'23821'},{...listing,posted_by_name:null}];
    const buyers=targets(rows,['238210'],['TX']);
    assert.equal(buyers.length,1);
    assert.equal(buyers[0].count,2);
});
