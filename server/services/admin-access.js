'use strict';
// Demo previews are retired: reject the historical demo administrator and any
// previously issued demo session token, whatever its role.
const isRetiredDemoEmail=email=>typeof email==='string' && email.trim().toLowerCase()==='demo-admin@evoconnect.io';
const isDemoSession=user=>!!user && (isRetiredDemoEmail(user.email) || user.demo===true);
const displayName=user=>user && ['admin','admins','wfc_admin'].includes(user.type) && /^\s*demo\s+admin\s*$/i.test(user.name || '') ? 'EVOBRAND' : user?.name;
module.exports={isRetiredDemoEmail,isDemoSession,displayName};
