'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { getDb } = require('../database');
const { signToken, setAuthCookie, clearAuthCookie } = require('../middleware/auth');
const { sendEmail, esc } = require('../config/email');
const { authLimiter } = require('../middleware/rateLimit');
const signup = require('../services/signup-flow');
const router = express.Router();

// ── Helpers ───────────────────────────────────────────────────────────────────

function flash(req, type, message) {
    req.session.flash = { type, message };
}

// A redirect can be followed before the MySQL session write finishes.
function redirectAfterFlash(req, res, next, path) {
    req.session.save(error => error ? next(error) : res.redirect(path));
}

const APP_URL = require('../agency.config').baseUrl;

const TYPE_BY_TABLE = {
    workers:    'worker',
    businesses: 'business',
    primes:     'prime',
    admins:     'admin'
};

// Normalize the singular type label back to a table name
function tableFor(type) {
    const map = { worker: 'workers', business: 'businesses', businesse: 'businesses', prime: 'primes', admin: 'admins', prime_seat: 'prime_seats' };
    return map[type] || 'workers';
}

// Look up a user by email across all tables. Returns { row, userType } or null.
async function findUserByEmail(db, email, userType, password) {
    const tables = userType
        ? [tableFor(userType)]
        : ['admins', 'workers', 'businesses', 'primes'];

    for (const table of tables) {
        const [rows] = await db.execute(`SELECT * FROM ${table} WHERE email = ?`, [email]);
        if (rows.length) {
            if(password !== undefined) {
                const valid=table==='admins' ? await require('../services/admin-authentication').matches(rows[0],password) : await bcrypt.compare(password,rows[0].password_hash);
                if(!valid)continue;
            }
            return { row: rows[0], userType: TYPE_BY_TABLE[table] || 'worker' };
        }
    }
    // Enterprise teammates (active seats only) sign in on the same form.
    if (!userType || userType === 'prime') {
        const [seats] = await db.execute("SELECT * FROM prime_seats WHERE email = ? AND status = 'active' AND password_hash IS NOT NULL", [email]);
        if (seats.length && (password === undefined || await bcrypt.compare(password, seats[0].password_hash))) return { row: seats[0], userType: 'prime_seat' };
    }
    return null;
}

// Real administrator sign-in shares the same account password and CMS session.
router.get(['/login','/admin/login'], (req,res)=>{
    const adminOnly=req.path==='/admin/login';
    const message=res.locals.flash || req.session.flash || null;
    delete req.session.flash;
    if(!adminOnly)signup.rememberNext(req);
    res.render('login',{
        title:adminOnly?'Administrator Sign In | EVOGOVCON':'Log In | EVOGOVCON',
        layout:'layouts/default',adminOnly,flash:message,redirect:req.query.redirect || ''
    });
});

// ── POST /login ────────────────────────────────────────────────────────────────
router.post(['/login','/admin/login'], authLimiter, async (req, res, next) => {
    const adminOnly=req.path==='/admin/login';
    const loginPath=adminOnly?'/admin/login':'/login';
    const email = (req.body.email || '').trim().toLowerCase();
    const password = req.body.password || '';
    const userType = adminOnly ? 'admin' : req.body.userType || null;

    try {
        const db = getDb();

        const found = await findUserByEmail(db, email, userType, password);

        if (!found || !found.row) {
            flash(req, 'error', 'Invalid email or password.');
            return redirectAfterFlash(req, res, next, loginPath);
        }

        const { row, userType: foundType } = found;
        const match = foundType==='admin' ? await require('../services/admin-authentication').matches(row,password) : await bcrypt.compare(password, row.password_hash);

        if (!match) {
            flash(req, 'error', 'Invalid email or password.');
            return redirectAfterFlash(req, res, next, loginPath);
        }

        if (foundType === 'prime_seat') {
            const seats = require('../services/seats');
            const [[company]] = await db.execute('SELECT * FROM primes WHERE id = ?', [row.prime_id]);
            if (!seats.companyAllowsSeats(company)) {
                flash(req, 'error', 'Team access for this company is paused. Ask the account owner to check their Enterprise plan.');
                return redirectAfterFlash(req, res, next, loginPath);
            }
            setAuthCookie(res, signToken({ id: company.id, type: 'prime', seat: row.id, email: row.email, name: row.name || row.email, company: company.company_name }));
            return res.redirect('/prime/dashboard');
        }

        const name = row.company_name || row.full_name || row.contact_name || row.name || row.email;
        const token = signToken({ id: row.id, email: row.email, type: foundType, name });
        setAuthCookie(res, token);

        const redirectMap = {
            worker:   '/labor/dashboard',
            business: '/business/dashboard',
            prime:    '/prime/dashboard',
            admin:    '/admin/dashboard'
        };
        const listing = foundType === 'admin' ? null : signup.takeNext(req);
        res.redirect(listing || redirectMap[foundType] || '/labor/dashboard');

    } catch (err) {
        console.error('EVOGOVCON [auth/login]:', err);
        flash(req, 'error', 'A server error occurred. Please try again.');
        redirectAfterFlash(req, res, next, loginPath);
    }
});

// ── GET & POST /logout + /auth/logout ──────────────────────────────────────────
router.get('/logout', (req, res) => {
    clearAuthCookie(res);
    if (req.session) req.session.destroy(() => {});
    res.redirect(req.query.redirect === 'home' ? '/?public=1' : '/login');
});

router.post('/logout', (req, res) => {
    clearAuthCookie(res);
    if (req.session) req.session.destroy(() => {});
    res.redirect('/login');
});

router.get('/auth/logout', (req, res) => {
    clearAuthCookie(res);
    if (req.session) req.session.destroy(() => {});
    res.redirect('/login');
});

