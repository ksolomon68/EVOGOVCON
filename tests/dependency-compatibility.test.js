'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');

test('patched minimatch supports EJS build tooling and nodemon watch filters',()=>{
    const minimatch = require('minimatch');
    assert.equal(typeof minimatch.match, 'function');
    assert.ok(minimatch.match(['views/login.ejs'], 'views/*.ejs').includes('views/login.ejs'));
    const result=require('nodemon/lib/monitor/match')(['server/index.js','README.md'],['**/*.js'],'js');
    assert.equal(result.result[0].toLowerCase(), path.resolve('server/index.js').toLowerCase());
});

test('updated Nodemailer builds branded password-reset mail without network delivery',async()=>{
    const nodemailer=require('nodemailer');
    const createTransport=nodemailer.createTransport;
    const transport=createTransport({streamTransport:true,buffer:true,newline:'unix'});
    const saved={EMAIL_HOST:process.env.EMAIL_HOST,EMAIL_FROM:process.env.EMAIL_FROM};
    try{
        process.env.EMAIL_HOST='smtp.example.invalid';process.env.EMAIL_FROM='sender@example.invalid';
        nodemailer.createTransport=()=>transport;
        const result=await require('../server/config/email').sendPasswordReset({to:'recipient@example.invalid',resetUrl:'https://example.invalid/reset-password/test-token'});
        assert.deepEqual(result.envelope.to,['recipient@example.invalid']);
        const message=result.message.toString('utf8');
        assert.match(message,/Subject: Reset your EVOGOVCON password/);
        assert.match(message,/From: .*EVOGOVCON.*sender@example.invalid/);
        assert.match(message,/reset-password\/test-token/);
    }finally{
        nodemailer.createTransport=createTransport;
        for(const [key,value]of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;
        transport.close();
    }
});

test('Resend HTTPS delivery path is used when RESEND_API_KEY is set, without touching SMTP', async () => {
    const saved = { RESEND_API_KEY: process.env.RESEND_API_KEY, EMAIL_HOST: process.env.EMAIL_HOST, EMAIL_FROM: process.env.EMAIL_FROM };
    const originalFetch = global.fetch;
    let capturedRequest = null;
    try {
        process.env.RESEND_API_KEY = 're_test_key';
        process.env.EMAIL_FROM = 'noreply@evogovcon.com';
        delete process.env.EMAIL_HOST;
        global.fetch = async (url, options) => {
            capturedRequest = { url, options };
            return {
                ok: true,
                json: async () => ({ id: 'resend-test-id' }),
            };
        };
        delete require.cache[require.resolve('../server/config/email')];
        const result = await require('../server/config/email').sendPasswordReset({
            to: 'recipient@example.invalid',
            resetUrl: 'https://example.invalid/reset-password/test-token'
        });
        assert.equal(result.messageId, 'resend-test-id');
        assert.equal(capturedRequest.url, 'https://api.resend.com/emails');
        assert.equal(capturedRequest.options.headers['Authorization'], 'Bearer re_test_key');
        const body = JSON.parse(capturedRequest.options.body);
        assert.equal(body.to, 'recipient@example.invalid');
        assert.match(body.from, /noreply@evogovcon\.com/);
        assert.match(body.subject, /Reset your EVOGOVCON password/);
        assert.match(body.html, /reset-password\/test-token/);
    } finally {
        global.fetch = originalFetch;
        for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
        delete require.cache[require.resolve('../server/config/email')];
    }
});

test('express-rate-limit 8.7.5+ is immune to prototype pollution on Object.prototype.max', async () => {
    const rateLimit = require('express-rate-limit');
    try {
        Object.prototype.max = 1_000_000_000;
        const limiter = rateLimit({ windowMs: 60_000, validate: false });
        let allowed = 0;
        let blocked = 0;
        for (let i = 0; i < 7; i++) {
            const req = { ip: '127.0.0.1', method: 'GET', url: '/', headers: {}, app: { get: () => undefined } };
            const headers = {};
            await new Promise((resolve) => {
                let settled = false;
                const finish = (verdict) => {
                    if (settled) return;
                    settled = true;
                    if (verdict === 'allowed') allowed++;
                    else if (verdict === 'blocked') blocked++;
                    resolve();
                };
                const res = {
                    statusCode: 200,
                    setHeader(k, v) { headers[String(k).toLowerCase()] = String(v); },
                    getHeader(k) { return headers[String(k).toLowerCase()]; },
                    status(code) { this.statusCode = code; return this; },
                    send() { finish('blocked'); return this; },
                    end() { finish('blocked'); return this; }
                };
                limiter(req, res, () => finish('allowed'));
            });
        }
        assert.equal(allowed, 5, 'Clean default limit of 5 is enforced despite prototype pollution');
        assert.equal(blocked, 2, 'Requests beyond limit receive 429');
    } finally {
        delete Object.prototype.max;
    }
});
