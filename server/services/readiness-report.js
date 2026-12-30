'use strict';
const { evaluateReadiness } = require('./business-readiness');
const { codes, memberCodes } = require('./naics-matching');
const { inState } = require('./work-location');
const { openSql } = require('./opportunity-lifecycle');

const scale = ['No evidence yet','In planning','Used once','Repeatable','Documented and tested'];
function criteria(worker) {
    const rows = worker ? [
        ['trade','Trade skills','List the tasks you can perform independently and the tools you use.'],
        ['experience','Work history','Write up two assignments with dates, responsibilities and outcomes.'],
        ['safety','Safety training','Check required safety training against a job description and record renewal dates.'],
        ['availability','Availability','Confirm shifts, travel limits and the earliest day you can start.'],
        ['equipment','Equipment','Identify which tools and protective equipment you supply and which the employer provides.'],
        ['references','References','Ask two supervisors for permission to share their contact information.']
    ] : [
        ['service','Service capability','Define one deliverable, its acceptance criteria and what falls outside the price.'],
        ['performance','Past performance','Prepare two case studies with scope, measurable results and references.'],
        ['capacity','Delivery capacity','Name a lead and backup and estimate the hours available in a typical week.'],
        ['finance','Financial capacity','Model payroll and material costs through the first payment date.'],
        ['contracts','Contract management','Assign an owner for reporting, changes, acceptance and invoicing.'],
        ['partners','Teaming','Confirm partner responsibilities, pricing and availability in writing.'],
        ['leadership','Leadership','Assign a decision maker and schedule a weekly review of potential bids.'],
        ['compliance','Risk and compliance','Check insurance, registration and certification requirements against one solicitation.']
    ];
    return rows.map(([key,label,action])=>({key,label,action}));
}

function parseAnswers(body, worker) {
    const answers = {};
    for (const {key} of criteria(worker)) {
        const value = body[key];
        if (value === '') continue;
        if (typeof value !== 'string' || !/^[0-4]$/.test(value)) return null;
        answers[key] = Number(value);
    }
    return answers;
}

function targets(rows, profile, states) {
    const buyers = new Map();
    for (const row of rows) {
        const name = row.posted_by_name?.trim();
        if (!name || (states.length && !states.some(st=>inState(row,st)))) continue;
        const code = codes(row.naics_codes).find(c=>profile.includes(c));
        if (!code) continue;
        const key = name.toLowerCase();
        if (!buyers.has(key)) buyers.set(key,{name,code,id:row.id,title:row.title,count:0});
        buyers.get(key).count++;
    }
    return [...buyers.values()].sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name)).slice(0,3);
}

