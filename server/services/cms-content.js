'use strict';
const fs=require('fs/promises');
const path=require('path');
const {getDb}=require('../database');
const execute=(sql,args)=>getDb().execute(sql,args);
const root=path.join(require('./app-root'),'content');
function key(file){
    const relative=path.relative(root,file).split(path.sep).join('/');
    if(relative!=='global.json' && !/^pages\/[a-z0-9][a-z0-9-]{0,79}\.json$/.test(relative))throw new Error('Invalid content key.');
    return relative;
}
const CMS_CACHE_TTL_MS = 30 * 1000;
const cmsCache = new Map();

async function read(file){
    if(path.dirname(file)===path.join(root,'schemas'))return JSON.parse(await fs.readFile(file,'utf8'));
    const contentKey=key(file);
    const hit=cmsCache.get(contentKey);
    if(hit && hit.expiresAt>Date.now())return hit.value ? structuredClone(hit.value) : null;
    const [rows]=await execute('SELECT data,deleted FROM cms_content WHERE content_key=?',[contentKey]);
    if(rows.length){
        const val=rows[0].deleted?null:require('./branding').display(JSON.parse(rows[0].data));
        cmsCache.set(contentKey,{value:val,expiresAt:Date.now()+CMS_CACHE_TTL_MS});
        return val ? structuredClone(val) : null;
    }
    let data;
    try{data=JSON.parse(await fs.readFile(file,'utf8'));}catch(err){if(err.code==='ENOENT')return null;throw err;}
    await execute('INSERT IGNORE INTO cms_content (content_key,data) VALUES (?,?)',[contentKey,JSON.stringify(data)]);
    cmsCache.delete(contentKey);
    return read(file);
}
module.exports={read,
    invalidateCache(contentKey){if(contentKey)cmsCache.delete(contentKey);else cmsCache.clear();},
    async write(file,data){const k=key(file);await execute('INSERT INTO cms_content (content_key,data,deleted) VALUES (?,?,FALSE) ON DUPLICATE KEY UPDATE data=VALUES(data),deleted=FALSE',[k,JSON.stringify(data)]);cmsCache.delete(k);},
    async remove(file){const k=key(file);await execute('INSERT INTO cms_content (content_key,data,deleted) VALUES (?,NULL,TRUE) ON DUPLICATE KEY UPDATE data=NULL,deleted=TRUE',[k]);cmsCache.delete(k);},
    async pages(){
        const files=new Set((await fs.readdir(path.join(root,'pages'))).filter(f=>f.endsWith('.json')));
        const [rows]=await execute("SELECT content_key FROM cms_content WHERE content_key LIKE 'pages/%'");
        for(const row of rows)files.add(row.content_key.slice(6));
        const pages=await Promise.all([...files].map(async file=>({file,data:await read(path.join(root,'pages',file))})));
        return pages.filter(p=>p.data);
    }
};

const SLUG_ALIASES={home:'index',business:'for-small-businesses',prime:'for-prime-contractors'};
function resolveSlug(slug){const value=String(slug||'index').toLowerCase().trim();return SLUG_ALIASES[value]||value;}
async function getGlobal(){return await read(path.join(root,'global.json'))||{};}
async function getPage(slug){
    const resolved=resolveSlug(slug);
    if(!/^[a-z0-9][a-z0-9-]{0,79}$/.test(resolved))return null;
    return read(path.join(root,'pages',resolved+'.json'));
}
function getFieldValue(pageData, fieldPath) {
    if (!pageData || !fieldPath) return undefined;
    const parts = String(fieldPath).split('.');

    // Handle meta and header top-level namespaces
    if (parts[0] === 'meta' && pageData.meta) {
        let cur = pageData.meta;
        for (let i = 1; i < parts.length; i++) {
            if (cur == null) return undefined;
            cur = cur[parts[i]];
        }
        return cur;
    }
    if (parts[0] === 'header' && pageData.header) {
        let cur = pageData.header;
        for (let i = 1; i < parts.length; i++) {
            if (cur == null) return undefined;
            cur = cur[parts[i]];
        }
        return cur;
    }

    // Handle section fields: "sectionId.fieldKey"
    const sectionId = parts[0];
    const section = (pageData.sections || []).find(s => s.id === sectionId);
    if (!section || !section.fields) return undefined;

    let cur = section.fields;
    for (let i = 1; i < parts.length; i++) {
        if (cur == null) return undefined;
        cur = cur[parts[i]];
    }
    return cur;
}


async function cmsMiddleware(req,res,next){
    try {
        const paths={'/':'index','/labor':'labor','/business':'for-small-businesses','/prime':'for-prime-contractors','/contact':'contact','/resources':'resources'};
        const slug=paths[req.path]||'';
        const skip=/^\/(?:api|css|js|images|assets|uploads)\//.test(req.path);
        const [globalData,pageData]=skip?[{},null]:await Promise.all([getGlobal(),slug?getPage(slug):null]);
        res.locals.cmsGlobal=globalData;res.locals.cmsPageSlug=slug;res.locals.cmsPageData=pageData;
        res.locals.cmsVal=(fieldPath,fallback)=>{const value=getFieldValue(pageData,fieldPath);return value!==undefined && value!==null && value!==''?value:fallback;};
        next();
    }catch(err){next(err);}
}
Object.assign(module.exports,{getGlobal,getPage,getFieldValue,resolveSlug,cmsMiddleware});
