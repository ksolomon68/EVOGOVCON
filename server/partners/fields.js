const application={name:'Organization name',type:'Organization type',website:'Website',contact:'Primary contact',title:'Contact title',email:'Email address',phone:'Phone number',area:'Geographic service area',industry:'Industry focus',audience:'Target audience',size:'Estimated community size',category:'Partnership category',collaboration:'Proposed collaboration',objectives:'Partnership objectives',social:'Social media profiles',extra:'Additional information'};
const page={slug:'Page slug',headline:'Hero headline',intro:'Partner introduction',copy:'Supporting copy',logo:'Partner logo URL (authorized only)',brand:'EVOGOVCON logo URL',accent:'Accent color (#003258)',video:'Welcome video URL',benefits:'Benefits',features:'Platform features',cta:'Registration button label',events:'Upcoming events',resources:'Resources',faq:'Frequently asked questions',contact:'Public contact',campaign:'Campaign code',offers:'Promotional offers',pilot:'Pilot enrollment URL',state:'Page visibility'};
const types={website:'url',email:'email',phone:'tel',size:'number',logo:'url',brand:'url',video:'url',pilot:'url',date:'date',days:'number',password:'password',state:['Draft','Private Preview','Published','Archived'],policy:['First','Last'],kind:['Note','Contact','Communication','Meeting','Follow-up','Document','Agreement','Announcement','Support','Pilot','Performance'],visibility:['Internal','Partner']};
const long=['intro','copy','benefits','features','events','resources','faq','offers','collaboration','objectives','extra','notes'];
function read(body,fields,required=[]){
 const out={};
 for(const k of Object.keys(fields)){
 const v=typeof body[k]==='string'?body[k].trim():'';
 const t=types[k];
 if((required.includes(k)&&!v)||v.length>(long.includes(k)?4000:180)||v&&(
 Array.isArray(t)&&!t.includes(v)||t==='url'&&!/^https:\/\/[^\s]+$/i.test(v)||t==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)||t==='number'&&!/^\d{1,9}$/.test(v)||t==='date'&&!/^\d{4}-\d\d-\d\d$/.test(v)||k==='accent'&&!/^#[a-f\d]{6}$/i.test(v)))throw Object.assign(Error('Check '+fields[k]),{status:400});
 out[k]=v;
 }
 return out;
}
module.exports={application,page,types,long,read};
