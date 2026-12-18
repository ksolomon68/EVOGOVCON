'use strict';
const policy=require('./role-policy');
function pair(a,b){return [a,b].sort((x,y)=>x.type.localeCompare(y.type)||Number(x.id)-Number(y.id));}
async function relationship(db,a,b){const [left,right]=pair(a,b);const [rows]=await db.execute('SELECT * FROM role_connections WHERE left_type=? AND left_id=? AND right_type=? AND right_id=?',[left.type,left.id,right.type,right.id]);return rows[0] || null;}
async function projectRelationship(db,a,b){
    const [rows]=await db.execute(
        `SELECT a.opportunity_id, o.title AS opportunity_title, a.status
         FROM applications a
         JOIN opportunities o ON o.id = a.opportunity_id
         WHERE a.status IN ('approved','awarded')
           AND ((a.applicant_type=? AND a.applicant_id=? AND o.posted_by_type=? AND o.posted_by=?)
             OR (a.applicant_type=? AND a.applicant_id=? AND o.posted_by_type=? AND o.posted_by=?))
         ORDER BY a.applied_date DESC LIMIT 1`,
        [a.type,Number(a.id),b.type,Number(b.id),b.type,Number(b.id),a.type,Number(a.id)]
    );
    return rows[0] || null;
}
async function canCommunicate(db,a,b){
    if(a.type==='admin' || b.type==='admin')return true;
    if(!policy.canConnect(a.type,b.type))return false;
    const conn=await relationship(db,a,b);
    if(conn && conn.status==='accepted')return true;
    return !!(await projectRelationship(db,a,b));
}
async function notify(db,from,to,subject,body){
    const [message]=await db.execute("INSERT INTO messages (sender_type,sender_id,sender_seat_id,sender_business_name,receiver_type,receiver_id,receiver_business_name,message_type,subject,body) VALUES (?,?,?,?,?,?,?,'system',?,?)",[from.type,from.id,from.seat||null,from.name||'EVOGOVCON',to.type,to.id,to.name||'Member',subject,body]);
    await db.execute('INSERT INTO notifications (user_type,user_id,message_id) VALUES (?,?,?)',[to.type,to.id,message.insertId]);
}
async function list(db,actor){
    const [rows]=await db.execute('SELECT * FROM role_connections WHERE (left_type=? AND left_id=?) OR (right_type=? AND right_id=?) ORDER BY updated_at DESC,id DESC',[actor.type,actor.id,actor.type,actor.id]);
    const result=[];
    for(const row of rows){const left=row.left_type===actor.type && row.left_id===Number(actor.id);const type=left?row.right_type:row.left_type,id=left?row.right_id:row.left_id;if(!policy.canConnect(actor.type,type))continue;
        const other=await policy.account(db,type,id);if(!other)continue;
        result.push({...row,peer:{type,id,name:other.name,city:other.city,state:other.state,...(row.status==='accepted'?{email:other.email,phone:other.phone}:{})},incoming:row.requester_type!==actor.type || row.requester_id!==Number(actor.id),target_type:type,target_id:id,target_name:other.name,prime_company_name:other.name,company_name:other.name,prime_contact:other.contact_name || other.name});
    }return result;
}
async function recipients(db,actor){
    const peers=(await list(db,actor)).filter(row=>row.status==='accepted').map(row=>({type:row.peer.type,id:row.peer.id,name:row.peer.name,label:`${row.peer.name} (${row.peer.type==='worker'?'Labor':row.peer.type})`}));
    const seen=new Set(peers.map(p=>`${p.type}:${p.id}`));
    const [projectRows]=await db.execute(
        `SELECT a.applicant_type, a.applicant_id, o.posted_by_type, o.posted_by, o.title
         FROM applications a
         JOIN opportunities o ON o.id = a.opportunity_id
         WHERE a.status IN ('approved','awarded')
           AND ((a.applicant_type=? AND a.applicant_id=?) OR (o.posted_by_type=? AND o.posted_by=?))
         ORDER BY a.applied_date DESC`,
        [actor.type,Number(actor.id),actor.type,Number(actor.id)]
    );
    for(const row of projectRows){
        const isApplicant=row.applicant_type===actor.type && Number(row.applicant_id)===Number(actor.id);
        const type=isApplicant?row.posted_by_type:row.applicant_type;
        const id=isApplicant?row.posted_by:row.applicant_id;
        const key=`${type}:${id}`;
        if(seen.has(key) || !policy.canConnect(actor.type,type))continue;
        const other=await policy.account(db,type,id);
        if(!other)continue;
        seen.add(key);
        peers.push({type,id:other.id,name:other.name,label:`${other.name} (${type==='worker'?'Labor':type} — Project: ${row.title})`});
    }
    if(actor.type==='admin'){
        for(const type of ['worker','business','prime']){const [rows]=await db.execute(`SELECT id,${type==='worker'?'full_name':'company_name'} AS name FROM ${policy.tables[type]} WHERE ${type==='prime'?'active=1':"status='active'"} ORDER BY id LIMIT 100`);for(const row of rows)if(!seen.has(`${type}:${row.id}`))peers.push({type,id:row.id,name:row.name,label:`${row.name} (${type})`});}
    }
    // Support is available without an accepted business connection. Never send
    // a real member's message to the retired public demo administrator.
    const [admins]=await db.execute("SELECT id,name,email FROM admins WHERE LOWER(email)<>'demo-admin@evoconnect.io' ORDER BY (LOWER(email)=?) DESC,id",[(process.env.ADMIN_EMAIL || '').toLowerCase()]);
    if(actor.type==='admin'){
        for(const row of admins)if(Number(row.id)!==Number(actor.id))peers.push({type:'admin',id:row.id,name:row.name,label:`${row.name || 'EVOBRAND'} (Admin)`});
    }else if(admins.length){
        peers.unshift({type:'admin',id:admins[0].id,name:'EVOBRAND',label:'EVOBRAND — Platform Support'});
    }
    return peers;
}
module.exports={pair,relationship,projectRelationship,canCommunicate,notify,list,recipients};
