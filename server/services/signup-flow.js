'use strict';
// Carries a visitor from the listing they wanted, through signup or sign in,
// and back to that listing. Also counts each step of signup.
const analytics = require('./analytics');

const NEXT_TTL_MS = 60 * 60 * 1000;
const ROLES = ['labor', 'business', 'prime'];

// Only listing pages on this site are accepted, so a link cannot send a new
// member anywhere else.
function safeNext(value) {
    if (typeof value !== 'string' || value.length > 600) return null;
    return /^\/(?:opportunities(?:\/[\w.%-]+)?|jobs\/[\w.%-]+)(?:\?[^\s\\#]*)?$/.test(value) ? value : null;
}

function rememberNext(req, value = req.query.next) {
    const path = safeNext(value);
    if (path) req.session.next = { path, until: Date.now() + NEXT_TTL_MS };
}

function pendingNext(req) {
    const next = req.session?.next;
    return next && next.until > Date.now() ? safeNext(next.path) : null;
}

function takeNext(req) {
    const path = pendingNext(req);
    if (req.session?.next) delete req.session.next;
    return path;
}

// Shared page data for the three signup forms.
function formLocals(req) {
    return { wantsListing: Boolean(pendingNext(req)) };
}

function step(req, res, role, name) {
    if (req.user || !ROLES.includes(role)) return;
    analytics.recordSignupStep(req, res, role, name);
}

module.exports = { ROLES, safeNext, rememberNext, pendingNext, takeNext, formLocals, step };
