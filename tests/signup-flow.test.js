'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const { isBrowser, trafficSource } = require('../server/services/analytics');
const { safeNext, rememberNext, takeNext } = require('../server/services/signup-flow');
const views = path.join(__dirname, '..', 'views');

test('visitor counts ignore scripts and bots but keep real browsers', () => {
    for (const ua of ['', undefined, 'curl/8.0', 'python-requests/2.31', 'Go-http-client/1.1', 'axios/1.6',
        'Mozilla/5.0 (compatible; AhrefsBot/7.0)', 'facebookexternalhit/1.1']) assert.equal(isBrowser(ua), false, ua);
    for (const ua of ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 [FBAN/FBIOS;FBAV/480.0]']) assert.equal(isBrowser(ua), true, ua);
});

test('traffic source prefers the campaign tag, names known sites and never keeps a full address', () => {
    assert.equal(trafficSource({ utm_source: 'Facebook', utm_campaign: 'Dallas Signal' }, '', 'evogovcon.com'), 'facebook / dallas-signal');
    assert.equal(trafficSource({}, 'https://l.facebook.com/l.php?u=secret', 'evogovcon.com'), 'facebook');
    assert.equal(trafficSource({}, 'https://www.google.com/', 'evogovcon.com'), 'google');
    assert.equal(trafficSource({}, 'https://www.example.org/private/page?id=1', 'evogovcon.com'), 'example.org');
    assert.equal(trafficSource({}, 'https://evogovcon.com/faq', 'evogovcon.com'), null);
    assert.equal(trafficSource({ utm_source: ['a', 'b'] }, undefined, 'evogovcon.com'), null);
    assert.equal(trafficSource({ utm_source: '<script>' }, '', ''), 'script');
});

test('only listing pages on this site can be a return page, and each is used once', () => {
    for (const ok of ['/opportunities?board=contracts&view=sam-1', '/opportunities/sam-1', '/jobs/12']) assert.equal(safeNext(ok), ok);
    for (const bad of ['//evil.example', 'https://evil.example', '/\\evil.example', '/opportunities\\@evil', '/opportunities//evil', '/logout', '/admin/users',
        '/opportunities?x=1\r\nSet-Cookie:a=b', ['/opportunities'], null, '/opportunities?' + 'a'.repeat(700)]) assert.equal(safeNext(bad), null, String(bad));
    const req = { query: { next: '/opportunities/sam-1' }, session: {} };
    rememberNext(req);
    assert.equal(takeNext(req), '/opportunities/sam-1');
    assert.equal(takeNext(req), null);
    req.session.next = { path: '/opportunities/sam-1', until: Date.now() - 1 };
    assert.equal(takeNext(req), null);
});

test('signup forms ask only for the basics and start primes on the free plan', async () => {
    const fields = html => [...html.matchAll(/<(?:input|select)\b[^>]*\bname="([^"]+)"[^>]*\brequired/g)].map(m => m[1]).filter(n => n !== 'statement');
    const render = (role, data = {}) => ejs.renderFile(path.join(views, role, 'register.ejs'), { errors: [], values: {}, ...data });
    assert.deepEqual(fields(await render('labor')), ['full_name', 'email', 'password', 'trade_category']);
    assert.deepEqual(fields(await render('business')), ['company_name', 'contact_name', 'email', 'password']);
    const prime = await render('prime');
    assert.deepEqual(fields(prime), ['company_name', 'contact_name', 'email', 'password']);
    assert.match(prime, /name="tier" value="basic"/);
    assert.match(await render('prime', { values: { tier: 'pro' } }), /name="tier" value="pro"[\s\S]*\$49 a month/);
    assert.match(await render('business', { wantsListing: true }), /straight to the listing/);
});

test('every trade on the signup form maps to NAICS codes', () => {
    const route = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'labor.js'), 'utf8');
    const map = new Function('return {' + route.match(/const NAICS_MAP = \{([\s\S]*?)\n\};/)[1] + '}')();
    const form = fs.readFileSync(path.join(views, 'labor', 'register.ejs'), 'utf8');
    const trades = [...form.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]).filter(t => t !== 'other');
    assert.ok(trades.length > 20);
    for (const trade of trades) assert.ok(map[trade]?.length, trade);
});
