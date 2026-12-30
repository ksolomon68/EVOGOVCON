'use strict';

const VISIT_COOKIE = 'evo_vid';
const VISIT_WINDOW_MS = 30 * 60 * 1000; // a new "visit" after 30 min of inactivity

// Common crawler/bot substrings worth excluding from public traffic counts.
const BOT_UA_PATTERN = /bot|crawler|spider|crawl|slurp|facebookexternalhit|preview|monitor|pingdom|uptime|headlesschrome/i;

// Every real browser identifies itself this way. Scripts, scanners and link
// checkers (curl, python-requests, Go, axios, no user agent at all) do not.
const BROWSER_UA_PATTERN = /^(?:mozilla|opera)\//i;

function isBrowser(userAgent) {
    const ua = userAgent || '';
    return BROWSER_UA_PATTERN.test(ua) && !BOT_UA_PATTERN.test(ua);
}

const SOURCE_COOKIE = 'evo_src';
const SOURCE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STEP_COOKIE = 'evo_steps';
const SIGNUP_STEPS = ['view', 'start', 'error', 'complete'];
const SOURCE_SITES = [
    [/(^|\.)(facebook\.com|fb\.com|fb\.me)$/, 'facebook'], [/(^|\.)instagram\.com$/, 'instagram'],
    [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'linkedin'], [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'],
    [/(^|\.)(t\.co|twitter\.com|x\.com)$/, 'x'], [/(^|\.)tiktok\.com$/, 'tiktok'],
    [/(^|\.)google\.[a-z.]+$/, 'google'], [/(^|\.)bing\.com$/, 'bing']
];

const cleanLabel = value => (typeof value === 'string' ? value : '').toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

// Where a visitor came from: a campaign link's utm_source and utm_campaign, or
// the name of the site that linked here. Full referring addresses are not kept.
function trafficSource(query = {}, referrer, ownHost) {
    const source = cleanLabel(query.utm_source);
    if (source) {
        const campaign = cleanLabel(query.utm_campaign);
        return campaign ? `${source} / ${campaign}` : source;
    }
    let host;
    try { host = new URL(referrer).hostname.toLowerCase(); } catch { return null; }
    if (!host || host === String(ownHost || '').split(':')[0].toLowerCase()) return null;
    const known = SOURCE_SITES.find(([pattern]) => pattern.test(host));
    return known ? known[1] : cleanLabel(host.replace(/^www\./, '')) || null;
}

function readCookie(req, name) {
    if (req.cookies) return req.cookies[name] || '';
    const match = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(req.headers.cookie || '');
    try { return match ? decodeURIComponent(match[1]) : ''; } catch { return ''; }
}

// The cookie is visitor-supplied, so it is checked again before it is stored.
function savedSource(req) {
    const value = readCookie(req, SOURCE_COOKIE);
    return /^[a-z0-9._-]{1,40}(?: \/ [a-z0-9._-]{1,40})?$/.test(value) ? value : 'direct';
}

// Keep query strings, reset tokens, private routes, and asset requests out of
// public analytics. Detail pages share a route label rather than storing IDs.
function publicPagePath(path) {
    const page = path.replace(/\.html$/i, '').replace(/\/+$/, '') || '/';
    if (page.length > 255) return null;
    if (/^\/(?:admin|admin-cms|cms-tutorial|admin-tutorial|api|auth|uploads|images|assets|css|js|login|logout|forgot-password|reset-password|team)(?:\/|$)/i.test(page)) return null;
    if (/^\/(?:labor|business|prime)\//.test(page) && !/^\/(?:labor|business|prime)\/register$/.test(page)) return null;
    if (/^\/(?:opportunities|jobs)\/[^/]+$/.test(page)) return page.replace(/\/[^/]+$/, '/:id');
    if (/^\/directory\/(?:worker|business|prime)\/[^/]+$/.test(page)) return page.replace(/\/[^/]+$/, '/:id');
    if (/\.[a-z0-9]+$/i.test(page)) return null;
    return page === '/index' ? '/' : page;
}

// Express middleware: counts a page view (and, once per rolling session, a
// visit) for successful public HTML pages, including signed-in visitors on
// the public site. Never throws
// or blocks the response — tracking failures are swallowed.
function trackRequest(req, res, next) {
    // Capture before mounted routers temporarily change req.path.
    const pagePath = publicPagePath(req.path);
    const eligible =
        req.method === 'GET' &&
        pagePath !== null &&
        isBrowser(req.headers['user-agent']);

    // Runs ahead of cookie-parser (so static .html pages are counted too), so
    // fall back to the raw Cookie header.
    const hasVisitCookie = req.cookies ? Boolean(req.cookies[VISIT_COOKIE])
        : new RegExp(`(?:^|;\\s*)${VISIT_COOKIE}=`).test(req.headers.cookie || '');
    const isNewSession = !hasVisitCookie;
    const isPublicHtml = statusCode => statusCode >= 200 && statusCode < 300 &&
        res.locals.layout !== 'layouts/dashboard' && (res.get('Content-Type') || '').includes('text/html');
    const newSource = eligible ? trafficSource(req.query, req.get('referer'), req.get('host')) : null;
    const source = newSource || savedSource(req);
    if (eligible) {
        // Refresh the visit window only when sending a successful HTML page;
        // assets, failed requests, and redirects must not consume a new visit.
        const writeHead = res.writeHead;
        res.writeHead = function (statusCode, ...args) {
            res.writeHead = writeHead;
            if (isPublicHtml(statusCode)) {
                res.cookie(VISIT_COOKIE, '1', { maxAge: VISIT_WINDOW_MS, httpOnly: true, sameSite: 'lax' });
                if (newSource) res.cookie(SOURCE_COOKIE, newSource, { maxAge: SOURCE_TTL_MS, httpOnly: true, sameSite: 'lax' });
            }
            return writeHead.call(this, statusCode, ...args);
        };
    }

    res.on('finish', () => {
        if (!eligible) return;
        if (!isPublicHtml(res.statusCode)) return;
        recordPageView(isNewSession, pagePath).catch(err => console.error('EVOGOVCON [analytics] track error:', err.message));
        if (isNewSession) countSignupStep('site', 'visit', source);
    });

    next();
}

function countSignupStep(role, step, source) {
    require('../database').getDb().execute(
        `INSERT INTO signup_funnel_daily (date, role, step, source, people) VALUES (CURDATE(), ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE people = people + 1`, [role, step, source]
    ).catch(err => console.error('EVOGOVCON [analytics] signup step error:', err.message));
}

// Counts each signup step once per browser per day, so a refresh or a second
// failed try does not look like another person. A finished signup always counts.
function recordSignupStep(req, res, role, step) {
    if (!SIGNUP_STEPS.includes(step) || !isBrowser(req.headers['user-agent'])) return;
    const key = `${role[0]}.${step}`;
    const seen = readCookie(req, STEP_COOKIE).split('_').filter(k => /^[lbp]\.[a-z]+$/.test(k)).slice(0, 12);
    if (step !== 'complete') {
        if (seen.includes(key)) return;
        res.cookie(STEP_COOKIE, [...seen, key].join('_'), { maxAge: 24 * 60 * 60 * 1000, httpOnly: true, sameSite: 'lax' });
    }
    countSignupStep(role, step, savedSource(req));
}

// Last 30 days of signup steps, by account type and by traffic source.
async function getSignupFunnel(db) {
    const [rows] = await db.execute(`SELECT role, step, source, SUM(people) AS people FROM signup_funnel_daily
        WHERE date >= DATE_SUB(CURDATE(), INTERVAL 29 DAY) GROUP BY role, step, source`);
    const blank = () => ({ visit: 0, view: 0, start: 0, error: 0, complete: 0 });
    const roles = { labor: blank(), business: blank(), prime: blank() };
    const sources = {};
    for (const row of rows) {
        const people = Number(row.people);
        if (roles[row.role]) roles[row.role][row.step] += people;
        (sources[row.source] ||= blank())[row.step] += people;
    }
    return {
        roles,
        sources: Object.entries(sources).map(([source, counts]) => ({ source, ...counts }))
            .sort((a, b) => b.complete - a.complete || b.visit - a.visit).slice(0, 25)
    };
}

async function recordPageView(isNewSession, pagePath) {
    const db = require('../database').getDb();
    // Use MySQL's own CURDATE() rather than computing "today" in Node, so
    // writes always agree with the CURDATE()-based reads in getTotals()
    // regardless of the app server's timezone.
    await db.execute(
        `INSERT INTO site_analytics_daily (date, page_views, visits) VALUES (CURDATE(), 1, ?)
         ON DUPLICATE KEY UPDATE page_views = page_views + 1, visits = visits + VALUES(visits)`,
        [isNewSession ? 1 : 0]
    );
    await db.execute(
        `INSERT INTO site_page_analytics_daily (date, page_path, page_views) VALUES (CURDATE(), ?, 1)
         ON DUPLICATE KEY UPDATE page_views = page_views + 1`,
        [pagePath]
    );
}

async function getPageViews(db) {
    const [rows] = await db.execute(`
        SELECT page_path AS path,
            COALESCE(SUM(CASE WHEN date = CURDATE() THEN page_views END), 0) AS today,
            COALESCE(SUM(CASE WHEN date >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) THEN page_views END), 0) AS days7,
            COALESCE(SUM(CASE WHEN date >= DATE_SUB(CURDATE(), INTERVAL 29 DAY) THEN page_views END), 0) AS days30,
            SUM(page_views) AS allTime
        FROM site_page_analytics_daily GROUP BY page_path
        ORDER BY days30 DESC, allTime DESC, page_path ASC
    `);
    return rows.map(row => ({ path: row.path, today: Number(row.today), days7: Number(row.days7), days30: Number(row.days30), allTime: Number(row.allTime) }));
}

// Daily rows for the last `days` days (including days with no traffic),
// merging visits/page views with new signups across all three roles.
async function getDailySeries(db, days) {
    const since = new Date();
    since.setDate(since.getDate() - (days - 1));
    const sinceStr = since.toISOString().slice(0, 10);

    const [trafficRows] = await db.execute(
        `SELECT date, page_views, visits FROM site_analytics_daily WHERE date >= ? ORDER BY date`,
        [sinceStr]
    );
    const [signupRows] = await db.execute(`
        SELECT date, SUM(cnt) AS signups FROM (
            SELECT DATE(created_at) AS date, COUNT(*) AS cnt FROM workers WHERE created_at >= ? GROUP BY DATE(created_at)
            UNION ALL
            SELECT DATE(created_at) AS date, COUNT(*) AS cnt FROM businesses WHERE created_at >= ? GROUP BY DATE(created_at)
            UNION ALL
            SELECT DATE(created_at) AS date, COUNT(*) AS cnt FROM primes WHERE created_at >= ? GROUP BY DATE(created_at)
        ) t GROUP BY date
    `, [sinceStr, sinceStr, sinceStr]);

    const trafficMap = {};
    for (const r of trafficRows) trafficMap[toDateStr(r.date)] = { page_views: r.page_views, visits: r.visits };
    const signupMap = {};
    for (const r of signupRows) signupMap[toDateStr(r.date)] = Number(r.signups);

    const series = [];
    const cursor = new Date(since);
    const today = new Date();
    while (cursor <= today) {
        const key = cursor.toISOString().slice(0, 10);
        series.push({
            date: key,
            pageViews: trafficMap[key]?.page_views || 0,
            visits: trafficMap[key]?.visits || 0,
            signups: signupMap[key] || 0
        });
        cursor.setDate(cursor.getDate() + 1);
    }
    return series.reverse(); // most recent first
}

function toDateStr(d) {
    // mysql2 returns DATE columns as a JS Date built from local-time
    // components, so reading it back with local getters (not
    // toISOString, which converts through UTC) avoids an off-by-one-day
    // shift when the server's timezone isn't UTC.
    if (d instanceof Date) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }
    return String(d).slice(0, 10);
}

// Today / 7-day / 30-day / all-time totals for visits, page views, signups.
async function getTotals(db) {
    const [[traffic]] = await db.execute(`
        SELECT
            COALESCE(SUM(CASE WHEN date = CURDATE() THEN page_views END), 0) AS pv_today,
            COALESCE(SUM(CASE WHEN date = CURDATE() THEN visits END), 0) AS v_today,
            COALESCE(SUM(CASE WHEN date >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) THEN page_views END), 0) AS pv_7d,
            COALESCE(SUM(CASE WHEN date >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) THEN visits END), 0) AS v_7d,
            COALESCE(SUM(CASE WHEN date >= DATE_SUB(CURDATE(), INTERVAL 29 DAY) THEN page_views END), 0) AS pv_30d,
            COALESCE(SUM(CASE WHEN date >= DATE_SUB(CURDATE(), INTERVAL 29 DAY) THEN visits END), 0) AS v_30d,
            COALESCE(SUM(page_views), 0) AS pv_all,
            COALESCE(SUM(visits), 0) AS v_all
        FROM site_analytics_daily
    `);

    const signupTotal = async (interval) => {
        const where = interval ? `WHERE created_at >= DATE_SUB(NOW(), INTERVAL ${interval})` : '';
        const [[{ cnt }]] = await db.execute(`
            SELECT
                (SELECT COUNT(*) FROM workers ${where}) +
                (SELECT COUNT(*) FROM businesses ${where}) +
                (SELECT COUNT(*) FROM primes ${where}) AS cnt
        `);
        return Number(cnt);
    };

    const [signupsToday, signups7d, signups30d, signupsAll] = await Promise.all([
        signupTotal('1 DAY'),
        signupTotal('7 DAY'),
        signupTotal('30 DAY'),
        signupTotal(null)
    ]);

    return {
        pageViews: { today: Number(traffic.pv_today), days7: Number(traffic.pv_7d), days30: Number(traffic.pv_30d), allTime: Number(traffic.pv_all) },
        visits:    { today: Number(traffic.v_today),  days7: Number(traffic.v_7d),  days30: Number(traffic.v_30d),  allTime: Number(traffic.v_all) },
        signups:   { today: signupsToday, days7: signups7d, days30: signups30d, allTime: signupsAll }
    };
}

module.exports = { trackRequest, getDailySeries, getTotals, getPageViews, publicPagePath, isBrowser, trafficSource, recordSignupStep, getSignupFunnel };