router.post('/auth/logout', (req, res) => {
    clearAuthCookie(res);
    if (req.session) req.session.destroy(() => {});
    res.redirect('/login');
});

// ── GET /forgot-password ───────────────────────────────────────────────────────
router.get('/forgot-password', (req, res) => {
    const flash = res.locals.flash || req.session.flash || null;
    delete req.session.flash;
    res.render('forgot-password', {
        title: 'Forgot Password | EVOGOVCON',
        flash
    });
});

// ── POST /forgot-password ──────────────────────────────────────────────────────
router.post('/forgot-password', authLimiter, async (req, res) => {
    const email = (req.body.email || '').trim().toLowerCase();
    const userType = req.body.userType || null;
    const successMsg = "If that email is registered, you'll receive a reset link shortly.";

    try {
        const db = getDb();
        const found = await findUserByEmail(db, email, userType);

        if (found) {
            const { row, userType: foundType } = found;
            const resetToken = crypto.randomBytes(32).toString('hex');
            const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

            await db.execute(
                `INSERT INTO password_reset_tokens (user_type, user_id, token, expires_at)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE token = VALUES(token), expires_at = VALUES(expires_at), used = 0`,
                [foundType, row.id, resetToken, expiresAt]
            );

            const resetLink = `${APP_URL}/reset-password/${resetToken}`;
            const name = row.full_name || row.contact_name || row.name || 'there';

            const html = `
                <h2 style="color:#003D5B;">Reset Your Password</h2>
                <p>Hi ${esc(name)},</p>
                <p>We received a request to reset your EVOGOVCON password. Click the button below to choose a new password. This link expires in <strong>1 hour</strong>.</p>
                <p><a href="${resetLink}" style="display:inline-block;background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:700;">Reset My Password</a></p>
                <p style="font-size:12px;color:#888;">If you did not request a password reset, you can safely ignore this email.</p>
                <p style="font-size:12px;color:#888;">Or copy this link: ${resetLink}</p>
            `;

            sendEmail({
                to: email,
                subject: 'Reset Your EVOGOVCON Password',
                html,
                text: `Reset your EVOGOVCON password: ${resetLink}\n\nThis link expires in 1 hour. If you did not request this, ignore this email.`
            }).catch(e => console.error('EVOGOVCON [auth/forgot-password] email error:', e));
        }

    } catch (err) {
        console.error('EVOGOVCON [auth/forgot-password]:', err);
    }

    res.render('forgot-password', {
        title: 'Forgot Password | EVOGOVCON',
        flash: { type: 'success', message: successMsg }
    });
});

// ── GET /reset-password/:token ─────────────────────────────────────────────────
router.get('/reset-password/:token', async (req, res) => {
    const { token } = req.params;

    try {
        const db = getDb();
        const [rows] = await db.execute(
            `SELECT * FROM password_reset_tokens WHERE token = ? AND used = 0 AND expires_at > NOW()`,
            [token]
        );

        if (!rows.length) {
            flash(req, 'error', 'This reset link is invalid or has expired. Please request a new one.');
            return res.redirect('/forgot-password');
        }

        res.render('reset-password', {
            title: 'Reset Password | EVOGOVCON',
            token,
            flash: null
        });

    } catch (err) {
        console.error('EVOGOVCON [auth/reset-password GET]:', err);
        flash(req, 'error', 'A server error occurred. Please try again.');
        res.redirect('/forgot-password');
    }
});

// ── POST /reset-password/:token ────────────────────────────────────────────────
router.post('/reset-password/:token', authLimiter, async (req, res) => {
    const { token } = req.params;
    const { password, confirm_password } = req.body;

    if (!password || password.length < 8) {
        return res.render('reset-password', {
            title: 'Reset Password | EVOGOVCON',
            token,
            flash: { type: 'error', message: 'Password must be at least 8 characters.' }
        });
    }

    if (password !== confirm_password) {
        return res.render('reset-password', {
            title: 'Reset Password | EVOGOVCON',
            token,
            flash: { type: 'error', message: 'Passwords do not match.' }
        });
    }

    try {
        const db = getDb();
        const [rows] = await db.execute(
            `SELECT * FROM password_reset_tokens WHERE token = ? AND used = 0 AND expires_at > NOW()`,
            [token]
        );

        if (!rows.length) {
            flash(req, 'error', 'This reset link is invalid or has expired.');
            return res.redirect('/forgot-password');
        }

        const { user_type, user_id } = rows[0];
        const table = tableFor(user_type);
        const hash = await bcrypt.hash(password, 12);

        await db.execute(`UPDATE ${table} SET password_hash = ? WHERE id = ?`, [hash, user_id]);
        await db.execute(`UPDATE password_reset_tokens SET used = 1 WHERE token = ?`, [token]);

        flash(req, 'success', 'Your password has been reset. Please log in with your new password.');
        res.redirect('/login');

    } catch (err) {
        console.error('EVOGOVCON [auth/reset-password POST]:', err);
        res.render('reset-password', {
            title: 'Reset Password | EVOGOVCON',
            token,
            flash: { type: 'error', message: 'A server error occurred. Please try again.' }
        });
    }
});

// The signup forms report the first time someone types in one of them.
router.post('/register/started', (req, res) => {
    signup.step(req, res, req.body?.role, 'start');
    res.sendStatus(204);
});

// ── GET /register ──────────────────────────────────────────────────────────────
router.get('/register', (req, res) => {
    signup.rememberNext(req);
    res.render('register', {
        title: 'Choose Your Account Type | EVOGOVCON'
    });
});

module.exports = router;
