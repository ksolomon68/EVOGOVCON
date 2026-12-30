'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { signToken } = require('../server/middleware/auth');
const port = Number(process.env.TEST_PORT || 3102);
const base = `http://127.0.0.1:${port}`;
const { spawn } = require('node:child_process');
let server;
let serverLog = '';
let db;
const clients = {};
function client(type,id,extra={}) {
    let cookie=`evo_token=${signToken({type,id,email:`test-${type}@example.invalid`,name:`Test ${type}`,...extra})}`;
    let csrf;
    return {
        async request(url,options={}) {
            const res=await fetch(base+url,{redirect:'manual',...options,headers:{cookie,...options.headers}});
            const session=res.headers.getSetCookie().find(c=>c.startsWith('connect.sid='));
            if(session)cookie=`${cookie.split('; connect.sid=')[0]}; ${session.split(';')[0]}`;
            return res;
        },
        async page(url) {const res=await this.request(url);const text=await res.text();csrf=text.match(/name="_csrf" value="([^"]+)"/)?.[1] || csrf;return {res,text};},
        async post(url,data={}) {return this.request(url,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({_csrf:csrf,...data})});},
        async upload(portal,bytes,name='statement.pdf',mime='application/pdf') {
            const form=new FormData();form.set('_csrf',csrf);form.set('statement',new Blob([bytes],{type:mime}),name);
            return this.request(`/${portal}/documents`,{method:'POST',body:form});
        }
    };
}
const pdf=Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
before(async()=>{
    const database=process.env.TEST_DB_NAME || 'evoconnect_test';
    assert.match(database,/_test$/);
    server=spawn(process.execPath,['server/index.js'],{cwd:require('node:path').join(__dirname,'..'),env:{...process.env,NODE_ENV:'development',PORT:String(port),DB_HOST:process.env.DB_HOST || '127.0.0.1',DB_USER:process.env.DB_USER || 'dev',DB_NAME:database,CAPABILITY_STORAGE_DIR:`/tmp/evo-capabilities-${port}`,SHARED_DOCS_STORAGE_DIR:`/tmp/evo-shared-docs-${port}`,CMS_ADMIN_PASSWORD:'Legacy-cms-fixture-secret',EMAIL_USER:'',EMAIL_PASSWORD:''},stdio:['ignore','pipe','pipe']});
    server.stdout.on('data',data=>{serverLog+=data;});server.stderr.on('data',data=>{serverLog+=data;});
    let ready=false;
    for(let i=0;i<100;i++){try{const r=await fetch(base+'/api/health');if((await r.json()).status==='ok'){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
    assert.ok(ready,serverLog);
    db=await mysql.createConnection({host:process.env.DB_HOST || '127.0.0.1',user:process.env.DB_USER || 'dev',password:process.env.DB_PASSWORD,database:process.env.TEST_DB_NAME || 'evoconnect_test'});
    // Dedicated test schema; never run destructive fixtures against an app database.
    assert.match(process.env.TEST_DB_NAME || 'evoconnect_test',/_test$/);
    for(const table of ['shared_documents','performance_events','opportunity_attachments','capability_documents','applications','saved_opportunities','notifications','messages'])await db.execute(`DELETE FROM ${table}`);
    await db.execute("DELETE FROM opportunities WHERE id LIKE 'flagship-%' OR title LIKE 'Flagship %'");
    const [[admin]]=await db.execute('SELECT id FROM admins LIMIT 1');
    // The app no longer seeds demo members, so the suite provisions its own.
    await db.execute("INSERT INTO primes (company_name,contact_name,email,password_hash,phone,sam_uei,active,approved_at) VALUES ('Flagship fixture prime','Prime owner','flagship-prime@example.invalid','unused','0','TEST',1,NOW()) ON DUPLICATE KEY UPDATE active=1");
    await db.execute("INSERT INTO businesses (company_name,contact_name,email,password_hash,phone,business_type,certifications,sam_uei,sam_registered,naics_codes,service_description,city,state,zip,service_radius,profile_pct,status) VALUES ('Flagship fixture business','Business owner','flagship-business@example.invalid','unused','0','LLC','[\"DBE\",\"SBE\"]','FIXTURE12345','yes','[\"237130\"]','Fixture environmental and site services.','Austin','TX','78701','statewide',85,'active') ON DUPLICATE KEY UPDATE status='active'");
    await db.execute("INSERT INTO workers (full_name,email,password_hash,phone,trade_category,skills,certifications,years_experience,city,state,zip,travel_willingness,experience_summary,profile_pct,status) VALUES ('Flagship fixture worker','flagship-worker@example.invalid','unused','0','electrical','[\"Highway Lighting\"]','[\"OSHA 30\"]',10,'Houston','TX','77002','regional','Fixture electrical worker.',72,'active') ON DUPLICATE KEY UPDATE status='active'");
    const [[prime]]=await db.execute("SELECT id FROM primes WHERE email='flagship-prime@example.invalid'");
    // Reused test accounts must start each run with fresh monthly usage.
    await db.execute('UPDATE primes SET monthly_views_used=0,monthly_contacts_used=0 WHERE id=?',[prime.id]);
    const [[business]]=await db.execute("SELECT id FROM businesses WHERE email='flagship-business@example.invalid'");
    const [[worker]]=await db.execute("SELECT id FROM workers WHERE email='flagship-worker@example.invalid'");
    clients.admin=client('admin',admin.id);clients.prime=client('prime',prime.id);clients.business=client('business',business.id);clients.worker=client('worker',worker.id);
    await db.execute("UPDATE businesses SET naics_codes='[\"237130\"]' WHERE id=?",[business.id]);
    clients.primeId=prime.id;clients.businessId=business.id;clients.workerId=worker.id;clients.adminId=admin.id;
    const [other]=await db.execute("INSERT INTO primes (company_name,contact_name,email,password_hash,phone,sam_uei,active) VALUES ('Other owner','Other','flagship-other@example.invalid','unused','0','TEST',1) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)");
    clients.other=client('prime',other.insertId);clients.otherId=other.insertId;
    for(const [type,portal] of [['admin','admin'],['prime','prime'],['business','business'],['worker','labor'],['other','prime']])assert.equal((await clients[type].page(`/${portal}/documents`)).res.status,200);
});
after(async()=>{if(db)await db.end();if(server){server.kill();await new Promise(r=>server.once('exit',r));}});

test('public page views persist by page, exclude non-page traffic, and appear only in admin analytics', async () => {
    const fs = require('node:fs/promises');
    const path = require('node:path');
    const pagePath = `/analytics-fixture-${process.pid}`;
    const filename = path.join(__dirname, '..', 'public', pagePath.slice(1) + '.html');
    const headers = { 'user-agent': 'Mozilla/5.0 Public analytics test' };
    await fs.writeFile(filename, '<!doctype html><title>Analytics fixture</title><h1>Public fixture</h1>');
    try {
        const first = await fetch(base + pagePath + '.html?email=do-not-store@example.invalid', { headers });
        assert.equal(first.status, 200);
        const cookie = first.headers.getSetCookie().find(value => value.startsWith('evo_vid='));
        assert.ok(cookie, 'Successful public HTML starts a visit');
        await first.text();
        const returning = { ...headers, cookie: cookie.split(';')[0] };
        await (await fetch(base + pagePath + '.html?campaign=second', { headers: returning })).text();
        await (await clients.worker.request(pagePath + '.html', { headers })).text();
        await fetch(base + pagePath + '.html', { method: 'HEAD', headers });
        await (await fetch(base + pagePath + '.html', { headers: { 'user-agent': 'ExampleCrawlerBot' } })).text();
        const missing = await fetch(base + pagePath + '-missing', { headers });
        assert.equal(missing.status, 404);
        assert.ok(!missing.headers.getSetCookie().some(value => value.startsWith('evo_vid=')));
        const redirect = await fetch(base + '/how-it-works', { headers, redirect: 'manual' });
        assert.equal(redirect.status, 302);
        assert.ok(!redirect.headers.getSetCookie().some(value => value.startsWith('evo_vid=')));
        // Tracking runs after the response finishes; wait for its asynchronous writes.
        let views = 0;
        for (let i = 0; i < 50; i++) {
            const [[row]] = await db.execute('SELECT SUM(page_views) AS views FROM site_page_analytics_daily WHERE page_path=?', [pagePath]);
            views = Number(row.views);
            if (views === 3) break;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.equal(views, 3, 'Anonymous, returning, and signed-in public views count; HEAD/bots do not');
        const [[beforeProfile]] = await db.execute("SELECT COALESCE(SUM(page_views),0) views FROM site_page_analytics_daily WHERE page_path='/directory/business/:id'");
        assert.equal((await clients.business.page(`/directory/business/${clients.businessId}`)).res.status, 200);
        await new Promise(resolve => setTimeout(resolve, 50));
        const [[afterProfile]] = await db.execute("SELECT COALESCE(SUM(page_views),0) views FROM site_page_analytics_daily WHERE page_path='/directory/business/:id'");
        assert.equal(Number(afterProfile.views), Number(beforeProfile.views), 'Profile detail pages inside the dashboard are not public site traffic');
        const { res, text } = await clients.admin.page('/admin/analytics');
        assert.equal(res.status, 200, serverLog);
        assert.match(text, /Front-End Page Views/);
        assert.ok(text.includes(pagePath));
        assert.ok(!text.includes('do-not-store@example.invalid'));
        assert.ok(!text.includes(pagePath + '-missing'));
        assert.equal((await clients.worker.request('/admin/analytics')).status, 403);
    } finally {
        await fs.rm(filename, { force: true });
        await db.execute('DELETE FROM site_page_analytics_daily WHERE page_path=?', [pagePath]);
    }
});

test('front-end page breakdown aggregates calendar-day windows correctly', async () => {
    const pagePath = `/analytics-window-fixture-${process.pid}`;
    try {
        for (const [days, views] of [[0, 5], [6, 7], [29, 11], [30, 13]]) {
            await db.execute(`INSERT INTO site_page_analytics_daily (date,page_path,page_views) VALUES (DATE_SUB(CURDATE(), INTERVAL ? DAY),?,?)`, [days, pagePath, views]);
        }
        const rows = await require('../server/services/analytics').getPageViews(db);
        assert.deepEqual(rows.find(row => row.path === pagePath), { path: pagePath, today: 5, days7: 12, days30: 23, allTime: 36 });
    } finally {
        await db.execute('DELETE FROM site_page_analytics_daily WHERE page_path=?', [pagePath]);
    }
});

test('every member role can message EVOBRAND without a connection and receive a private admin reply', async () => {
    const messageIds = [];
    for (const [type, portal] of [['worker','labor'], ['business','business'], ['prime','prime']]) {
        const member = clients[type];
        const { res, text } = await member.page(`/${portal}/messages`);
        assert.equal(res.status, 200, serverLog);
        assert.match(text, /Message EVOBRAND/);
        assert.match(text, /EVOBRAND — Platform Support/);
        assert.equal((await member.post(`/${portal}/messages/send`, { recipient_key: `admin:${clients.adminId}:Forged name`, subject: `Support fixture ${type}`, body: `Private question from ${type}` })).status, 302);
        const [[message]] = await db.execute('SELECT * FROM messages WHERE sender_type=? AND sender_id=? AND receiver_type=\'admin\' AND receiver_id=? AND subject=? ORDER BY id DESC LIMIT 1', [type, clients[type+'Id'], clients.adminId, `Support fixture ${type}`]);
        assert.ok(message);
        assert.equal(message.receiver_business_name, 'EVOBRAND');
        messageIds.push(message.id);
        const [[notification]] = await db.execute('SELECT * FROM notifications WHERE message_id=? AND user_type=\'admin\' AND user_id=?', [message.id, clients.adminId]);
        assert.ok(notification);
        const replyPage = await clients.admin.page(`/admin/messages?reply=${message.id}`);
        assert.equal(replyPage.res.status, 200);
        assert.ok(replyPage.text.includes(`value="${type}:${message.sender_id}" selected`));
        assert.ok(replyPage.text.includes(`value="Re: Support fixture ${type}"`));
        assert.equal((await clients.admin.post('/admin/messages/send', { recipient_key: `${type}:${message.sender_id}`, subject: `Re: Support fixture ${type}`, body: `Support answer for ${type}` })).status, 302);
        const inbox = await member.page(`/${portal}/messages`);
        assert.ok(inbox.text.includes(`Support answer for ${type}`));
        assert.match(inbox.text, /From: EVOBRAND/);
    }
    const outsider = await clients.other.page(`/prime/messages?reply=${messageIds[0]}`);
    assert.ok(!outsider.text.includes('Private question from worker'));
    assert.ok(!outsider.text.includes('Support answer for worker'));
    assert.ok(!outsider.text.includes('value="Re: Support fixture worker"'));
    assert.equal((await clients.worker.request('/labor/messages/send', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ recipient_key: `admin:${clients.adminId}`, subject: 'No CSRF', body: 'Rejected' }) })).status, 403);
});

test('each role can upload a PDF; invalid files, excess size and CSRF fail',async()=>{
    for(const [role,portal] of [['admin','admin'],['prime','prime'],['business','business'],['worker','labor']]) {
        assert.equal((await clients[role].upload(portal,pdf)).status,302);
        assert.match((await clients[role].page(`/${portal}/documents`)).text,/statement.pdf/);
    }
    for (const path of ['/business/profile', '/business/profile/edit']) {
        const profile = await clients.business.page(path);
        assert.equal(profile.res.status,200);
        assert.match(profile.text,/enctype="multipart\/form-data"/);
        assert.match(profile.text,/statement.pdf/);
        assert.match(profile.text,/id="capability-statement"/);
        assert.doesNotMatch(profile.text,/label: 'Upload Capability Statement', href: '\/business\/documents'/);
    }
    assert.equal((await clients.business.upload('business',Buffer.from('<script>alert(1)</script>'))).status,400);
    assert.equal((await clients.business.upload('business',pdf,'fake.txt','text/plain')).status,400);
    assert.equal((await clients.business.upload('business',Buffer.alloc(10*1024*1024+1))).status,400);
    assert.equal((await clients.business.post('/business/documents/delete',{_csrf:'wrong'})).status,403);
    assert.equal((await clients.worker.page('/business/documents')).res.status,403);
});
test('documents stay private, owner visits excluded, external visits deduplicated, replacement revokes old URL',async()=>{
    const [[doc]]=await db.execute("SELECT * FROM capability_documents WHERE owner_type='business' AND owner_id=?",[clients.businessId]);
    assert.equal((await fetch(base+`/capabilities/${doc.id}`,{redirect:'manual'})).status,302);
    assert.equal((await fetch(base+`/uploads/${doc.storage_name}`,{redirect:'manual'})).status,404);
    assert.equal((await clients.business.request(`/capabilities/${doc.id}`)).status,200);
    for(let i=0;i<2;i++)assert.equal((await clients.prime.request(`/capabilities/${doc.id}`)).status,200);
    const download=await clients.prime.request(`/capabilities/${doc.id}?download=1`);
    assert.match(download.headers.get('content-disposition'),/attachment/);assert.deepEqual(Buffer.from(await download.arrayBuffer()),pdf);
    const [[count]]=await db.execute("SELECT COUNT(*) AS n FROM performance_events WHERE entity_id=?",[doc.id]);assert.equal(count.n,2);
    assert.equal((await clients.business.upload('business',pdf,'replacement.pdf')).status,302);
    assert.equal((await clients.prime.request(`/capabilities/${doc.id}`)).status,404);
    const [[replacement]]=await db.execute("SELECT id FROM capability_documents WHERE owner_type='business' AND owner_id=?",[clients.businessId]);
    assert.notEqual(doc.id,replacement.id);
});
test('admins create and edit; primes submit for review; ownership prevents cross-account changes',async()=>{
    const data={title:'Flagship admin opportunity',scope_summary:'Complete a public works project',category:'Construction',district_name:'Texas',due_date:'2099-01-01',status:'published',naics_codes:'237130, 238210'};
    assert.equal((await clients.admin.post('/admin/post-opportunity',data)).status,302);
    const [[opp]]=await db.execute('SELECT * FROM opportunities WHERE title=?',[data.title]);
    assert.equal(opp.posted_by_type,'admin');assert.equal(opp.posted_by,clients.adminId);assert.deepEqual(JSON.parse(opp.naics_codes),['237130','238210']);
    assert.equal((await clients.prime.post(`/prime/opportunities/${opp.id}/status`,{status:'closed'})).status,404);
    assert.equal((await clients.prime.post(`/prime/opportunities/${opp.id}/delete`)).status,404);
    assert.equal((await clients.prime.page(`/prime/opportunities/${opp.id}/edit`)).res.status,404);
    assert.equal((await clients.prime.post('/prime/post-opportunity',{...data,title:'Flagship prime opportunity'})).status,302);
    const [[owned]]=await db.execute("SELECT * FROM opportunities WHERE title='Flagship prime opportunity'");
    assert.equal(owned.status,'pending');assert.equal(owned.posted_by_type,'prime');
    assert.equal((await clients.business.request(`/opportunities/${owned.id}`)).status,404);
    assert.equal((await clients.other.post(`/prime/opportunities/${owned.id}/status`,{status:'closed'})).status,404);
    assert.equal((await clients.prime.post(`/prime/opportunities/${owned.id}/status`,{status:'published'})).status,403);
    assert.equal((await clients.admin.post(`/admin/opportunities/${owned.id}/status`,{status:'published'})).status,302);
    assert.equal((await clients.business.request(`/opportunities/${owned.id}`)).status,200);
    assert.equal((await clients.admin.post(`/admin/opportunities/${opp.id}/edit`,{...data,title:'Flagship revised opportunity'})).status,302);
    assert.equal((await clients.admin.post('/admin/post-opportunity',{...data,title:'',due_date:'bad'})).status,400);
    assert.equal((await clients.admin.post('/admin/post-opportunity',{...data,due_date:'2020-01-01'})).status,400);
});
test('applications reach correct owner, reviewers isolated, outcomes notify and withdrawals work',async()=>{
    const [[opp]]=await db.execute("SELECT * FROM opportunities WHERE title='Flagship revised opportunity'");
    assert.equal((await clients.business.post('/business/applications/apply',{opportunity_id:opp.id,notes:'Qualified bid'})).status,302);
    const [[application]]=await db.execute('SELECT * FROM applications WHERE opportunity_id=?',[opp.id]);assert.ok(application);
    const [[notification]]=await db.execute("SELECT COUNT(*) n FROM notifications n JOIN messages m ON m.id=n.message_id WHERE n.user_type='admin' AND n.user_id=? AND m.message_type='application'",[clients.adminId]);assert.equal(notification.n,1);
    const list=await clients.prime.page('/prime/applications');assert.equal(list.res.status,200);assert.doesNotMatch(list.text,/Qualified bid/);
    assert.equal((await clients.prime.post(`/prime/applications/${application.id}/status`,{status:'awarded'})).status,404);
    assert.equal((await clients.admin.page('/admin/applications')).res.status,200);
    assert.equal((await clients.admin.post(`/admin/applications/${application.id}/status`,{status:'under_review'})).status,302);
    assert.equal((await clients.business.post(`/business/applications/${application.id}/withdraw`)).status,302);
    assert.equal((await clients.admin.post(`/admin/applications/${application.id}/status`,{status:'awarded'})).status,409);
    assert.equal((await clients.worker.post(`/labor/applications/${application.id}/withdraw`)).status,404);
    assert.equal((await clients.admin.post(`/admin/opportunities/${opp.id}/delete`)).status,302);
    assert.equal((await clients.business.post('/business/applications/apply',{opportunity_id:opp.id,notes:'Reapply'})).status,404);
    assert.equal((await clients.business.post('/business/saved/toggle',{opportunity_id:opp.id})).status,404);
});
test('analytics are real, scoped by role and owner, and all role navigation works',async()=>{
    for(let i=0;i<2;i++)assert.equal((await clients.prime.request(`/directory/business/${clients.businessId}`)).status,200);
    assert.equal((await clients.business.request(`/directory/business/${clients.businessId}`)).status,200);
    const [[profile]]=await db.execute("SELECT COUNT(*) n FROM performance_events WHERE owner_type='business' AND owner_id=? AND entity_type='profile'",[clients.businessId]);assert.equal(profile.n,1);
    for(const [type,portal] of [['business','business'],['worker','labor'],['prime','prime'],['admin','admin']]) {
        for(const days of [7,30,90]) {const {res,text}=await clients[type].page(`/${portal}/analytics?days=${days}`);assert.equal(res.status,200,serverLog);assert.match(text,/Profile views/i);assert.match(text,/(?:Statement|Resume|Document) downloads/i);assert.match(text,/Daily activity/i);}
        assert.equal((await clients[type].page(`/${portal}/opportunities`)).res.status,type==='business'||type==='worker'?404:200);
    }
    assert.doesNotMatch((await clients.other.page('/prime/analytics')).text,/Flagship prime opportunity/);
    assert.match((await clients.prime.page('/prime/analytics')).text,/Flagship prime opportunity/);
    assert.equal((await clients.prime.page('/prime/search/businesses?state=TX')).res.status,200);
    assert.equal((await clients.prime.page('/prime/search/workers')).res.status,403);
    assert.equal((await clients.business.page('/business/search')).res.status,200);
    assert.equal((await clients.worker.page('/labor/applications')).res.status,200);
    assert.equal((await clients.business.request('/business/analytics',{method:'HEAD'})).status,200);
    assert.equal((await clients.business.post('/business/documents/delete')).status,302);
    const [[count]]=await db.execute("SELECT COUNT(*) n FROM capability_documents WHERE owner_type='business' AND owner_id=?",[clients.businessId]);assert.equal(count.n,0);
});
test('supporting PDFs, NAICS suggestions and invitations preserve ownership',async()=>{
    const [[opp]]=await db.execute("SELECT * FROM opportunities WHERE title='Flagship prime opportunity'");
    const edit=await clients.prime.page(`/prime/opportunities/${opp.id}/edit`);assert.equal(edit.res.status,200);
    const form=new FormData();form.set('_csrf',edit.text.match(/name="_csrf" value="([^"]+)"/)[1]);form.set('statement',new Blob([pdf],{type:'application/pdf'}),'specification.pdf');
    assert.equal((await clients.prime.request(`/prime/opportunities/${opp.id}/attachments`,{method:'POST',body:form})).status,302);
    const [[file]]=await db.execute('SELECT * FROM opportunity_attachments WHERE opportunity_id=?',[opp.id]);assert.ok(file);
    const downloaded=await clients.business.request(`/opportunity-attachments/${file.id}`);assert.equal(downloaded.status,200);assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),pdf);
    assert.match((await clients.business.page(`/opportunities/${opp.id}`)).text,/specification.pdf/);
    const match=await clients.prime.page(`/prime/opportunities/${opp.id}/matches`);assert.equal(match.res.status,200);assert.match(match.text,/Matching NAICS/);
    assert.equal((await clients.other.page(`/prime/opportunities/${opp.id}/matches`)).res.status,404);
    assert.equal((await clients.prime.post(`/prime/opportunities/${opp.id}/invite`,{target_key:`business:${clients.businessId}`})).status,302);
    assert.equal((await clients.other.post(`/prime/opportunities/${opp.id}/invite`,{target_key:`business:${clients.businessId}`})).status,404);
    assert.equal((await clients.other.post(`/prime/opportunities/${opp.id}/attachments/${file.id}/delete`)).status,404);
    assert.equal((await clients.prime.post(`/prime/opportunities/${opp.id}/attachments/${file.id}/delete`)).status,302);
    assert.equal((await clients.business.request(`/opportunity-attachments/${file.id}`)).status,404);
});
test('administrators create, edit and suspend members; existing tokens lose access',async()=>{
    assert.equal((await clients.admin.page('/admin/users/new')).res.status,200);
    const member={type:'business',name:'Flagship managed member',contact_name:'Test contact',email:`managed-${Date.now()}@example.invalid`,phone:'123',city:'Austin',state:'TX',status:'active',password:'Temporary-test-password'};
    assert.equal((await clients.business.post('/admin/users/new',member)).status,403);
    assert.equal((await clients.admin.post('/admin/users/new',member)).status,302);
    const [[created]]=await db.execute('SELECT * FROM businesses WHERE email=?',[member.email]);assert.ok(created);assert.notEqual(created.password_hash,member.password);
    const account=client('business',created.id);assert.equal((await account.page('/business/documents')).res.status,200);
    assert.equal((await clients.admin.page(`/admin/users/business/${created.id}/edit`)).res.status,200);
    assert.equal((await clients.admin.post(`/admin/users/business/${created.id}/edit`,{...member,status:'suspended'})).status,302);
    assert.equal((await account.page('/business/documents')).res.status,403);
    assert.equal((await account.page('/business/profile')).res.status,403);
    assert.equal((await clients.admin.post('/admin/users/new',{...member,email:'invalid'})).status,400);
});
test('Caltrans-equivalent role pages and shared services render without broken destinations',async()=>{
    for(const [role,portal,paths] of [
        ['worker','labor',['dashboard','profile','checklist','connections','messages','settings','resources','faq','saved','applications']],
        ['business','business',['dashboard','profile','readiness','checklist','connections','messages','settings','resources','faq','saved','applications','capability-statement']],
        ['prime','prime',['dashboard','profile/edit','connections','messages','settings','faq','post-rfq','opportunities']],
        ['admin','admin',['dashboard','users','approvals','naics','resources','announcements','issues','tutorial','cms-tutorial','messages','settings','post-opportunity','applications']]
    ])for(const page of paths){const result=await clients[role].page(`/${portal}/${page}`);assert.equal(result.res.status,200,`${role} ${page}\n${serverLog}`);}
    for(const url of ['/','/login','/register','/labor','/business','/prime','/forgot-password','/api/cms/global','/api/cms/pages'])assert.equal((await fetch(base+url)).status,200,`${url}\n${serverLog}`);
    assert.equal((await clients.admin.request('/api/cms/stats')).status,200);
    assert.equal((await clients.business.request('/api/cms/stats')).status,403);
    assert.equal((await fetch(base+'/api/notifications?userId=1&userType=admin')).status,401);
});
test('saved opportunities and authenticated notifications operate for the signed-in member only',async()=>{
    const [[opp]]=await db.execute("SELECT id FROM opportunities WHERE title='Flagship prime opportunity'");
    assert.equal((await clients.business.page('/business/search')).res.status,200);
    assert.equal((await clients.business.post('/business/saved/toggle',{opportunity_id:opp.id})).status,302);
    assert.match((await clients.business.page('/business/saved')).text,/Flagship prime opportunity/);
    assert.equal((await clients.business.post('/business/saved/toggle',{opportunity_id:opp.id})).status,302);
    const [[count]]=await db.execute('SELECT COUNT(*) n FROM saved_opportunities WHERE opportunity_id=? AND user_type=? AND user_id=?',[opp.id,'business',clients.businessId]);assert.equal(count.n,0);
    // Saving from the detail page returns there, shows the saved state and is counted on the dashboard.
    const detail=await clients.business.page(`/opportunities/${encodeURIComponent(opp.id)}`);assert.match(detail.text,/Save opportunity/);
    const saved=await clients.business.post('/business/saved/toggle',{opportunity_id:opp.id,redirect_to:`/opportunities/${opp.id}`});
    assert.equal(saved.headers.get('location'),`/opportunities/${opp.id}`);
    assert.equal((await clients.business.post('/business/saved/toggle',{opportunity_id:opp.id,redirect_to:'https://evil.example/'})).headers.get('location'),'/business/search');
    assert.equal((await clients.business.post('/business/saved/toggle',{opportunity_id:opp.id,redirect_to:'/business/search?q=Flagship'})).headers.get('location'),'/business/search?q=Flagship');
    assert.match((await clients.business.page(`/opportunities/${encodeURIComponent(opp.id)}`)).text,/Saved — remove/);
    assert.match((await clients.business.page('/business/dashboard')).text,
        /href="\/business\/saved">Saved<\/a>\s*<b>1<\/b>/);
    // A saved listing that closes stays visible, marked closed, and can still be removed.
    const [[original]]=await db.execute('SELECT status FROM opportunities WHERE id=?',[opp.id]);
    await db.execute("UPDATE opportunities SET status='closed' WHERE id=?",[opp.id]);
    try {
        assert.match((await clients.business.page('/business/saved')).text,/Closed/);
        const removed=await clients.business.post('/business/saved/toggle',{opportunity_id:opp.id,redirect_to:'/business/saved'});
        assert.equal(removed.status,302);assert.equal(removed.headers.get('location'),'/business/saved');
        const [[left]]=await db.execute('SELECT COUNT(*) n FROM saved_opportunities WHERE opportunity_id=? AND user_type=? AND user_id=?',[opp.id,'business',clients.businessId]);assert.equal(left.n,0);
        assert.equal((await clients.business.post('/business/saved/toggle',{opportunity_id:opp.id})).status,404);
    } finally { await db.execute('UPDATE opportunities SET status=? WHERE id=?',[original.status,opp.id]); }
    const response=await clients.business.request(`/api/notifications?userId=${clients.adminId}&userType=admin`);assert.equal(response.status,200);
    const notifications=await response.json();assert.ok(notifications.every(n=>n.user_type==='business' && n.user_id===clients.businessId));
    assert.equal((await clients.business.post('/business/applications/apply',{opportunity_id:opp.id,notes:'Invalid CSRF',_csrf:'wrong'})).status,403);
});
test('expired postings archive automatically with application history intact',async()=>{
    const id='flagship-expired';
    await db.execute("INSERT INTO opportunities (id,title,scope_summary,category,category_name,status,due_date,posted_by,posted_by_type) VALUES (?,'Expired fixture','Scope','General','General','published','2020-01-01',?,'prime')",[id,clients.primeId]);
    await db.execute("INSERT INTO applications (opportunity_id,applicant_type,applicant_id,status) VALUES (?,'business',?,'submitted')",[id,clients.businessId]);
    await require('../server/services/opportunity-lifecycle').archiveExpired(db);
    const [[opp]]=await db.execute('SELECT status FROM opportunities WHERE id=?',[id]);assert.equal(opp.status,'archived');
    const [[application]]=await db.execute('SELECT status FROM applications WHERE opportunity_id=?',[id]);assert.equal(application.status,'submitted');
    assert.equal((await clients.business.post('/business/applications/apply',{opportunity_id:id,notes:'Too late'})).status,404);
    assert.equal((await clients.business.request(`/opportunities/${id}`)).status,404);
});
test('production starts with JWT_SECRET and offers no demo sign-in',async()=>{
    const crypto=require('node:crypto');
    const production=spawn(process.execPath,['server/index.js'],{cwd:require('node:path').join(__dirname,'..'),env:{...process.env,NODE_ENV:'production',PORT:String(port+1),DB_HOST:process.env.DB_HOST || '127.0.0.1',DB_USER:process.env.DB_USER || 'dev',DB_NAME:process.env.TEST_DB_NAME || 'evoconnect_test',JWT_SECRET:crypto.randomBytes(48).toString('hex'),SESSION_SECRET:'',EMAIL_USER:'',EMAIL_PASSWORD:''},stdio:'ignore'});
    const url=`http://127.0.0.1:${port+1}`;
    const noSession=response=>!response.headers.getSetCookie().some(c=>c.startsWith('evo_token=') && !c.startsWith('evo_token=;'));
    try {
        let ready=false;for(let i=0;i<100;i++){try{const r=await fetch(url+'/api/health');if((await r.json()).status==='ok'){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready);
        for(const role of ['worker','labor','business','prime','admin']){
            const login=await fetch(url+`/auth/demo/${role}`,{redirect:'manual'});
            assert.equal(login.status,404,role);assert.ok(noSession(login));
        }
        const loginPage=await (await fetch(url+'/login')).text();
        assert.doesNotMatch(loginPage,/auth\/demo|demo-login-grid|Sandbox Demos/);
        for(const email of ['demo-labor@evoconnect.io','demo-business@evoconnect.io','demo-prime@evoconnect.io','demo-admin@evoconnect.io']){
            const passwordLogin=await fetch(url+'/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email,password:'DemoPass1!'})});
            assert.equal(passwordLogin.status,302);assert.equal(passwordLogin.headers.get('location'),'/login');assert.ok(noSession(passwordLogin),email);
        }
        const [demoAccounts]=await db.execute("SELECT email FROM workers WHERE email LIKE 'demo-%@evoconnect.io' UNION SELECT email FROM businesses WHERE email LIKE 'demo-%@evoconnect.io' UNION SELECT email FROM primes WHERE email LIKE 'demo-%@evoconnect.io'");
        assert.deepEqual(demoAccounts,[]);
        const [sandbox]=await db.execute("SHOW TABLES LIKE 'demo\\_%'");assert.deepEqual(sandbox,[]);
        const regularPassword='Regular-sign-in-test-only';
        const regularHash=await require('bcryptjs').hash(regularPassword,10);
        await db.execute("INSERT INTO businesses (company_name,contact_name,email,password_hash,phone,status) VALUES ('Live login fixture','Real member','live-login-probe@example.invalid',?,'123','active') ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash)",[regularHash]);
        const regularLogin=await fetch(url+'/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'live-login-probe@example.invalid',password:regularPassword})});
        assert.equal(regularLogin.headers.get('location'),'/business/dashboard');
        const regularHeader=regularLogin.headers.getSetCookie().find(c=>c.startsWith('evo_token='));assert.match(regularHeader,/Secure/);
        const regularDashboard=await fetch(url+'/business/dashboard',{headers:{cookie:regularHeader.split(';')[0]}});
        const regularHtml=await regularDashboard.text();assert.match(regularHtml,/Live login fixture/);assert.doesNotMatch(regularHtml,/Demo preview|Switch Demo Portal/);
        assert.equal((await fetch(url+'/api/cms/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'arbitrary-admin@example.invalid',password:'DemoPass1!'})})).status,401);
    } finally {production.kill();await new Promise(r=>production.once('exit',r));}
});
test('NAICS auto-match refreshes for code edits and publication changes, with no cross-role access',async()=>{
    const insert=async(id,codes,status='published',due='2099-01-01')=>db.execute("INSERT INTO opportunities (id,title,scope_summary,category,category_name,district_name,status,due_date,naics_codes,posted_by,posted_by_type) VALUES (?,?, 'Matched work','Construction','Construction','Texas',?,?,?,?, 'prime')",[id,`Auto ${id}`,status,due,codes,clients.primeId]);
    await db.execute("DELETE FROM opportunities WHERE id LIKE 'auto-test-%'");
    await db.execute("UPDATE businesses SET naics_codes='[237130]' WHERE id=?",[clients.businessId]);
    await insert('auto-test-full','237130');
    await insert('auto-test-partial','["237130","238210"]');
    await insert('auto-test-prefix','["23713"]');
    await insert('auto-test-draft','["237130"]','draft');
    await insert('auto-test-expired','["237130"]','published','2020-01-01');
    let page=await clients.business.page('/business/matches');assert.equal(page.res.status,200);
    assert.ok(page.text.indexOf('Auto auto-test-full')<page.text.indexOf('Auto auto-test-partial'));
    assert.match(page.text,/100% (?:code coverage|Code Match)/i);assert.match(page.text,/50% (?:code coverage|Code Match)/i);
    for(const hidden of ['prefix','draft','expired'])assert.ok(!page.text.includes(`Auto auto-test-${hidden}`));
    assert.match((await clients.business.page('/business/dashboard')).text,/Auto auto-test-full/);
    assert.equal((await clients.worker.page('/business/matches')).res.status,403);
    assert.equal((await clients.prime.page('/business/matches')).res.status,403);
    await clients.worker.page('/labor/matches');
    assert.equal((await clients.worker.post('/labor/matches/codes',{naics_codes:'237130'})).status,302);
    await db.execute("INSERT INTO opportunities (id,title,scope_summary,category,category_name,status,due_date,naics_codes,posted_by,posted_by_type,listing_type) VALUES ('auto-test-job','Auto labor job fixture','Work','Electrical','Electrical','published','2099-01-01','[\"237130\"]',?,'business','job')",[clients.businessId]);
    assert.match((await clients.worker.page('/labor/matches')).text,/Auto labor job fixture/);
    assert.doesNotMatch((await clients.worker.page('/labor/matches')).text,/Auto auto-test-full/);
    const partners=await clients.prime.page('/prime/opportunities/auto-test-full/matches');
    assert.doesNotMatch(partners.text,new RegExp(`/directory/worker/${clients.workerId}`));
    assert.match(partners.text,new RegExp(`/directory/business/${clients.businessId}`));
    assert.equal((await clients.worker.post('/labor/matches/codes',{naics_codes:'not-a-code'})).status,400);
    assert.equal((await clients.worker.post('/labor/matches/codes',{naics_codes:'999999'})).status,400);
    assert.equal((await clients.worker.post('/labor/matches/codes',{naics_codes:'237130',_csrf:'wrong'})).status,403);
    await db.execute("UPDATE businesses SET naics_codes='[]' WHERE id=?",[clients.businessId]);
    page=await clients.business.page('/business/matches');assert.doesNotMatch(page.text,/Auto auto-test-full/);assert.match(page.text,/No codes configured/);
    await db.execute("UPDATE businesses SET naics_codes='[\"237130\"]' WHERE id=?",[clients.businessId]);
    await db.execute("UPDATE opportunities SET status='closed' WHERE id='auto-test-full'");
    assert.doesNotMatch((await clients.business.page('/business/matches')).text,/Auto auto-test-full/);
    await clients.worker.post('/labor/matches/codes',{naics_codes:''});
    assert.match((await clients.worker.page('/labor/matches')).text,/No codes configured/);
    await db.execute("DELETE FROM opportunities WHERE id LIKE 'auto-test-%'");
});
test('FAQs are public, discoverable, and readable through every dashboard route',async()=>{
    for(const path of ['/faq','/faq.html','/labor/faq','/business/faq','/prime/faq']) {
        const response=await fetch(base+path,{redirect:'manual'});assert.equal(response.status,200,path);
        const html=await response.text();assert.match(html,/class="faq-question"/);assert.match(html,/class="faq-answer"/);assert.match(html,/\/css\/faq\.css/);
    }
    const publicHtml=await(await fetch(base+'/faq')).text();
    for(const group of ['faq-labor','faq-business','faq-prime'])assert.ok(publicHtml.includes(`id="${group}"`));
    const homepage=await(await fetch(base+'/')).text();assert.match(homepage,/href="\/faq"/);
    for(const [role,portal] of [['worker','labor'],['business','business'],['prime','prime']]) {
        const page=await clients[role].page(`/${portal}/faq`);assert.equal(page.res.status,200);assert.match(page.text,/sidebar-nav/);assert.match(page.text,/\/css\/faq\.css/);
    }
    const admin=await clients.admin.page('/faq');assert.equal(admin.res.status,200);assert.match(admin.text,/Help &amp; FAQ/);
});
test('configured real admins are created alongside existing admins and use the same portal/CMS password',async()=>{
    const provision=require('../server/services/provision-admin');
    const email=`provisioned-${Date.now()}@example.invalid`, password='Provisioning-test-password';
    const result=await provision(db,{email,password});assert.equal(result.created,true);
    const rerun=await provision(db,{email,password:'Different-bootstrap-password'});assert.equal(rerun.created,false);assert.equal(rerun.id,result.id);
    const portalLogin=async pwd=>fetch(base+'/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email,password:pwd})});
    const portal=await portalLogin(password);assert.equal(portal.headers.get('location'),'/admin/dashboard');
    const cms=await fetch(base+'/api/cms/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password})});assert.equal(cms.status,200);
    const {token}=await cms.json();assert.ok(token);
    assert.equal((await fetch(base+'/api/cms/stats',{headers:{authorization:`Bearer ${token}`}})).status,200);
    const changedPassword='New-administrator-test-password';
    const changed=await fetch(base+'/api/cms/change-password',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({currentPassword:password,newPassword:changedPassword})});assert.equal(changed.status,200);
    assert.equal((await portalLogin(changedPassword)).headers.get('location'),'/admin/dashboard');
    const old=await fetch(base+'/api/cms/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password})});assert.equal(old.status,401);
    await provision(db,{email,password,resetPassword:true});
    assert.equal((await portalLogin(password)).headers.get('location'),'/admin/dashboard');
});
test('legacy CMS password and account password both reach the admin dashboard, even with a duplicate role email',async()=>{
    const email=`shared-admin-${Date.now()}@example.invalid`;
    const accountPassword='Real-admin-account-test-password',workerPassword='Separate-worker-test-password';
    const hash=await require('bcryptjs').hash(accountPassword,10);
    const [admin]=await db.execute('INSERT INTO admins (email,password_hash,name) VALUES (?,?,?)',[email,hash,'Unified sign-in admin']);
    await db.execute("INSERT INTO workers (full_name,email,password_hash,phone,trade_category,status) VALUES ('Duplicate worker',?,?,'123','general','active')",[email,await require('bcryptjs').hash(workerPassword,10)]);
    const post=async(password)=>fetch(base+'/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email,password})});
    for(const password of [accountPassword,'Legacy-cms-fixture-secret']) {
        const login=await post(password);assert.equal(login.headers.get('location'),'/admin/dashboard');
        const cookie=login.headers.getSetCookie().find(c=>c.startsWith('evo_token=')).split(';')[0];
        const dashboard=await fetch(base+'/admin/dashboard',{headers:{cookie},redirect:'manual'});assert.equal(dashboard.status,200);
        const cms=await fetch(base+'/api/cms/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password})});assert.equal(cms.status,200);
        const cmsCookie=cms.headers.getSetCookie().find(c=>c.startsWith('evo_token='));assert.ok(cmsCookie);
        assert.equal((await fetch(base+'/admin/dashboard',{headers:{cookie:cmsCookie.split(';')[0]},redirect:'manual'})).status,200);
        const {token}=await cms.json();
        const restored=await fetch(base+'/api/cms/session',{method:'POST',headers:{authorization:`Bearer ${token}`}});assert.equal(restored.status,200);assert.ok(restored.headers.getSetCookie().some(c=>c.startsWith('evo_token=')));
    }
    assert.equal((await post(workerPassword)).headers.get('location'),'/labor/dashboard');
    const bad=await post('incorrect-password');assert.equal(bad.headers.get('location'),'/login');assert.ok(!bad.headers.getSetCookie().some(c=>c.startsWith('evo_token=')));
    const missing=signToken({id:admin.insertId+100000,email,type:'admin'});
    const orphan=await fetch(base+'/api/cms/session',{method:'POST',headers:{authorization:`Bearer ${missing}`}});assert.equal(orphan.status,401);
});

test('dashboard admin sessions open CMS without a separate login; other roles cannot',async()=>{
    const [[admin]]=await db.execute('SELECT id,email FROM admins WHERE id=?',[clients.adminId]);
    const cookie=`evo_token=${signToken({...admin,type:'admin'})}`;
    const response=await fetch(base+'/api/cms/session',{method:'POST',headers:{cookie}});assert.equal(response.status,200);
    const session=await response.json();assert.ok(session.token);assert.equal(session.success,true);assert.ok(session.email);
    assert.equal((await fetch(base+'/api/cms/stats',{headers:{authorization:`Bearer ${session.token}`}})).status,200);
    assert.equal((await clients.business.request('/api/cms/session',{method:'POST'})).status,403);
    assert.equal((await fetch(base+'/api/cms/session',{method:'POST'})).status,401);
});
test('CMS FAQ edits, rich text, visibility, categories, order and deletion sync to public and dashboard pages',async()=>{
    const api=async(method,path,body)=>clients.admin.request('/api/cms'+path,{method,headers:{'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const initial=await api('GET','/faqs');assert.equal(initial.status,200);assert.ok((await initial.json()).length);
    assert.equal((await clients.business.request('/api/cms/faqs')).status,403);
    assert.equal((await fetch(base+'/api/cms/faqs')).status,401);
    const payload={category:'General',question:'CMS sync fixture question',answer:'<p>CMS edited <strong>answer</strong>.</p><script>alert(1)</script><a href="javascript:alert(1)" onclick="alert(1)">Link</a>',status:'active'};
    const created=await api('POST','/faqs',payload);assert.equal(created.status,201);const {id}=await created.json();
    for(const path of ['/faq','/labor/faq','/business/faq','/prime/faq']){const html=await(await fetch(base+path)).text();assert.match(html,/CMS sync fixture question/);assert.match(html,/<strong>answer<\/strong>/);assert.doesNotMatch(html,/javascript:alert|onclick="alert|<script>alert/);}
    assert.equal((await api('PUT',`/faqs/${id}`,{...payload,status:'inactive'})).status,200);
    assert.doesNotMatch(await(await fetch(base+'/faq')).text(),/CMS sync fixture question/);
    assert.ok((await(await api('GET','/faqs')).json()).some(row=>row.id===id && row.status==='inactive'));
    assert.ok(!(await(await fetch(base+'/api/cms/faqs/export')).json()).some(row=>row.id===id));
    assert.equal((await api('PUT',`/faqs/${id}`,{...payload,category:'For workers',status:'active'})).status,200);
    assert.match(await(await fetch(base+'/labor/faq')).text(),/CMS sync fixture question/);assert.doesNotMatch(await(await fetch(base+'/business/faq')).text(),/CMS sync fixture question/);
    assert.ok((await(await api('GET','/faq-categories')).json()).includes('For workers'));
    const second=await api('POST','/faqs',{...payload,category:'For workers',question:'CMS second fixture question'});const {id:secondId}=await second.json();
    assert.equal((await api('POST','/faqs/reorder',{updates:[{id,sort_order:50},{id:secondId,sort_order:0}]})).status,200);
    const ordered=await(await fetch(base+'/labor/faq')).text();assert.ok(ordered.indexOf('CMS second fixture question')<ordered.indexOf('CMS sync fixture question'));
    assert.equal((await api('POST','/faqs/reorder',{updates:[{id,sort_order:-1}]})).status,400);
    assert.equal((await api('POST','/faqs',{...payload,answer:'<script>bad()</script>'})).status,400);
    assert.equal((await api('DELETE',`/faqs/${id}`)).status,200);assert.equal((await api('DELETE',`/faqs/${secondId}`)).status,200);
    assert.doesNotMatch(await(await fetch(base+'/faq')).text(),/CMS sync fixture question|CMS second fixture question/);
    const [rows]=await db.execute('SELECT COUNT(*) n FROM cms_faqs');assert.equal((await(await api('GET','/stats')).json()).faqs,rows[0].n);
});
test('FAQ seeding is one-time and does not restore intentionally removed content',async()=>{
    const [original]=await db.execute('SELECT * FROM cms_faqs');
    try {
        await db.execute('DELETE FROM cms_faqs');await require('../server/services/faqs').migrate({execute:(...args)=>db.execute(...args),getConnection:async()=>new Proxy(db,{get(target,key){if(key==='release')return ()=>{};const value=target[key];return typeof value==='function'?value.bind(target):value;}})});
        const [[count]]=await db.execute('SELECT COUNT(*) n FROM cms_faqs');assert.equal(count.n,0);
        assert.match(await(await fetch(base+'/faq')).text(),/No published FAQs/);
    }finally{for(const row of original)await db.execute('INSERT INTO cms_faqs (id,category,question,answer,sort_order,status) VALUES (?,?,?,?,?,?)',[row.id,row.category,row.question,row.answer,row.sort_order,row.status]);}
});
test('CMS Admin Accounts returns JSON, supports account management and revokes deleted accounts',async()=>{
    const api=async(method,path='',body)=>clients.admin.request('/api/admin/users'+path,{method,headers:{'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const list=await api('GET');assert.equal(list.status,200);assert.match(list.headers.get('content-type'),/application\/json/);const rows=await list.json();assert.ok(rows.length);assert.ok(rows.every(row=>!('password_hash' in row)));
    assert.equal((await clients.business.request('/api/admin/users')).status,403);
    const anonymous=await fetch(base+'/api/admin/users');assert.equal(anonymous.status,401);assert.match(anonymous.headers.get('content-type'),/application\/json/);
    const email=`cms-created-${Date.now()}@example.invalid`,password='CMS-created-admin-password';
    const added=await api('POST','',{email,password,organization_name:'CMS Admin Fixture',type:'admin'});assert.equal(added.status,201);const {id}=await added.json();
    assert.equal((await api('POST','',{email,password,organization_name:'Duplicate',type:'admin'})).status,409);
    const logged=await fetch(base+'/api/cms/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password})});assert.equal(logged.status,200);const {token}=await logged.json();
    assert.equal((await api('PUT',`/${id}`,{email,organization_name:'Updated CMS Admin',type:'admin'})).status,200);
    assert.equal((await api('DELETE',`/${clients.adminId}`)).status,409);
    assert.equal((await api('DELETE',`/${id}`)).status,200);
    assert.equal((await fetch(base+'/api/cms/stats',{headers:{authorization:`Bearer ${token}`}})).status,401);
    assert.equal((await fetch(base+'/admin/dashboard',{headers:{authorization:`Bearer ${token}`},redirect:'manual'})).status,302);
});
test('business and labor directories render real profile cards with qualifications and statement links',async()=>{
    await clients.business.page('/business/documents');assert.equal((await clients.business.upload('business',pdf,'directory-statement.pdf')).status,302);
    const [[document]]=await db.execute("SELECT id FROM capability_documents WHERE owner_type='business' AND owner_id=?",[clients.businessId]);
    const business=await clients.prime.page('/prime/search/businesses');assert.equal(business.res.status,200);
    assert.match(business.text,/directory-profile-card/);assert.match(business.text,/Profile completeness/);assert.match(business.text,new RegExp(`/directory/business/${clients.businessId}`));assert.match(business.text,new RegExp(`/capabilities/${document.id}`));
    const workers=await clients.business.page('/business/directory/worker');assert.equal(workers.res.status,200);assert.match(workers.text,/directory-profile-card/);assert.match(workers.text,new RegExp(`/directory/worker/${clients.workerId}`));assert.match(workers.text,/Request a connection/);
    assert.doesNotMatch(business.text,/<form method="POST" action="\/prime\/connect\/business/);
    assert.match(business.text,/action="\/prime\/connect"/);
    const naicsFiltered=await clients.prime.page('/prime/search/businesses?naics=999999');assert.doesNotMatch(naicsFiltered.text,/<article class="directory-profile-card"/);
    const certFiltered=await clients.prime.page('/prime/search/businesses?cert=dbe');assert.match(certFiltered.text,/directory-profile-card/);
    const empty=await clients.prime.page('/prime/search/businesses?state=ZZ');assert.equal(empty.res.status,200);assert.doesNotMatch(empty.text,/<article class="directory-profile-card"/);
    const filtered=await clients.business.page('/business/directory/worker?state=ZZ');assert.equal(filtered.res.status,200);assert.doesNotMatch(filtered.text,/<article class="directory-profile-card"/);
});
test('labor ↔ business ↔ prime connections support both directions, acceptance, messaging and private ownership',async()=>{
    const suffix=Date.now();
    const [b]=await db.execute("INSERT INTO businesses (company_name,contact_name,email,password_hash,phone,naics_codes,status) VALUES ('Role Business','Owner',?,'unused','business-private-phone','[\"237130\"]','active')",[`role-biz-${suffix}@example.invalid`]);
    const [w]=await db.execute("INSERT INTO workers (full_name,email,password_hash,phone,trade_category,status) VALUES ('Role Worker',?,'unused','worker-private-phone','electrical','active')",[`role-worker-${suffix}@example.invalid`]);
    const [p]=await db.execute("INSERT INTO primes (company_name,contact_name,email,password_hash,phone,sam_uei,active,subscription_tier) VALUES ('Role Prime','Prime Owner',?,'unused','prime-private-phone','ROLE-TEST',1,'enterprise')",[`role-prime-${suffix}@example.invalid`]);
    const business=client('business',b.insertId),worker=client('worker',w.insertId),prime=client('prime',p.insertId);
    for(const [actor,portal] of [[business,'business'],[worker,'labor'],[prime,'prime']])assert.equal((await actor.page(`/${portal}/documents`)).res.status,200);
    const direct=await worker.post('/labor/messages/send',{recipient_key:`business:${b.insertId}:Untrusted name`,subject:'Before acceptance',body:'Hello'});assert.equal(direct.status,403);
    assert.equal((await worker.post('/labor/connect',{target_type:'prime',target_id:p.insertId})).status,403);
    assert.equal((await prime.post('/prime/connect',{target_type:'worker',target_id:w.insertId})).status,403);
    assert.equal((await business.post('/business/connect',{target_type:'business',target_id:clients.businessId})).status,403);
    assert.equal((await worker.post('/labor/connect',{target_type:'business',target_id:b.insertId,message:'Available for electrical work'})).status,200);
    assert.equal((await worker.post('/labor/connect',{target_type:'business',target_id:b.insertId})).status,200);
    const [[request]]=await db.execute("SELECT * FROM role_connections WHERE left_type='business' AND left_id=? AND right_type='worker' AND right_id=?",[b.insertId,w.insertId]);assert.ok(request);
    const [[count]]=await db.execute("SELECT COUNT(*) n FROM role_connections WHERE left_type='business' AND left_id=? AND right_type='worker' AND right_id=?",[b.insertId,w.insertId]);assert.equal(count.n,1);
    assert.equal((await worker.post(`/labor/connections/${request.id}/accept`)).status,409);
    assert.equal((await clients.business.post(`/business/connections/${request.id}/accept`)).status,404);
    const incoming=await business.page('/business/connections');assert.match(incoming.text,/Role Worker/);assert.doesNotMatch(incoming.text,/worker-private-phone/);
    assert.equal((await business.post(`/business/connections/${request.id}/accept`)).status,302);
    assert.match((await business.page('/business/connections')).text,/worker-private-phone/);
    assert.equal((await worker.post('/labor/messages/send',{recipient_key:`business:${b.insertId}:Forged recipient`,subject:'Labor to business',body:'Ready to work'})).status,302);
    assert.equal((await business.post('/business/messages/send',{recipient_key:`worker:${w.insertId}:Forged recipient`,subject:'Business to labor',body:'Let us discuss the job'})).status,302);
    const [[sent]]=await db.execute("SELECT * FROM messages WHERE subject='Labor to business' AND sender_id=? AND sender_type='worker'",[w.insertId]);assert.equal(sent.receiver_type,'business');assert.equal(sent.receiver_id,b.insertId);assert.equal(sent.receiver_business_name,'Role Business');
    assert.equal((await business.post('/business/connect',{target_type:'prime',target_id:p.insertId})).status,200);
    const [[bp]]=await db.execute("SELECT * FROM role_connections WHERE left_type='business' AND left_id=? AND right_type='prime' AND right_id=?",[b.insertId,p.insertId]);
    assert.equal((await prime.post(`/prime/connections/${bp.id}/accept`)).status,302);
    for(const [actor,portal,type,id] of [[business,'business','prime',p.insertId],[prime,'prime','business',b.insertId]])assert.equal((await actor.post(`/${portal}/messages/send`,{recipient_key:`${type}:${id}`,subject:'Partner coordination',body:'Ready for the subcontract'})).status,302);
    assert.equal((await worker.post('/labor/messages/send',{recipient_key:`prime:${p.insertId}`,subject:'Forbidden',body:'Cannot bypass the role boundary'})).status,403);
    const composer=(await business.page('/business/messages')).text;assert.match(composer,new RegExp(`value="worker:${w.insertId}"`));assert.match(composer,new RegExp(`value="prime:${p.insertId}"`));
    assert.doesNotMatch((await prime.page('/prime/messages')).text,new RegExp(`value="worker:${w.insertId}"`));
    for(const path of ['/business/directory/worker','/business/directory/prime'])assert.equal((await business.page(path)).res.status,200);
    assert.equal((await worker.page('/labor/directory/business')).res.status,200);assert.equal((await worker.page('/labor/directory/prime')).res.status,403);
    const toBusiness=await prime.post('/prime/connect',{target_type:'business',target_id:clients.businessId});assert.equal(toBusiness.status,200);
    const [[receivedPrime]]=await db.execute("SELECT * FROM role_connections WHERE left_type='business' AND left_id=? AND right_type='prime' AND right_id=?",[clients.businessId,p.insertId]);
    assert.equal((await clients.business.post(`/business/connections/${receivedPrime.id}/decline`)).status,302);
    const [[declined]]=await db.execute('SELECT status FROM role_connections WHERE id=?',[receivedPrime.id]);assert.equal(declined.status,'declined');
    assert.equal((await prime.post(`/prime/connections/${receivedPrime.id}/accept`)).status,409);
    assert.equal((await worker.post('/labor/connect',{target_type:'business',target_id:999999999})).status,404);
    const toWorker=await business.post('/business/connect',{target_type:'worker',target_id:clients.workerId});assert.equal(toWorker.status,200);
    const [[outgoing]]=await db.execute("SELECT * FROM role_connections WHERE left_type='business' AND left_id=? AND right_type='worker' AND right_id=?",[b.insertId,clients.workerId]);
    assert.equal((await business.post(`/business/connections/${outgoing.id}/withdraw`)).status,302);
    assert.equal((await clients.worker.post(`/labor/connections/${outgoing.id}/accept`)).status,409);
    const [[notice]]=await db.execute("SELECT COUNT(*) n FROM notifications WHERE user_type='business' AND user_id=?",[b.insertId]);assert.ok(notice.n>=2);
});
test('prime opportunities accept businesses and business jobs accept labor, with correct owner notifications and reviews',async()=>{
    const data={title:'Role prime opportunity',scope_summary:'Subcontracting scope for a small business',category:'Construction',district_name:'Texas',naics_codes:'237130',due_date:'2099-12-01',status:'published'};
    await clients.prime.page('/prime/documents');await clients.business.page('/business/documents');await clients.worker.page('/labor/documents');await clients.admin.page('/admin/documents');
    assert.equal((await clients.prime.post('/prime/post-rfq',data)).status,302);
    const [[opp]]=await db.execute('SELECT * FROM opportunities WHERE title=? ORDER BY posted_date DESC LIMIT 1',[data.title]);assert.equal(opp.listing_type,'opportunity');assert.equal(opp.posted_by_type,'prime');
    assert.equal((await clients.admin.post(`/admin/opportunities/${opp.id}/status`,{status:'published'})).status,302);
    assert.equal((await clients.worker.post('/labor/applications/apply',{opportunity_id:opp.id,notes:'Wrong role'})).status,403);
    assert.equal((await clients.business.post('/business/applications/apply',{opportunity_id:opp.id,notes:'Qualified subcontractor'})).status,302);
    assert.equal((await clients.business.post('/business/applications/apply',{opportunity_id:opp.id,notes:'Duplicate'})).status,409);
    const [[bid]]=await db.execute('SELECT * FROM applications WHERE opportunity_id=?',[opp.id]);assert.equal(bid.applicant_type,'business');assert.equal(bid.applicant_id,clients.businessId);
    assert.equal((await clients.prime.page('/prime/applications')).res.status,200);
    assert.equal((await clients.prime.post(`/prime/applications/${bid.id}/status`,{status:'under_review'})).status,302);
    assert.equal((await clients.worker.page('/business/post-job')).res.status,403);
    const form=await clients.business.page('/business/post-job');assert.equal(form.res.status,200);assert.match(form.text,/action="\/business\/post-job"/);
    assert.equal((await clients.business.post('/business/post-job',{...data,title:'Role business labor job',scope_summary:'Hire a field technician',listing_type:'opportunity',posted_by_type:'prime',posted_by:clients.primeId})).status,302);
    const [[job]]=await db.execute("SELECT * FROM opportunities WHERE title='Role business labor job' ORDER BY posted_date DESC LIMIT 1");assert.equal(job.listing_type,'job');assert.equal(job.posted_by_type,'business');assert.equal(job.posted_by,clients.businessId);
    assert.equal((await clients.business.page(`/business/jobs/${job.id}/edit`)).res.status,200);
    assert.equal((await clients.other.post(`/business/jobs/${job.id}/edit`,data)).status,403);
    assert.equal((await clients.business.post('/business/applications/apply',{opportunity_id:job.id,notes:'Businesses cannot apply to labor jobs'})).status,403);
    assert.equal((await clients.worker.post('/labor/applications/apply',{opportunity_id:job.id,notes:'Available electrical worker'})).status,302);
    assert.equal((await clients.worker.post('/labor/applications/apply',{opportunity_id:job.id,notes:'Duplicate'})).status,409);
    const [[application]]=await db.execute('SELECT * FROM applications WHERE opportunity_id=?',[job.id]);assert.equal(application.applicant_type,'worker');assert.equal(application.applicant_id,clients.workerId);
    const [[notification]]=await db.execute("SELECT COUNT(*) n FROM notifications n JOIN messages m ON m.id=n.message_id WHERE n.user_type='business' AND n.user_id=? AND m.opportunity_id=? AND m.message_type='application'",[clients.businessId,job.id]);assert.equal(notification.n,1);
    assert.match((await clients.business.page('/business/job-applications')).text,/Role business labor job/);
    assert.doesNotMatch((await clients.other.page('/prime/applications')).text,/Role business labor job/);
    assert.equal((await clients.prime.post(`/prime/applications/${application.id}/status`,{status:'awarded'})).status,404);
    const [[otherOwner]]=await db.execute("SELECT id FROM businesses WHERE id<>? AND status='active' ORDER BY id LIMIT 1",[clients.businessId]);
    const otherBusiness=client('business',otherOwner.id);await otherBusiness.page('/business/documents');
    assert.equal((await otherBusiness.page(`/business/jobs/${job.id}/edit`)).res.status,404);
    assert.equal((await otherBusiness.post(`/business/jobs/${job.id}/status`,{status:'closed'})).status,404);
    assert.equal((await otherBusiness.post(`/business/applications/${application.id}/status`,{status:'awarded'})).status,404);
    assert.doesNotMatch((await otherBusiness.page('/business/job-applications')).text,/Role business labor job/);
    assert.equal((await clients.business.post(`/business/applications/${application.id}/status`,{status:'under_review'})).status,302);
    const [[workerNotice]]=await db.execute("SELECT COUNT(*) n FROM notifications n JOIN messages m ON n.message_id=m.id WHERE n.user_type='worker' AND n.user_id=? AND m.opportunity_id=?",[clients.workerId,job.id]);assert.ok(workerNotice.n>=1);
    const workerBoard=await clients.worker.page('/labor/search'),businessBoard=await clients.business.page('/business/search');assert.match(workerBoard.text,/Role business labor job/);assert.doesNotMatch(workerBoard.text,/Role prime opportunity/);assert.match(businessBoard.text,/Role prime opportunity/);assert.doesNotMatch(businessBoard.text,/Role business labor job/);
    assert.equal((await clients.business.post(`/business/jobs/${job.id}/status`,{status:'closed'})).status,302);
    assert.equal((await clients.worker.post('/labor/applications/apply',{opportunity_id:job.id,notes:'Too late'})).status,404);
});


test('RFQs use the shared posting workflow and retain legacy records exactly once',async()=>{
    const editor=await clients.prime.page('/prime/post-rfq');
    assert.equal(editor.res.status,200);assert.match(editor.text.replace(/<[^>]*>/g,''),/Request for Qualifications \(RFQ\)/);
    assert.match(editor.text,/action="\/prime\/post-rfq"/);assert.doesNotMatch(editor.text,/Subcontractor RFQs/);
    const legacy=await clients.prime.request('/prime/rfq');assert.equal(legacy.status,302);assert.equal(legacy.headers.get('location'),'/prime/opportunities');
    const stale=await clients.prime.post('/prime/rfq',{title:'Stale form'});assert.equal(stale.status,303);assert.equal(stale.headers.get('location'),'/prime/post-rfq');
    const [row]=await db.execute("INSERT INTO subcontractor_requests (prime_id,title,trade_service,location,timeline,description,status) VALUES (?,'Retained legacy RFQ','Electrical','Texas','Three months','Legacy qualifications request','open')",[clients.primeId]);
    const id=`legacy-rfq-${row.insertId}`;
    try {
        const migrate=require('../server/services/ecosystem-schema');await migrate(db);
        const [[copy]]=await db.execute('SELECT * FROM opportunities WHERE id=?',[id]);
        assert.equal(copy.title,'Retained legacy RFQ');assert.equal(copy.posted_by,clients.primeId);assert.equal(copy.posted_by_type,'prime');assert.equal(copy.status,'draft');assert.equal(copy.listing_type,'opportunity');
        await db.execute("UPDATE opportunities SET title='Reviewed RFQ' WHERE id=?",[id]);await migrate(db);
        const [[retained]]=await db.execute('SELECT title FROM opportunities WHERE id=?',[id]);assert.equal(retained.title,'Reviewed RFQ');
        assert.match((await clients.prime.page('/prime/opportunities')).text,/Reviewed RFQ/);
    }finally{await db.execute('DELETE FROM opportunities WHERE id=?',[id]);await db.execute('DELETE FROM subcontractor_requests WHERE id=?',[row.insertId]);}
});


test('Hostinger keeps CMS edits in MySQL and accepts PDFs larger than the serverless limit',async()=>{
    const slug='hostinger-persistence-check';
    const json=(method,body)=>({method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const created=await clients.admin.request('/api/cms/pages',json('POST',{slug,meta:{title:'Hostinger persistent CMS page'},sections:[]}));
    assert.equal(created.status,201,await created.text());
    try {
        const publicPage=await clients.business.page('/pages/'+slug);assert.equal(publicPage.res.status,200);assert.match(publicPage.text,/Hostinger persistent CMS page/);
        const [[stored]]=await db.execute('SELECT data FROM cms_content WHERE content_key=?',['pages/'+slug+'.json']);assert.equal(JSON.parse(stored.data).meta.title,'Hostinger persistent CMS page');
        const imageForm=new FormData();imageForm.set('altText','Hostinger media check');imageForm.set('image',new Blob([Buffer.from('local-image-test')],{type:'image/png'}),'hostinger-test.png');
        const media=await clients.admin.request('/api/cms/media',{method:'POST',body:imageForm});assert.equal(media.status,201);const uploaded=await media.json();
        try{const served=await clients.admin.request(uploaded.url);assert.equal(served.status,200);assert.equal(await served.text(),'local-image-test');}
        finally{assert.equal((await clients.admin.request('/api/cms/media/'+uploaded.filename,{method:'DELETE'})).status,200);}
        await clients.business.page('/business/documents');
        const largePdf=Buffer.concat([Buffer.from('%PDF-1.4\n'),Buffer.alloc(5*1024*1024,32),Buffer.from('\n%%EOF\n')]);
        const largeUpload=await clients.business.upload('business',largePdf,'hostinger-large.pdf');assert.equal(largeUpload.status,302);
        const [[document]]=await db.execute("SELECT id,size_bytes FROM capability_documents WHERE owner_type='business' AND owner_id=?",[clients.businessId]);assert.equal(document.size_bytes,largePdf.length);
        const download=await clients.business.request('/capabilities/'+document.id);assert.equal(download.status,200);assert.equal(Buffer.from(await download.arrayBuffer()).compare(largePdf),0);
    }finally{await clients.admin.request('/api/cms/pages/'+slug,{method:'DELETE'});}
});

test('EVOGOVCON CMS branding migration retains custom content, IDs, and active Hostinger links',async()=>{
    const migrationDb={getConnection:async()=>({execute:db.execute.bind(db),beginTransaction:db.beginTransaction.bind(db),commit:db.commit.bind(db),rollback:db.rollback.bind(db),release(){}})};
    const contentKey='pages/rebrand-fixture.json';
    const source={slug:'rebrand-fixture',meta:{title:'EVOConnect custom title'},sections:[{id:'custom-section',fields:{body:'Welcome to EvoConnect. Custom qualifications content.',url:'https://darkslategrey-partridge-695960.hostingersite.com/login'}}]};
    const [faq]=await db.execute("INSERT INTO cms_faqs (category,question,answer,status) VALUES ('Brand test','Is EVOConnect available?','<p>EvoConnect custom answer.</p>','active')");
    try{
        await db.execute('INSERT INTO cms_content (content_key,data) VALUES (?,?) ON DUPLICATE KEY UPDATE data=VALUES(data),deleted=FALSE',[contentKey,JSON.stringify(source)]);
        await db.execute("DELETE FROM app_migrations WHERE name='evogovcon-display-brand-v2'");
        const migrate=require('../server/services/branding-migration');await migrate(migrationDb);
        const [[saved]]=await db.execute('SELECT data FROM cms_content WHERE content_key=?',[contentKey]);const page=JSON.parse(saved.data);
        assert.equal(page.meta.title,'EVOGOVCON custom title');assert.equal(page.sections[0].id,'custom-section');assert.equal(page.sections[0].fields.url,source.sections[0].fields.url);assert.match(page.sections[0].fields.body,/Custom qualifications content/);
        await db.execute('UPDATE cms_faqs SET question=? WHERE id=?',['Custom owner edit',faq.insertId]);await migrate(migrationDb);
        const [[edited]]=await db.execute('SELECT question,answer FROM cms_faqs WHERE id=?',[faq.insertId]);assert.equal(edited.question,'Custom owner edit');assert.match(edited.answer,/EVOGOVCON custom answer/);
        const home=await fetch(base+'/?public=1');assert.equal(home.status,200);assert.match(await home.text(),/EVOGOVCON/);
        const manifest=await (await fetch(base+'/manifest.json')).json();assert.equal(manifest.name,'EVOGOVCON');assert.equal(manifest.id,'io.workforceconnect.app');
        const robots=await (await fetch(base+'/robots.txt')).text();assert.match(robots,/hostingersite.com/);assert.doesNotMatch(robots,/evogovcon.com/);
    }finally{await db.execute('DELETE FROM cms_content WHERE content_key=?',[contentKey]);await db.execute('DELETE FROM cms_faqs WHERE id=?',[faq.insertId]);}
});

test('malformed multipart uploads do not replace existing documents or stop the server',async()=>{
    await clients.business.page('/business/documents');
    const [[before]]=await db.execute("SELECT id FROM capability_documents WHERE owner_type='business' AND owner_id=?",[clients.businessId]);
    const response=await clients.business.request('/business/documents',{
        method:'POST',headers:{'content-type':'multipart/form-data; boundary=security-test-boundary'},
        body:'--security-test-boundary\r\nContent-Disposition: form-data; name="statement"; filename="truncated.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4'
    });
    assert.equal(response.status,400);
    const [[after]]=await db.execute("SELECT id FROM capability_documents WHERE owner_type='business' AND owner_id=?",[clients.businessId]);
    assert.equal(after?.id,before?.id);
    assert.equal((await clients.business.request('/api/health')).status,200);
});


test('admin access is private and previously issued demo tokens are rejected',async()=>{
    const loginPage=await clients.worker.page('/login');assert.doesNotMatch(loginPage.text,/auth\/demo/);
    const disabled=await fetch(base+'/auth/demo/admin',{redirect:'manual'});assert.equal(disabled.status,404);assert.ok(!disabled.headers.getSetCookie().some(c=>c.startsWith('evo_token=')));
    for(const password of ['DemoPass1!','wrong']){
        const result=await fetch(base+'/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'demo-admin@evoconnect.io',password}),redirect:'manual'});
        assert.equal(result.headers.get('location'),'/login');assert.ok(!result.headers.getSetCookie().some(c=>c.startsWith('evo_token=') && !c.startsWith('evo_token=;')));
    }
    const hash=await require('bcryptjs').hash('DemoPass1!',10);
    await db.execute("INSERT INTO admins (email,password_hash,name) VALUES ('demo-admin@evoconnect.io',?,'Historical demo admin') ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash)",[hash]);
    try{
        const cms=await fetch(base+'/api/cms/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'demo-admin@evoconnect.io',password:'DemoPass1!'})});assert.equal(cms.status,401);
    }finally{await db.execute("DELETE FROM admins WHERE email='demo-admin@evoconnect.io'");}
    for(const claims of [
        {id:clients.adminId,type:'admin',email:'real-admin@example.invalid',demo:true},
        {id:clients.adminId,type:'admin',email:'demo-admin@evoconnect.io'},
        {id:clients.adminId,type:'wfc_admin',email:'demo-admin@evoconnect.io',demo:true}
    ]){
        const token=signToken(claims);
        for(const headers of [{cookie:'evo_token='+token},{authorization:'Bearer '+token}]){
            for(const path of ['/admin/dashboard','/admin/users','/api/admin/users','/api/cms/stats','/api/cms/faqs']){
                assert.ok([401,403].includes((await fetch(base+path,{headers,redirect:'manual'})).status),path);
            }
        }
    }
    for(const [type,id,portal] of [['worker',clients.workerId,'labor'],['business',clients.businessId,'business'],['prime',clients.primeId,'prime']]){
        const cookie='evo_token='+signToken({id,type,email:'demo@example.invalid',demo:true});
        const dashboard=await fetch(base+'/'+portal+'/dashboard',{headers:{cookie},redirect:'manual'});
        assert.equal(dashboard.status,403,portal);assert.ok(dashboard.headers.getSetCookie().some(c=>c.startsWith('evo_token=;')));
        const home=await fetch(base+'/?public=1',{headers:{cookie},redirect:'manual'});assert.equal(home.status,200);
        assert.ok(home.headers.getSetCookie().some(c=>c.startsWith('evo_token=;')));
    }
    const privateDashboard=await clients.admin.page('/admin/dashboard');assert.equal(privateDashboard.res.status,200);assert.doesNotMatch(privateDashboard.text,/Switch Demo Portal/);
    assert.equal((await clients.admin.page('/api/cms/pages')).res.status,200);
});

test('real sign-in stays persistent across public navigation',async()=>{
    const password='Real-persistent-login-fixture-only';
    const hash=await require('bcryptjs').hash(password,10);
    const [account]=await db.execute("INSERT INTO businesses (company_name,contact_name,email,password_hash,phone,status) VALUES ('Persistent real business','Owner','real-demo-exit-fixture@example.invalid',?,'0','active')",[hash]);
    try{
        const login=await fetch(base+'/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'real-demo-exit-fixture@example.invalid',password}),redirect:'manual'});
        const token=login.headers.getSetCookie().find(c=>c.startsWith('evo_token='));assert.match(token,/Max-Age=/i);
        const home=await fetch(base+'/?public=1',{headers:{cookie:token.split(';')[0]},redirect:'manual'});assert.equal(home.status,200);assert.ok(!home.headers.getSetCookie().some(c=>c.startsWith('evo_token=;')));
        const adminHome=await clients.admin.request('/?public=1');assert.equal(adminHome.status,200);assert.ok(!adminHome.headers.getSetCookie().some(c=>c.startsWith('evo_token=;')));
    }finally{await db.execute('DELETE FROM businesses WHERE id=?',[account.insertId]);}
});


test('real admin sign-in replaces an old demo session and displays rejected credentials',async()=>{
    const email=`private-admin-${Date.now()}@example.invalid`,password='Private-admin-login-fixture-only';
    const account=await require('../server/services/provision-admin')(db,{email,password});
    try{
        const demoCookie='evo_token='+signToken({id:clients.businessId,type:'business',email:'demo-business@evoconnect.io',demo:true});
        const form=await fetch(base+'/admin/login',{headers:{cookie:demoCookie},redirect:'manual'});assert.equal(form.status,200);const html=await form.text();assert.match(html,/Administrator Sign In/);assert.match(html,/action="\/admin\/login"/);assert.doesNotMatch(html,/class="demo-login-grid"|class="demo-switch-grid"/);
        const startingSessions=[demoCookie,'evo_token='+signToken({id:account.id,email,type:'admin',demo:true})];
        for(const cookie of startingSessions){
            const result=await fetch(base+'/admin/login',{method:'POST',headers:{cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email,password,userType:'worker'}),redirect:'manual'});
            assert.equal(result.headers.get('location'),'/admin/dashboard');
            const header=result.headers.getSetCookie().find(c=>c.startsWith('evo_token=')&&!c.startsWith('evo_token=;'));assert.ok(header);assert.match(header,/Max-Age=/);
            const token=decodeURIComponent(header.split(';')[0].slice('evo_token='.length));const claims=require('jsonwebtoken').verify(token,require('../server/middleware/auth').JWT_SECRET);assert.equal(claims.type,'admin');assert.notEqual(claims.demo,true);
            const dashboard=await fetch(base+'/admin/dashboard',{headers:{cookie:header.split(';')[0]},redirect:'manual'});assert.equal(dashboard.status,200);
            const cms=await fetch(base+'/api/cms/session',{method:'POST',headers:{authorization:'Bearer '+token}});assert.equal(cms.status,200);
        }
        const browser=client('business',clients.businessId);
        for(const path of ['/login','/admin/login']){
            const failed=await browser.post(path,{email,password:'Incorrect-fixture-password'});assert.equal(failed.headers.get('location'),path);
            const rejected=await browser.page(path);assert.match(rejected.text,/Invalid email or password/);assert.doesNotMatch(rejected.text,/Incorrect-fixture-password/);
        }
        const recovery=await browser.post('/forgot-password',{email:'missing-recovery-fixture@example.invalid',userType:'admin'});assert.equal(recovery.status,200);assert.match(await recovery.text(),/If that email is registered/);
        const expiredReset=await browser.page('/reset-password/missing-reset-fixture-token');assert.equal(expiredReset.res.headers.get('location'),'/forgot-password');
        assert.match((await browser.page('/forgot-password')).text,/This reset link is invalid or has expired/);
        const workerHash=await require('bcryptjs').hash('Worker-signin-fixture-only',10);
        const [worker]=await db.execute("INSERT INTO workers (full_name,email,password_hash,phone,trade_category,status) VALUES ('Private admin role check',? ,?,'0','electrical','active')",[email,workerHash]);
        try{
            const roleCheck=await fetch(base+'/admin/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email,password:'Worker-signin-fixture-only',userType:'worker'}),redirect:'manual'});assert.equal(roleCheck.headers.get('location'),'/admin/login');assert.ok(!roleCheck.headers.getSetCookie().some(c=>c.startsWith('evo_token=')));
        }finally{await db.execute('DELETE FROM workers WHERE id=?',[worker.insertId]);}
    }finally{await db.execute('DELETE FROM admins WHERE id=?',[account.id]);}
});

test('linked and project-matched members can message and share private documents',async()=>{
    const [b]=await db.execute("INSERT INTO businesses (company_name,contact_name,email,password_hash,phone,status) VALUES ('Share Business','B',?, 'unused','0','active')",[ `share-b-${Date.now()}@example.invalid` ]);
    const [p]=await db.execute("INSERT INTO primes (company_name,contact_name,email,password_hash,phone,sam_uei,active) VALUES ('Share Prime','P',?, 'unused','0','UEI',1)",[ `share-p-${Date.now()}@example.invalid` ]);
    const business=client('business',b.insertId), prime=client('prime',p.insertId);
    const oppId=`flagship-share-${Date.now()}`;
    await db.execute("INSERT INTO opportunities (id,title,scope_summary,category,category_name,status,due_date,posted_by,posted_by_type,posted_by_name,listing_type) VALUES (?,'Shared Project','Scope','General','General','published','2099-01-01',?,'prime','Share Prime','opportunity')",[oppId,p.insertId]);
    await db.execute("INSERT INTO applications (opportunity_id,applicant_type,applicant_id,status) VALUES (?,'business',?,'approved')",[oppId,b.insertId]);
    try{
        const msgPage=await business.page('/business/messages');
        assert.equal(msgPage.res.status,200);
        assert.match(msgPage.text,new RegExp(`value="prime:${p.insertId}"`));
        const csrfToken=msgPage.text.match(/name="_csrf" value="([^"]+)"/)[1];
        const form=new FormData();
        form.set('_csrf',csrfToken);
        form.set('recipient_key',`prime:${p.insertId}`);
        form.set('subject','Project COI');
        form.set('body','Attached is our insurance certificate.');
        form.set('document',new Blob([pdf],{type:'application/pdf'}),'coi.pdf');
        const sendRes=await business.request('/business/messages/send',{method:'POST',body:form});
        assert.equal(sendRes.status,302);
        const [[doc]]=await db.execute('SELECT * FROM shared_documents WHERE sender_type=? AND sender_id=? AND receiver_type=? AND receiver_id=?',['business',b.insertId,'prime',p.insertId]);
        assert.ok(doc);
        assert.equal(doc.opportunity_id,oppId);
        assert.equal((await prime.request(`/shared-documents/${doc.id}?download=1`)).status,200);
        assert.equal((await clients.other.request(`/shared-documents/${doc.id}`)).status,404);
        // Give the receiver a valid CSRF token so this exercises the ownership
        // check (404), not the CSRF guard (403).
        assert.equal((await prime.page('/prime/messages')).res.status,200);
        assert.equal((await prime.post(`/prime/shared-documents/${doc.id}/delete`)).status,404);
        const [[stillThere]]=await db.execute('SELECT id FROM shared_documents WHERE id=?',[doc.id]);
        assert.ok(stillThere,'receiver must not be able to delete a shared document');
        assert.equal((await business.post(`/business/shared-documents/${doc.id}/delete`)).status,302);
        assert.equal((await prime.request(`/shared-documents/${doc.id}`)).status,404);
    }finally{
        await db.execute('DELETE FROM applications WHERE opportunity_id=?',[oppId]);
        await db.execute('DELETE FROM opportunities WHERE id=?',[oppId]);
        await db.execute('DELETE FROM businesses WHERE id=?',[b.insertId]);
        await db.execute('DELETE FROM primes WHERE id=?',[p.insertId]);
    }
});

test('free members see NAICS matches beside their statement and posters see matches on each posting',async()=>{
    const id='flagship-match-panel';
    await db.execute('DELETE FROM opportunities WHERE id=?',[id]);
    await db.execute("INSERT INTO opportunities (id,title,scope_summary,category,category_name,status,due_date,naics_codes,posted_by,posted_by_type,listing_type) VALUES (?,'Flagship panel match','Scope','Construction','Construction','published','2099-01-01','[\"541620\"]',?,'prime','opportunity')",[id,clients.primeId]);
    const [[before]]=await db.execute('SELECT naics_codes FROM businesses WHERE id=?',[clients.businessId]);
    try{
        const docs=await clients.business.page('/business/documents');
        assert.equal(docs.res.status,200);assert.match(docs.text,/Your NAICS codes and automatic matches/);assert.doesNotMatch(docs.text,/Encrypted/);
        const saved=await clients.business.post('/business/matches/codes',{naics_codes:'541620, 237130',redirect_to:'documents'});
        assert.equal(saved.status,302);assert.equal(saved.headers.get('location'),'/business/documents#naics-matches');
        const [[row]]=await db.execute('SELECT naics_codes FROM businesses WHERE id=?',[clients.businessId]);assert.deepEqual(typeof row.naics_codes==='string'?JSON.parse(row.naics_codes):row.naics_codes,['237130','541620']);
        const after=await clients.business.page('/business/documents');assert.match(after.text,/Flagship panel match/);
        assert.equal((await clients.business.post('/business/matches/codes',{naics_codes:'999999'})).status,400);
        const listings=await clients.prime.page('/prime/opportunities');assert.equal(listings.res.status,200);
        assert.match(listings.text,/matching small business/);assert.match(listings.text,/Flagship fixture business/);
        const dashboard=await clients.prime.page('/prime/dashboard');assert.match(dashboard.text,/Automatic matches/);
        const workerDocs=await clients.worker.page('/labor/documents');assert.match(workerDocs.text,/Your NAICS codes and automatic matches/);
    }finally{
        await db.execute('UPDATE businesses SET naics_codes=? WHERE id=?',[typeof before.naics_codes==='string'?before.naics_codes:JSON.stringify(before.naics_codes),clients.businessId]);
        await db.execute('DELETE FROM opportunities WHERE id=?',[id]);
    }
});

async function setPlan(tier,status){await db.execute('UPDATE primes SET subscription_tier=?,subscription_status=? WHERE id=?',[tier,status,clients.primeId]);}
test('invite all matches, CSV export and posting insights need an active Pro or Enterprise plan',async()=>{
    const id='flagship-pro-tools';
    await db.execute('DELETE FROM opportunities WHERE id=?',[id]);
    await db.execute("INSERT INTO opportunities (id,title,scope_summary,category,category_name,status,due_date,naics_codes,posted_by,posted_by_type,listing_type) VALUES (?,'Flagship pro tools','Scope','Construction','Construction','published','2099-01-01','[\"237130\"]',?,'prime','opportunity')",[id,clients.primeId]);
    const invites=async()=>(await db.execute("SELECT COUNT(*) AS n FROM messages WHERE opportunity_id=? AND message_type='invite' AND receiver_type='business' AND receiver_id=?",[id,clients.businessId]))[0][0].n;
    try{
        await setPlan('pro','none');
        const basic=await clients.prime.page(`/prime/opportunities/${id}/matches`);
        assert.equal(basic.res.status,200);assert.match(basic.text,/Invite all matches \(Pro\)/);
        for(const url of [`/prime/opportunities/${id}/matches.csv`,`/prime/opportunities/${id}/insights`,'/prime/search/businesses.csv','/prime/search/workers.csv','/prime/outreach','/prime/outreach.csv']){
            const res=await clients.prime.request(url);assert.equal(res.status,302,url);assert.equal(res.headers.get('location'),'/prime/billing',url);
        }
        const blocked=await clients.prime.post(`/prime/opportunities/${id}/invite-all`);
        assert.equal(blocked.headers.get('location'),'/prime/billing');assert.equal(await invites(),0);

        await setPlan('pro','active');
        const pro=await clients.prime.page(`/prime/opportunities/${id}/matches`);
        assert.match(pro.text,/Invite all \d+ match/);assert.match(pro.text,/Download CSV/);
        const sent=await clients.prime.post(`/prime/opportunities/${id}/invite-all`);
        assert.equal(sent.status,302);assert.equal(sent.headers.get('location'),`/prime/opportunities/${id}/matches`);
        assert.equal(await invites(),1);
        const after=await clients.prime.page(`/prime/opportunities/${id}/matches`);assert.match(after.text,/Invited \d+ matched member/);assert.match(after.text,/Invited or applied/);
        await clients.prime.post(`/prime/opportunities/${id}/invite-all`);assert.equal(await invites(),1,'members are invited once');
        const [[note]]=await db.execute("SELECT COUNT(*) AS n FROM notifications n JOIN messages m ON m.id=n.message_id WHERE m.opportunity_id=? AND n.user_type='business' AND n.user_id=?",[id,clients.businessId]);assert.equal(note.n,1);

        const matchCsv=await clients.prime.request(`/prime/opportunities/${id}/matches.csv`);
        assert.equal(matchCsv.status,200);assert.match(matchCsv.headers.get('content-type'),/text\/csv/);
        const matchText=await matchCsv.text();assert.match(matchText,/Flagship fixture business/);assert.match(matchText,/DBE/);assert.match(matchText,/,Yes,/);assert.doesNotMatch(matchText,/@example\.invalid/);
        const searchCsv=await clients.prime.request('/prime/search/businesses.csv?state=TX');
        assert.equal(searchCsv.status,200);const searchText=await searchCsv.text();assert.match(searchText,/Flagship fixture business/);assert.doesNotMatch(searchText,/@example\.invalid/);
        assert.equal((await clients.prime.request('/prime/search/workers.csv')).status,200);
        const insights=await clients.prime.page(`/prime/opportunities/${id}/insights`);
        assert.equal(insights.res.status,200);assert.match(insights.text,/Members invited/);assert.match(insights.text,/Flagship pro tools/);
        assert.equal((await clients.other.request(`/prime/opportunities/${id}/insights`)).status,404,'other primes cannot see insights');
        assert.equal((await clients.prime.request('/prime/outreach')).headers.get('location'),'/prime/billing','outreach report is Enterprise only');
        const search=await clients.prime.page('/prime/search/businesses?state=TX');assert.match(search.text,/Download CSV/);assert.match(search.text,/Save search \(Enterprise\)/);
    }finally{
        await db.execute("DELETE n FROM notifications n JOIN messages m ON m.id=n.message_id WHERE m.opportunity_id=?",[id]);
        await db.execute('DELETE FROM messages WHERE opportunity_id=?',[id]);
        await db.execute('DELETE FROM opportunities WHERE id=?',[id]);
        await setPlan('basic','none');
    }
});

test('Enterprise outreach report, saved searches and the match alert and weekly email jobs',async()=>{
    const id='flagship-enterprise-tools';
    const alertId='flagship-alert-posting';
    await db.execute('DELETE FROM opportunities WHERE id IN (?,?)',[id,alertId]);
    await db.execute("INSERT INTO opportunities (id,title,scope_summary,category,category_name,status,due_date,naics_codes,posted_by,posted_by_type,listing_type) VALUES (?,'Flagship enterprise tools','Scope','Construction','Construction','published','2099-01-01','[\"237130\"]',?,'prime','opportunity')",[id,clients.primeId]);
    await db.execute("INSERT INTO opportunities (id,title,scope_summary,category,category_name,status,due_date,naics_codes,posted_by,posted_by_type,listing_type) VALUES (?,'Flagship alert posting','Scope','Construction','Construction','published','2099-01-01','[\"541990\"]',?,'prime','opportunity')",[alertId,clients.primeId]);
    try{
        await setPlan('enterprise','active');
        await clients.prime.page(`/prime/opportunities/${id}/matches`);
        await clients.prime.post(`/prime/opportunities/${id}/invite-all`);
        const report=await clients.prime.page('/prime/outreach?days=all');
        assert.equal(report.res.status,200);assert.match(report.text,/Flagship fixture business/);assert.match(report.text,/Invitation to apply/);assert.match(report.text,/DBE: /);
        const reportCsv=await clients.prime.request('/prime/outreach.csv?days=30');assert.equal(reportCsv.status,200);
        const csvText=await reportCsv.text();assert.match(csvText,/Invitation to apply,Account owner,Flagship fixture business/);assert.doesNotMatch(csvText,/@example\.invalid/);

        const search=await clients.prime.page('/prime/search/businesses?state=TX');assert.match(search.text,/Save search \+ weekly email/);
        const saved=await clients.prime.post('/prime/saved-searches',{kind:'businesses',name:'Texas DBE',query:'state=TX&cert=dbe&bogus=1&page=2'});
        assert.equal(saved.status,302);assert.equal(saved.headers.get('location'),'/prime/search/businesses?state=TX&cert=dbe');
        const [[row]]=await db.execute("SELECT * FROM saved_searches WHERE prime_id=? AND name='Texas DBE'",[clients.primeId]);
        assert.deepEqual(JSON.parse(row.filters),{state:'TX',cert:'dbe'});
        const tools=await clients.prime.page('/prime/tools');assert.match(tools.text,/Texas DBE/);assert.match(tools.text,/New-match email alerts are/);
        assert.equal((await clients.other.request(`/prime/saved-searches/${row.id}`)).status,404,'saved searches are private');

        const digest=require('../server/services/saved-search-digest');
        const mail=[];const send=async m=>{mail.push(m);};
        assert.equal((await digest.run(db,{send,baseUrl:'https://test.invalid'})).emails,0,'nothing is sent before a week has passed');
        await db.execute('UPDATE saved_searches SET last_sent_at=NOW() - INTERVAL 8 DAY, created_at=NOW() - INTERVAL 9 DAY WHERE id=?',[row.id]);
        await db.execute('UPDATE businesses SET created_at=NOW() - INTERVAL 1 DAY WHERE id=?',[clients.businessId]);
        await digest.run(db,{send,baseUrl:'https://test.invalid'});
        const weekly=mail.find(m=>m.sections.some(s=>s.title.startsWith('Texas DBE')));
        assert.ok(weekly,'weekly email lists the saved search');assert.equal(weekly.to,'flagship-prime@example.invalid');
        assert.ok(weekly.sections.flatMap(s=>s.items).some(i=>i.name==='Flagship fixture business'));
        mail.length=0;await digest.run(db,{send,baseUrl:'https://test.invalid'});
        assert.ok(!mail.some(m=>m.sections.some(s=>s.title.startsWith('Texas DBE'))),'one email per week');

        const alerts=require('../server/services/match-alerts');
        mail.length=0;await alerts.run(db,{send,baseUrl:'https://test.invalid'});
        assert.ok(!mail.some(m=>m.sections.some(s=>s.title==='Flagship alert posting')),'existing matches are a silent baseline');
        await db.execute("DELETE FROM businesses WHERE email='flagship-newmatch@example.invalid'");
        await db.execute("INSERT INTO businesses (company_name,contact_name,email,password_hash,phone,business_type,certifications,sam_uei,sam_registered,naics_codes,city,state,zip,service_radius,profile_pct,status) VALUES ('Flagship new match','Owner','flagship-newmatch@example.invalid','unused','0','LLC','[]','NEWMATCH0001','no','[\"541990\"]','Dallas','TX','75201','statewide',40,'active')");
        await alerts.run(db,{send,baseUrl:'https://test.invalid'});
        const alert=mail.find(m=>m.sections.some(s=>s.title==='Flagship alert posting'));
        assert.ok(alert,'new match is emailed');assert.ok(alert.sections.flatMap(s=>s.items).some(i=>i.name==='Flagship new match'));
        mail.length=0;await alerts.run(db,{send,baseUrl:'https://test.invalid'});
        assert.ok(!mail.some(m=>m.sections.some(s=>s.title==='Flagship alert posting')),'each match is emailed once');

        await clients.prime.page('/prime/tools');
        assert.equal((await clients.prime.post('/prime/tools/alerts',{match_alerts:'0'})).status,302);
        const [[prime]]=await db.execute('SELECT match_alerts FROM primes WHERE id=?',[clients.primeId]);assert.equal(prime.match_alerts,0);
        assert.equal((await clients.prime.post(`/prime/saved-searches/${row.id}/delete`)).status,302);
        const [[left]]=await db.execute('SELECT COUNT(*) AS n FROM saved_searches WHERE id=?',[row.id]);assert.equal(left.n,0);
    }finally{
        await db.execute("DELETE n FROM notifications n JOIN messages m ON m.id=n.message_id WHERE m.opportunity_id=?",[id]);
        await db.execute('DELETE FROM messages WHERE opportunity_id=?',[id]);
        await db.execute('DELETE FROM opportunities WHERE id IN (?,?)',[id,alertId]);
        await db.execute("DELETE FROM businesses WHERE email='flagship-newmatch@example.invalid'");
        await db.execute('DELETE FROM saved_searches WHERE prime_id=?',[clients.primeId]);
        await db.execute('DELETE FROM match_alerts_sent WHERE opportunity_id=?',[alertId]);
        await db.execute('DELETE FROM match_alert_postings WHERE opportunity_id=?',[alertId]);
        await db.execute('UPDATE primes SET match_alerts=1 WHERE id=?',[clients.primeId]);
        await setPlan('basic','none');
    }
});

test('Enterprise team seats: invite, join, sign in, owner-only pages, attribution, limits and removal',async()=>{
    const crypto=require('node:crypto');
    const seatEmail='flagship-seat@example.invalid';
    const id='flagship-seat-posting';
    const token='a'.repeat(64);
    const seatRow=async()=>(await db.execute('SELECT * FROM prime_seats WHERE email=?',[seatEmail]))[0][0];
    await db.execute('DELETE FROM prime_seats WHERE prime_id=?',[clients.primeId]);
    await db.execute('DELETE FROM opportunities WHERE id=?',[id]);
    await db.execute("INSERT INTO opportunities (id,title,scope_summary,category,category_name,status,due_date,naics_codes,posted_by,posted_by_type,listing_type) VALUES (?,'Flagship seat posting','Scope','Construction','Construction','published','2099-01-01','[\"237130\"]',?,'prime','opportunity')",[id,clients.primeId]);
    try{
        await setPlan('pro','active');
        await clients.prime.page('/prime/tools');
        assert.equal((await clients.prime.post('/prime/team/invite',{email:seatEmail})).headers.get('location'),'/prime/billing','team seats are Enterprise only');

        await setPlan('enterprise','active');
        const tools=await clients.prime.page('/prime/tools');assert.match(tools.text,/Invite teammate/);assert.match(tools.text,/0 of 4 teammates/);
        await clients.prime.post('/prime/team/invite',{email:'flagship-business@example.invalid'});
        const [taken]=await db.execute("SELECT 1 FROM prime_seats WHERE email='flagship-business@example.invalid'");assert.equal(taken.length,0,'an email registered elsewhere cannot be a seat');
        assert.equal((await clients.prime.post('/prime/team/invite',{email:seatEmail})).status,302);
        const invited=await seatRow();assert.equal(invited.status,'invited');assert.equal(invited.password_hash,null);
        await db.execute('UPDATE prime_seats SET invite_token_hash=? WHERE id=?',[crypto.createHash('sha256').update(token).digest('hex'),invited.id]);

        const joinPage=await fetch(base+`/team/join/${token}`);assert.equal(joinPage.status,200);assert.match(await joinPage.text(),/Join Flagship fixture prime/);
        assert.equal((await fetch(base+'/team/join/'+'b'.repeat(64))).status,404);
        const mismatch=await fetch(base+`/team/join/${token}`,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({name:'Sam Seat',password:'Seat-password-1',confirm_password:'nope'}),redirect:'manual'});
        assert.equal(mismatch.status,400);
        const joined=await fetch(base+`/team/join/${token}`,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({name:'Sam Seat',password:'Seat-password-1',confirm_password:'Seat-password-1'}),redirect:'manual'});
        assert.equal(joined.status,302);assert.equal(joined.headers.get('location'),'/prime/dashboard');
        assert.ok(joined.headers.getSetCookie().some(c=>c.startsWith('evo_token=')));
        assert.equal((await fetch(base+`/team/join/${token}`)).status,404,'invitation links work once');
        const seat=await seatRow();assert.equal(seat.status,'active');

        const login=await fetch(base+'/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:seatEmail,password:'Seat-password-1'}),redirect:'manual'});
        assert.equal(login.headers.get('location'),'/prime/dashboard');
        const loginCookie=login.headers.getSetCookie().find(c=>c.startsWith('evo_token=')).split(';')[0];
        const viaLogin=await fetch(base+'/prime/opportunities',{headers:{cookie:loginCookie},redirect:'manual'});assert.equal(viaLogin.status,200);assert.match(await viaLogin.text(),/Flagship seat posting/);

        const teammate=client('prime',clients.primeId,{seat:seat.id,email:seatEmail,name:'Sam Seat'});
        const dash=await teammate.page('/prime/dashboard');assert.equal(dash.res.status,200);assert.doesNotMatch(dash.text,/Billing &amp; Subscription/);
        for(const url of ['/prime/billing','/prime/profile/edit']){const r=await teammate.request(url);assert.equal(r.status,302,url);assert.equal(r.headers.get('location'),'/prime/dashboard',url);}
        const teamView=await teammate.page('/prime/tools');assert.match(teamView.text,/Sam Seat/);assert.doesNotMatch(teamView.text,/Invite teammate/);
        assert.equal((await teammate.post('/prime/team/invite',{email:'flagship-seat2@example.invalid'})).headers.get('location'),'/prime/dashboard');

        await teammate.page(`/prime/opportunities/${id}/matches`);
        await teammate.post(`/prime/opportunities/${id}/invite-all`);
        const [[msg]]=await db.execute("SELECT sender_seat_id FROM messages WHERE opportunity_id=? AND message_type='invite'",[id]);assert.equal(msg.sender_seat_id,seat.id);
        const report=await clients.prime.page('/prime/outreach?days=all');assert.match(report.text,/Sam Seat/);
        const reportCsv=await (await clients.prime.request('/prime/outreach.csv?days=all')).text();assert.match(reportCsv,/Invitation to apply,Sam Seat,Flagship fixture business/);

        await teammate.page('/prime/messages');
        assert.equal((await teammate.post('/prime/messages/send',{recipient_key:`admin:${clients.adminId}`,subject:'Flagship seat message',body:'Question from a teammate'})).status,302);
        const [[direct]]=await db.execute("SELECT sender_seat_id,sender_business_name FROM messages WHERE subject='Flagship seat message'");
        assert.equal(direct.sender_seat_id,seat.id);assert.equal(direct.sender_business_name,'Sam Seat, Flagship fixture prime');
        await clients.prime.page('/prime/messages');
        assert.equal((await clients.prime.post('/prime/messages/send',{recipient_key:`admin:${clients.adminId}`,subject:'Flagship owner message',body:'Question from the owner'})).status,302);
        const sentView=await clients.prime.page('/prime/messages');
        assert.match(sentView.text,/Sent by Sam Seat/);assert.match(sentView.text,/Sent by Account owner/);
        const adminInbox=await clients.admin.page('/admin/messages');assert.match(adminInbox.text,/Sam Seat, Flagship fixture prime/);

        await teammate.page('/prime/settings');
        assert.equal((await teammate.post('/prime/settings/password',{current_password:'Seat-password-1',new_password:'Seat-password-2',confirm_password:'Seat-password-2'})).status,302);
        assert.ok(await require('bcryptjs').compare('Seat-password-2',(await seatRow()).password_hash),'a teammate changes their own password');
        const [[owner]]=await db.execute('SELECT password_hash FROM primes WHERE id=?',[clients.primeId]);assert.equal(owner.password_hash,'unused');

        for(let i=2;i<=4;i++)await clients.prime.post('/prime/team/invite',{email:`flagship-seat${i}@example.invalid`});
        await clients.prime.post('/prime/team/invite',{email:'flagship-seat5@example.invalid'});
        const [[count]]=await db.execute("SELECT COUNT(*) AS n FROM prime_seats WHERE prime_id=? AND status<>'removed'",[clients.primeId]);assert.equal(count.n,4,'owner plus 4 teammates');

        await setPlan('enterprise','past_due');
        const paused=await teammate.request('/prime/dashboard');assert.equal(paused.status,302);assert.equal(paused.headers.get('location'),'/login');
        const pausedLogin=await fetch(base+'/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:seatEmail,password:'Seat-password-2'}),redirect:'manual'});
        assert.equal(pausedLogin.headers.get('location'),'/login');
        await setPlan('enterprise','active');
        const back=client('prime',clients.primeId,{seat:seat.id,email:seatEmail,name:'Sam Seat'});
        assert.equal((await back.request('/prime/dashboard')).status,200);

        await clients.prime.page('/prime/tools');
        assert.equal((await clients.prime.post(`/prime/team/${seat.id}/remove`)).status,302);
        const removed=await back.request('/prime/dashboard');assert.equal(removed.status,302);assert.equal(removed.headers.get('location'),'/login');
        assert.equal((await fetch(base+'/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:seatEmail,password:'Seat-password-2'}),redirect:'manual'})).headers.get('location'),'/login');
        assert.equal((await clients.other.post(`/prime/team/${seat.id}/remove`)).status!==200,true);
    }finally{
        await db.execute("DELETE n FROM notifications n JOIN messages m ON m.id=n.message_id WHERE m.opportunity_id=?",[id]);
        await db.execute('DELETE FROM messages WHERE opportunity_id=?',[id]);
        await db.execute('DELETE FROM opportunities WHERE id=?',[id]);
        await db.execute("DELETE n FROM notifications n JOIN messages m ON m.id=n.message_id WHERE m.subject IN ('Flagship seat message','Flagship owner message')");
        await db.execute("DELETE FROM messages WHERE subject IN ('Flagship seat message','Flagship owner message')");
        await db.execute('DELETE FROM prime_seats WHERE prime_id=?',[clients.primeId]);
        await setPlan('basic','none');
    }
});

test('a statement services description is offered on the business profile without overwriting the typed one', async () => {
    const PDFDocument = require('pdfkit');
    const statement = await new Promise((resolve, reject) => {
        const doc = new PDFDocument(); const chunks = [];
        doc.on('data', c => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
        doc.text('Fixture Statement LLC').text('WHAT WE DO').text('Secure software development and cloud hosting for public agencies.')
            .text('NAICS Codes').text('513210 - Software Publishers'); doc.end();
    });
    const [[before]] = await db.execute('SELECT service_description FROM businesses WHERE id=?', [clients.businessId]);
    await clients.business.page('/business/documents');
    assert.equal((await clients.business.upload('business', statement)).status, 302);
    const [[after]] = await db.execute('SELECT service_description FROM businesses WHERE id=?', [clients.businessId]);
    assert.equal(after.service_description, before.service_description, 'typed description is kept');
    const profile = await clients.business.page('/business/profile');
    assert.match(profile.text, /From your capability statement/);
    assert.match(profile.text, /Secure software development and cloud hosting for public agencies\./);
    await db.execute('UPDATE businesses SET service_description=? WHERE id=?', ['Secure software development and cloud hosting for public agencies.', clients.businessId]);
    assert.doesNotMatch((await clients.business.page('/business/profile')).text, /From your capability statement/, 'offer disappears once used');
    await db.execute('UPDATE businesses SET service_description=? WHERE id=?', [before.service_description, clients.businessId]);
});

test('work states persist independently of the business address and can be cleared', async () => {
    const { business, businessId } = clients;
    const page = await business.page('/business/matches');
    assert.equal(page.res.status, 200);
    assert.match(page.text, /Preferred work states/);
    try {
        assert.equal((await business.post('/business/matches/states', {states:'NJ'})).status,302);
        const saved = await business.page('/business/matches');
        assert.match(saved.text,/Current coverage: NJ/);
        assert.equal((await business.post('/business/matches/states')).status,302);
        assert.match((await business.page('/business/matches')).text,/Current coverage: Nationwide/);
    } finally {
        await db.execute("DELETE FROM work_preferences WHERE member_type='business' AND member_id=?",[businessId]);
    }
});

test('public board sorts same-day deadlines before paging and locates deep links', async () => {
    const prefix = 'flagship-ux-' + Date.now();
    const entries = Array.from({length:26}, (_, i) => [
        prefix + '-' + i, prefix + ' bid ' + i, 'Sample work', 'nj', i === 0 ? 'Newark, NJ, 07102' : 'West New York, NJ',
        'Civil', 'Civil', '2099-01-01', '10:' + String(25-i).padStart(2,'0')
    ]);
    try {
        await db.query(`INSERT INTO opportunities
            (id,title,scope_summary,district,district_name,category,category_name,due_date,due_time)
            VALUES ?`,[entries]);
        const board = base + '/opportunities?q=' + prefix + '&sort=closing&state=';
        const page = await (await fetch(board+'NJ')).text();
        assert.equal((page.match(/class="opp-card board-entry/g) || []).length,25);
        assert.ok(page.indexOf(prefix+' bid 25') < page.indexOf(prefix+' bid 24'));
        assert.match(page,/Page 1 of 2/);
        assert.match(await (await fetch(board+'NY')).text(),/No listings found/);
        for (const location of ['newark', '07102']) {
            const local = await (await fetch(board+'NJ&location='+location)).text();
            assert.equal((local.match(/class="opp-card board-entry/g) || []).length, 1);
            assert.match(local, /Newark, NJ, 07102/);
        }
        assert.match(await (await fetch(board+'NJ&location=Sample')).text(), /No listings found/);
        assert.match(await (await fetch(board+'NJ&location=%25')).text(), /No listings found/);
        const linked = await (await fetch(board+'NJ&view='+prefix+'-0')).text();
        assert.match(linked,/Page 2 of 2/);
        assert.match(linked,/data-has-selected="1"/);
    } finally {
        await db.execute('DELETE FROM opportunities WHERE id LIKE ?', [prefix+'-%']);
    }
});

test('opportunity reports are private to active members of each portal', async () => {
    for (const [role,portal] of [['worker','labor'],['business','business'],['prime','prime']]) {
        const {res,text} = await clients[role].page('/'+portal+'/report');
        assert.equal(res.status,200);
        assert.match(res.headers.get('cache-control'),/no-store/);
        assert.match(text,/member-report.css/);
        assert.match(text,/id="report-list"/);
        assert.match(text,new RegExp('href="/'+portal+'/report"'));
    }
    assert.equal((await clients.worker.request('/business/report')).status,403);
    assert.notEqual((await fetch(base+'/business/report',{redirect:'manual'})).status,200);
});

test('readiness is separate from opportunities and ratings are private, validated and editable', async()=>{
    for(const [role,portal] of [['business','business'],['worker','labor'],['prime','prime']]){
        const {text,res}=await clients[role].page('/'+portal+'/readiness-report');
        assert.equal(res.status,200);
        assert.match(text,/Your next 90 days/);
        assert.match(text,/readiness-report.css/);
        assert.match(text,/Open opportunity report/);
        assert.match(res.headers.get('cache-control'),/no-store/);
    }
    const path='/business/readiness-report';
    assert.equal((await clients.worker.request(path)).status,403);
    assert.equal((await clients.business.request(path,{method:'POST'})).status,403);
    const ratings={service:'4',performance:'1',capacity:'',finance:'3',contracts:'3',partners:'3',leadership:'4',compliance:'3'};
    try {
        assert.equal((await clients.business.post(path,{...ratings,finance:'9'})).status,400);
        assert.equal((await clients.business.post(path,ratings)).status,303);
        assert.match((await clients.business.page(path)).text,/Past performance · 1\/4/);
        assert.doesNotMatch((await clients.prime.page('/prime/readiness-report')).text,/Past performance · 1\/4/);
        assert.equal((await clients.business.post(path,{...ratings,performance:'4'})).status,303);
        assert.doesNotMatch((await clients.business.page(path)).text,/Past performance · 1\/4/);
    } finally {
        await db.execute("DELETE FROM readiness_assessments WHERE member_type='business' AND member_id=?",[clients.businessId]);
    }
});
