'use strict';
// Enterprise team seats. A teammate signs in with their own email and
// password; their session acts for the prime company (type 'prime', id =
// company id) and carries `seat` so owner-only actions can be refused and
// actions can be attributed.
const crypto = require('crypto');
const plans = require('./plans');

const SEAT_LIMIT = 4; // teammates in addition to the owner
const INVITE_DAYS = 7;
const hashToken = token => crypto.createHash('sha256').update(String(token)).digest('hex');
const normalizeEmail = value => String(value || '').trim().toLowerCase();
const validEmail = email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 255;

async function list(db, primeId) {
    const [rows] = await db.execute("SELECT id, email, name, status, invited_at, joined_at, invite_expires_at FROM prime_seats WHERE prime_id = ? AND status <> 'removed' ORDER BY status = 'active' DESC, invited_at", [primeId]);
    return rows;
}
// Is this email used by any account on the site (other than a removed seat)?
async function emailInUse(db, email) {
    for (const table of ['admins', 'workers', 'businesses', 'primes']) {
        const [rows] = await db.execute(`SELECT 1 FROM ${table} WHERE LOWER(email) = ? LIMIT 1`, [email]);
        if (rows.length) return true;
    }
    const [seats] = await db.execute("SELECT 1 FROM prime_seats WHERE email = ? AND status <> 'removed' LIMIT 1", [email]);
    return seats.length > 0;
}
// Creates (or re-sends) an invitation. Returns { token, seat } or { error }.
async function invite(db, prime, rawEmail) {
    const email = normalizeEmail(rawEmail);
    if (!validEmail(email)) return { error: 'Enter a valid email address.' };
    const [[existing]] = await db.execute('SELECT * FROM prime_seats WHERE email = ?', [email]);
    const resend = existing && existing.status === 'invited' && Number(existing.prime_id) === Number(prime.id);
    if (!resend) {
        if (await emailInUse(db, email)) return { error: 'That email already belongs to an EVOGOVCON account. Each teammate needs an email that is not registered yet.' };
        const [[count]] = await db.execute("SELECT COUNT(*) AS n FROM prime_seats WHERE prime_id = ? AND status <> 'removed'", [prime.id]);
        if (count.n >= SEAT_LIMIT) return { error: `Enterprise includes ${SEAT_LIMIT} teammates. Remove one to invite someone else.` };
    }
    const token = crypto.randomBytes(32).toString('hex');
    const params = [hashToken(token), INVITE_DAYS];
    if (existing) {
        await db.execute(`UPDATE prime_seats SET prime_id = ?, status = 'invited', name = NULL, password_hash = NULL, invite_token_hash = ?,
            invite_expires_at = NOW() + INTERVAL ? DAY, invited_at = NOW(), joined_at = NULL, removed_at = NULL WHERE id = ?`, [prime.id, ...params, existing.id]);
        return { token, seat: { id: existing.id, email }, resent: resend };
    }
    const [result] = await db.execute('INSERT INTO prime_seats (prime_id, email, invite_token_hash, invite_expires_at) VALUES (?, ?, ?, NOW() + INTERVAL ? DAY)', [prime.id, email, ...params]);
    return { token, seat: { id: result.insertId, email } };
}
async function findInvite(db, token) {
    if (!/^[a-f0-9]{64}$/.test(String(token))) return null;
    const [rows] = await db.execute(`SELECT s.*, p.company_name, p.active, p.subscription_tier, p.subscription_status
        FROM prime_seats s JOIN primes p ON p.id = s.prime_id
        WHERE s.invite_token_hash = ? AND s.status = 'invited' AND s.invite_expires_at > NOW()`, [hashToken(token)]);
    return rows[0] || null;
}
async function accept(db, seat, name, passwordHash) {
    const [result] = await db.execute(`UPDATE prime_seats SET status = 'active', name = ?, password_hash = ?, invite_token_hash = NULL,
        invite_expires_at = NULL, joined_at = NOW() WHERE id = ? AND status = 'invited'`, [name, passwordHash, seat.id]);
    return result.affectedRows === 1;
}
async function remove(db, primeId, seatId) {
    const [result] = await db.execute(`UPDATE prime_seats SET status = 'removed', removed_at = NOW(), password_hash = NULL,
        invite_token_hash = NULL WHERE id = ? AND prime_id = ? AND status <> 'removed'`, [seatId, primeId]);
    return result.affectedRows === 1;
}
// Active seat, for sign-in and for every authenticated request.
async function activeSeat(db, seatId, primeId) {
    const [rows] = await db.execute("SELECT * FROM prime_seats WHERE id = ? AND prime_id = ? AND status = 'active'", [seatId, primeId]);
    return rows[0] || null;
}
// Seats work only while the company is approved and on an active Enterprise plan.
const companyAllowsSeats = prime => !!prime && prime.active === 1 && plans.effectiveTier(prime) === 'enterprise';

module.exports = { SEAT_LIMIT, INVITE_DAYS, hashToken, normalizeEmail, list, invite, findInvite, accept, remove, activeSeat, companyAllowsSeats, emailInUse };