function build(type,account,profile,document,tracks,answers,buyers) {
    const worker = type === 'worker';
    const business = type === 'business';
    const base = worker ? '/labor' : '/'+type;
    let pillars;
    if (business) {
        pillars = evaluateReadiness(account,document,tracks).pillars.map(p=>({
            ...p, actionHref:p.actionHref.startsWith('#') ? base+'/readiness'+p.actionHref : p.actionHref,
            summary:p.key === 'sam' ? (p.status==='ready' ? 'Registration and UEI reported. Confirm current status on SAM.gov.' : 'Review your registration and UEI on SAM.gov.') : p.summary
        }));
    } else {
        const checks = [
            ['Contact and location',account.phone && account.city && account.state,'Complete your contact and service location details.'],
            ['NAICS targeting',profile.length,'Select codes that describe the work you perform.'],
            worker ? ['Trade experience',account.experience_summary,'Describe a recent assignment and your responsibilities.']
                : ['Entity identifier',/^[a-z0-9]{12}$/i.test(account.sam_uei||''),'Check the UEI against your SAM.gov record.'],
            worker ? ['Trade selection',account.trade_category,'Choose your primary trade.']
                : ['Company contact',account.contact_name,'Identify the person who can answer buyer questions.'],
            [worker?'Résumé':'Capability statement',document || (worker && account.resume_path),'Upload a current PDF with relevant examples.',base+'/documents']
        ];
        pillars = checks.map(([title,done,action,href])=>({title,weight:20,earned:done?20:0,
            summary:done?'On file. Review for accuracy.':action,actionLabel:href?'Review documents':'Review profile',actionHref:href||base+'/profile/edit'}));
    }
    const score = pillars.reduce((n,p)=>n+p.earned,0);
    const gaps = pillars.filter(p=>p.earned<p.weight).sort((a,b)=>(b.weight-b.earned)-(a.weight-a.earned));
    const skills = criteria(worker).map(c=>({...c,value:answers[c.key]??null}));
    const rated = skills.filter(c=>c.value!==null);
    const weak = rated.filter(c=>c.value<3).sort((a,b)=>a.value-b.value);
    const complete = rated.length===skills.length;
    const stages = worker ? ['Build your profile','Gather references','Research employers','Prepare applications']
        : ['Build the foundation','Show how you deliver','Research buyers','Prepare a pursuit'];
    const stage = score<55 ? 0 : score<85 || !complete || weak.length ? 1 : buyers.length ? 3 : 2;
    const first = gaps.length ? (gaps[0].key==='compliance' ? 'Open the checklist and complete the next outstanding item for your target contract.' : gaps[0].summary) : weak[0]?.action || (!complete?'Finish rating your capabilities.':buyers.length?'Review the first matching notice and its requirements.':'Check your NAICS codes and coverage for relevant work.');
    const name = account.company_name || account.full_name || 'Member';
    const audience = buyers[0]?.name || (worker?'a local employer':'a prospective buyer');
    const plan = [
        ['Days 1–15','Close the first gap',first],
        ['Days 16–30','Collect evidence',weak.find(c=>c.action!==first)?.action || (worker?'Ask a supervisor to confirm your role on a recent job.':'Document a comparable project with an outcome the client can confirm.')],
        ['Days 31–60','Test the fit','Review requirements from '+audience+'. Compare location, deadlines and required qualifications with your evidence.'],
        ['Days 61–90','Make a decision',worker?'Tailor your résumé to one suitable opening and schedule a follow-up.':'Document a bid or no-bid decision. For a viable bid, assign a lead, budget and submission date.']
    ];
    return {name,worker,business,score,pillars,gaps,skills,scale,complete,weak,rated:rated.length,stage,stages,plan,first,buyers,profile,
        level:score>=85?'Final review':score>=55?'In progress':'Getting started',
        offer:worker?account.trade_category:account.service_description,
        date:new Date().toLocaleDateString('en-US',{dateStyle:'long',timeZone:'UTC'})};
}

async function load(db,user,account) {
    const {type,id} = user;
    const prime = type==='prime';
    const profile = prime ? codes(account.naics_codes) : await memberCodes(db,type,id);
    const [[saved]] = await db.execute('SELECT answers FROM readiness_assessments WHERE member_type=? AND member_id=?',[type,id]);
    const [[doc]] = await db.execute('SELECT id FROM capability_documents WHERE owner_type=? AND owner_id=?',[type,id]);
    const tracks = {federal:[],state:[],subcontractor:[]};
    if (type==='business') {
        const [progress] = await db.execute('SELECT track,item_key FROM checklist_progress WHERE user_type=? AND user_id=? AND completed=1',[type,id]);
        for(const row of progress) if(Object.hasOwn(tracks,row.track)) tracks[row.track].push(row.item_key);
    }
    const [[pref]] = prime ? [[]] : await db.execute('SELECT states FROM work_preferences WHERE member_type=? AND member_id=?',[type,id]);
    const states = (pref?.states||'').split(',').filter(Boolean);
    const [rows] = !profile.length ? [[]] : await db.execute(`SELECT id,title,posted_by_name,naics_codes,district,district_name
        FROM opportunities WHERE ${openSql} AND listing_type=?
        AND NOT (COALESCE(posted_by_type,'')=? AND COALESCE(posted_by,0)=?)
        ORDER BY posted_date DESC,id`,[type==='worker'?'job':'opportunity',type,id]);
    return build(type,account,profile,!!doc,tracks,JSON.parse(saved?.answers||'{}'),targets(rows,profile,states));
}
module.exports={load,build,targets,parseAnswers};
