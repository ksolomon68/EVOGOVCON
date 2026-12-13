'use strict';
const {getDb}=require('../database');
const crypto=require('crypto');
const query=async(sql,args=[],db=getDb())=>(await db.execute(sql,args))[0];
const one=async(...args)=>(await query(...args))[0];
async function transaction(fn){
 const db=await getDb().getConnection();
 try{await db.beginTransaction();const result=await fn(db);await db.commit();return result}
 catch(e){await db.rollback();throw e}finally{db.release()}
}
const categories=['Education & Training Partners','Business & Economic Development Partners','Prime Contractor Partners','Workforce Development Partners','Technology & Innovation Partners','Community & Resource Partners','Government & Institutional Collaborators'];
const stages=['Prospect / Discovery','Submitted','Under Review','Discovery Meeting','Due Diligence','Pilot Proposed','Pilot Active','Agreement Pending','Approved','Active','Declined','Suspended','Archived'];
const approved=p=>p&&['Approved','Active'].includes(p.stage)&&p.slug!=='crack-the-code';
const uid=()=>crypto.randomBytes(12).toString('hex');
const audit=(org,actor,message,db)=>query('INSERT INTO sp_history(org,actor,message) VALUES(?,?,?)',[org,actor,message],db);
async function migrate(){
 const tables={
 programs:'id INT AUTO_INCREMENT PRIMARY KEY,org INT,kind VARCHAR(40),title VARCHAR(180),config JSON,enabled BOOLEAN DEFAULT 1,created TIMESTAMP DEFAULT CURRENT_TIMESTAMP,INDEX(org)',
 enrollments:'id INT AUTO_INCREMENT PRIMARY KEY,program INT,member VARCHAR(80),source INT,steps JSON,feedback TEXT,attended BOOLEAN DEFAULT 0,complete BOOLEAN DEFAULT 0,created TIMESTAMP DEFAULT CURRENT_TIMESTAMP,updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE(program,member)',
 categories:'id INT AUTO_INCREMENT PRIMARY KEY,name VARCHAR(160) UNIQUE,enabled BOOLEAN DEFAULT 1',
 orgs:"id INT AUTO_INCREMENT PRIMARY KEY,slug VARCHAR(90) UNIQUE,code VARCHAR(32) UNIQUE,name VARCHAR(180),email VARCHAR(254),category INT,stage VARCHAR(40),manager VARCHAR(160),profile JSON,page JSON,state VARCHAR(30) DEFAULT 'Draft',days INT DEFAULT 30,policy VARCHAR(10) DEFAULT 'First',created TIMESTAMP DEFAULT CURRENT_TIMESTAMP,INDEX(stage)",
 history:'id INT AUTO_INCREMENT PRIMARY KEY,org INT,actor VARCHAR(100),message TEXT,created TIMESTAMP DEFAULT CURRENT_TIMESTAMP,INDEX(org)',
 reps:'id INT AUTO_INCREMENT PRIMARY KEY,org INT,email VARCHAR(254) UNIQUE,hash VARCHAR(100),enabled BOOLEAN DEFAULT 1,INDEX(org)',
 items:'id INT AUTO_INCREMENT PRIMARY KEY,org INT,kind VARCHAR(50),title VARCHAR(200),details JSON,visibility VARCHAR(30),file MEDIUMBLOB,created TIMESTAMP DEFAULT CURRENT_TIMESTAMP,INDEX(org,kind)',
 events:'id INT AUTO_INCREMENT PRIMARY KEY,org INT,kind VARCHAR(40),campaign VARCHAR(80),member VARCHAR(80),created TIMESTAMP DEFAULT CURRENT_TIMESTAMP,UNIQUE(kind,member),INDEX(org,created)'
 };
 for(const [name,fields] of Object.entries(tables))await query('CREATE TABLE IF NOT EXISTS sp_'+name+' ('+fields+') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
 for(const [i,name] of categories.entries())await query('INSERT IGNORE INTO sp_categories(id,name) VALUES(?,?)',[i+1,name]);
 await query("INSERT IGNORE INTO sp_orgs(slug,code,name,category,stage,profile,page,state) VALUES('crack-the-code',?,'Crack The Code',1,?,?,?,'Private Preview')",[uid(),stages[0],JSON.stringify({collaboration:'Government contractor readiness, technology integration, community onboarding and joint educational programs.'}),JSON.stringify({headline:'From Contracting Education to Contracting Execution',intro:'Proposed 30-day contractor readiness pilot for 10–20 participants.'})]);
}
async function track(req,p,kind){
 if(req.user||req.session.partner||!approved(p))return;
 let ref=req.session.source;
 if(!ref||ref.until<Date.now()||p.policy==='Last'&&kind!=='Start'){
 ref=req.session.source={org:p.id,until:Date.now()+p.days*86400000,campaign:String(req.query.campaign||'').replace(/[^a-z0-9_-]/gi,'').slice(0,80),nonce:uid()};
 }
 if(kind==='Start'&&ref.org!==p.id)return;
 await query('INSERT IGNORE INTO sp_events(org,kind,campaign,member) VALUES(?,?,?,?)',[p.id,kind,ref.org===p.id?ref.campaign:'',kind==='Start'?ref.nonce:null]);
}
async function attribute(req,type,id,email){
 const ref=req.session.source;if(!ref||ref.until<Date.now())return;
 delete req.session.source;
 try{
 const p=await one('SELECT * FROM sp_orgs WHERE id=?',[ref.org]);
 if(!approved(p))return;
 if(req.session.partner||p.email?.toLowerCase()===email.toLowerCase()||await one('SELECT id FROM sp_reps WHERE org=? AND email=?',[p.id,email]))return audit(p.id,'system','Self-referral excluded');
 await query("INSERT IGNORE INTO sp_events(org,kind,campaign,member) VALUES(?,'Registration',?,?)",[p.id,ref.campaign,type+':'+id]);
 }catch(e){console.error('Referral attribution failed',e.code)}
}
module.exports={migrate,query,one,transaction,approved,uid,audit,stages,track,attribute};
