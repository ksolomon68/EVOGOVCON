'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');
const path = require('node:path');
const {listing,snapshot} = require('../server/services/live-board');
const {openSql} = require('../server/services/opportunity-lifecycle');
const render = (file,data)=>ejs.renderFile(path.join(__dirname,'../views',file+'.ejs'),data);
const now = Date.parse('2030-01-01T12:00:00Z');

test('closing window uses UTC including the last second of the posted minute',()=>{
    const at = (due_date,due_time)=>listing({due_date,due_time},now);
    assert.equal(at('2030-01-08','11:59').closing,true);
    assert.equal(at('2030-01-08','12:00').closing,false);
    assert.equal(at('2030-01-01','11:59').remaining,'Closed');
    assert.equal(at('2030-01-01','12:00').remaining,'Due today');
    assert.equal(at('2030-01-02').remaining,'Due tomorrow');
    assert.equal(at(null).closing,false);
});

test('snapshot uses published open contracts, deduplicates codes and limits upcoming links',async()=>{
    const board=await snapshot({execute:async sql=>{
        assert.ok(sql.includes(openSql));
        assert.match(sql,/listing_type='opportunity'/);
        return [[{naics_codes:'238210,541512'},...[1,2,3,4].map(id=>({
            id,title:'Example '+id,due_date:'2099-01-0'+id,naics_codes:'["238210"]'
        }))]];
    }});
    assert.equal(board.total,5);
    assert.equal(board.distinct,2);
    assert.deepEqual(board.next.map(item=>item.id),[1,2,3]);
    const html=await render('index',{board});
    assert.match(html,/board=contracts&amp;view=2/);
    assert.doesNotMatch(html.split('<template>')[0],/Example 4/);
    assert.match(html,/<template>[\s\S]*Example 4[\s\S]*<\/template>/);
    assert.match(html,/data-play/);
    assert.doesNotMatch(await render('index',{board:{...board,rotation:[]}}),/data-play/);
    assert.match(await render('index',{board:null}),/Visit the board/);
});

test('board preserves filters, selection and authorized form state',async()=>{
    const item=listing({id:'a',title:'Power & light',naics_codes:'["238210"]',external_url:'javascript:void(0)'});
    const view='shared/opportunities-search';
    const html=await render(view,{opportunities:[{...item,eligible:true,canSave:true},{...item,id:'b',eligible:true,canSave:true}],
        selected:'b',user:{type:'business'},csrfToken:'token',basePath:'/business',
        filters:{mine:true,q:'fiber'},savedIds:['b'],appliedIds:['a']});
    assert.match(html,/q=fiber&amp;mine=1&amp;view=b/);
    assert.match(html,/aria-pressed="true"/);
    assert.match(html,/Application Submitted/);
    assert.match(html,/Power &amp; light/);
    assert.match(html,/NAICS 238210/);
    assert.equal(html.split('action="/business/applications/apply"').length,2);
    assert.doesNotMatch(html,/javascript:void/);
    const guest=await render(view,{opportunities:[item]});
    assert.doesNotMatch(guest,/saved\/toggle|applications\/apply/);
    assert.match(guest,/Create free account to view/);
    assert.match(guest,/\/business\/register\?next=%2Fopportunities%3F/);
    assert.match(guest,/\/login\?next=%2Fopportunities%3F/);
    const preview=await render(view,{selected:'a',opportunities:[{...item,external_url:'https://sam.gov/x',scope_summary:'word '.repeat(80)+'END-OF-SCOPE'}]});
    assert.doesNotMatch(preview,/sam\.gov\/x|Official posting|View Details|board-detail|opp-drawer|END-OF-SCOPE/);
    assert.match(await render(view,{}),/No listings found/);
});

test('certifications stored as a list read as plain text',()=>{
    for (const [value,text] of [['[]',''],['["DBE","HUB"]','DBE, HUB'],['DBE','DBE'],[null,'']]) assert.equal(listing({id:'a',certifications:value}).certifications,text);
});

test('businesses can bookmark imported contracts and must apply through the agency',async()=>{
    const policy = require('../server/services/role-policy');
    const row = {id:'sam-123',title:'Agency notice',posted_by_type:'external',
        listing_type:'opportunity',external_url:'https://sam.gov/',source:'sam'};
    assert.equal(policy.canSave('business',row),true);
    assert.equal(policy.canSave('worker',row),false);
    assert.equal(policy.canApply('business',row),false);
    const html = await render('shared/opportunities-search',{
        opportunities:[{...listing(row),canSave:true,eligible:false}],
        user:{type:'business'},csrfToken:'token',basePath:'/business'
    });
    assert.match(html,/saved\/toggle/);
    assert.match(html,/Official posting/);
    assert.doesNotMatch(html,/applications\/apply/);
});
