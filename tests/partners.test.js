const test=require('node:test');
const assert=require('node:assert/strict');
const mysql=require('mysql2/promise');
const {spawn}=require('node:child_process');
const {signToken}=require('../server/middleware/auth');
const base='http://127.0.0.1:3196';
function browser(cookie=''){
 let csrf;
 return async(path,data,status=200)=>{
 const r=await fetch(base+path,{redirect:'manual',headers:{cookie},...(data?{method:'POST',body:new URLSearchParams({_csrf:csrf,...data})}:{})});
 const sid=r.headers.getSetCookie().find(s=>s.startsWith('connect.sid='));
 if(sid)cookie=cookie.replace(/;? ?connect.sid=[^;]+/,'')+'; '+sid.split(';')[0];
 const body=await r.text();csrf=body.match(/name="csrf-token" content="([^"]+)"/)?.[1]||body.match(/name="_csrf" value="([^"]+)"/)?.[1]||csrf;
 assert.equal(r.status,status,path+' '+body.slice(0,120));return body;
 };
}
test('partner review, isolation, registration attribution and suspension',async t=>{
 const database='evo_multi_test_'+process.pid+'_partners_test';
 const cfg={host:process.env.DB_HOST||'127.0.0.1',user:process.env.DB_USER||'dev',password:process.env.DB_PASSWORD};
 const db=await mysql.createConnection(cfg);
 await db.query('CREATE DATABASE '+database);
 await db.query('USE '+database);
 const child=spawn(process.execPath,['server/index.js'],{env:{...process.env,NODE_ENV:'development',DB_HOST:cfg.host,DB_USER:cfg.user,DB_NAME:database,PORT:'3196',EMAIL_USER:'',RESEND_API_KEY:'',OPPORTUNITY_IMPORT:'off',EVOALLIANCE_FEED_SECRET:''},stdio:'ignore'});
 t.after(async()=>{if(child.exitCode===null){const done=require('node:events').once(child,'exit');child.kill();await done}await db.query('DROP DATABASE '+database);await db.end()});
 for(let i=0;i<240;i++){try{if((await fetch(base+'/api/health')).ok)break}catch{}await new Promise(r=>setTimeout(r,100))}
 const [[a]]=await db.query('SELECT id FROM admins LIMIT 1');
 const admin=browser('evo_token='+signToken({type:'admin',id:a.id,email:'test@example.invalid'}));
 const anon=browser(),member=browser(),rep=browser();
 assert.doesNotMatch(await anon('/partners'),/Crack The Code/);
 await anon('/partners/crack-the-code',null,404);
 assert.match(await admin('/partners/crack-the-code'),/PRIVATE PARTNERSHIP/);
 await anon('/admin/partners',null,302);
 await anon('/partners/apply');
 const profile={name:'Academy',email:'contact@example.invalid',category:1,consent:'yes',type:'School',contact:'Staff',title:'Director',website:'https://example.org',phone:'5555555555',area:'Texas',industry:'Trades',audience:'Workers',size:20,collaboration:'Workshop',objectives:'Training'};
 await anon('/partners/apply',{...profile,consent:''},400);
 await anon('/partners/apply',profile,302);
 const [[p]]=await db.query("SELECT id FROM sp_orgs WHERE name='Academy'");
 const path='/admin/partners/'+p.id;
 await admin('/admin/partners');await admin(path);
 const review={...profile,days:30,policy:'First',stage:'Approved'};
 await admin(path+'/review',{...review,stage:'Under Review'},302);
 await admin(path+'/review',review,302);
 await admin(path+'/page',{slug:'academy',state:'Published',confirm:'yes'},302);
 const credentials={email:'rep@example.invalid',password:'test-only-password'};
 await admin(path+'/rep',credentials,302);
 await rep('/partner/login');await rep('/partner/login',credentials,302);
 const page=await rep('/partner/dashboard');assert.match(page,/Academy/);
 await rep('/partner/qr');
 await rep(path,null,302);
 await admin('/admin/partners/1/item',{kind:'Document',title:'Confidential',visibility:'Internal'},302);
 await rep('/partner/files/1',null,404);
 await member('/partners/academy');await member('/register?ref=academy');
 await member('/labor/register',{step:1,full_name:'Test Member',phone:'5555555555',email:'member@example.invalid',password:credentials.password,confirm_password:credentials.password},302);
 await member('/labor/register',{step:2,trade_category:'electrical'},302);
 await member('/labor/register',{step:3,city:'Dallas',state:'TX',zip:'75201'},302);
 assert.match(await rep('/partner/dashboard'),/Registration · 1/);
 await admin(path+'/review',{...review,stage:'Suspended'},302);
 await rep('/partner/dashboard',null,302);await anon('/partners/academy',null,404);
});
