'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { getDb } = require('../database');
const { requireType, requireOwner, signToken, setAuthCookie } = require('../middleware/auth');
const { sendEmail, esc } = require('../config/email');
const { regLimiter } = require('../middleware/rateLimit');
const stripeService = require('../services/stripe');
const capabilityParser = require('../services/capability-parser');
const router = express.Router();

// ── US States ─────────────────────────────────────────────────────────────────
const US_STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'];
const STATE_NAMES = { AL:'Alabama',AK:'Alaska',AZ:'Arizona',AR:'Arkansas',CA:'California',CO:'Colorado',CT:'Connecticut',DE:'Delaware',FL:'Florida',GA:'Georgia',HI:'Hawaii',ID:'Idaho',IL:'Illinois',IN:'Indiana',IA:'Iowa',KS:'Kansas',KY:'Kentucky',LA:'Louisiana',ME:'Maine',MD:'Maryland',MA:'Massachusetts',MI:'Michigan',MN:'Minnesota',MS:'Mississippi',MO:'Missouri',MT:'Montana',NE:'Nebraska',NV:'Nevada',NH:'New Hampshire',NJ:'New Jersey',NM:'New Mexico',NY:'New York',NC:'North Carolina',ND:'North Dakota',OH:'Ohio',OK:'Oklahoma',OR:'Oregon',PA:'Pennsylvania',RI:'Rhode Island',SC:'South Carolina',SD:'South Dakota',TN:'Tennessee',TX:'Texas',UT:'Utah',VT:'Vermont',VA:'Virginia',WA:'Washington',WV:'West Virginia',WI:'Wisconsin',WY:'Wyoming',DC:'District of Columbia' };

// ── Subscription Tiers ────────────────────────────────────────────────────────
const SUBSCRIPTION_TIERS = [
    {
        id: 'basic',
        name: 'Basic',
        price: 'Free',
        features: [
            'Post opportunities and RFQs',
            'Automatic NAICS matches for every posting',
            'Search worker and business profiles',
            'Up to 5 profile views per month',
            'Send up to 5 connection requests per month'
        ]
    },
    {
        id: 'pro',
        name: 'Pro',
        price: '$49/month',
        features: [
            'Everything in Basic',
            'Unlimited profile views',
            'Send up to 20 connection requests per month',
            'Invite all matched members in one click',
            'CSV export of searches and matches',
            'Email alerts for new NAICS matches',
            'Insights for each posting'
        ]
    },
    {
        id: 'enterprise',
        name: 'Enterprise',
        price: '$99/month',
        features: [
            'Everything in Pro',
            'Unlimited connection requests',
            'Outreach report with CSV download',
            'Saved searches with a weekly email',
            'Team seats: you plus 4 teammates'
        ]
    }
];

// ── Helpers ───────────────────────────────────────────────────────────────────
function flash(req, type, message) {
    req.session.flash = { type, message };
}

function getFlash(req) {
    // The app-wide middleware may already have moved the message to res.locals.
    const f = req.session.flash || req.res?.locals?.flash || null;
    delete req.session.flash;
    return f;
}

function validateEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function safeJson(val, fallback) {
    if (!val) return fallback;
    if (typeof val === 'object') return val;
    try { return JSON.parse(val); } catch { return fallback; }
}

// A prime only gets a paid tier's limits once Stripe confirms an active
// subscription; a self-selected tier with no active subscription behaves
// as basic until payment succeeds.
const { effectiveTier } = require('../services/plans');

function decoratePrime(prime) {
    if (!prime) return prime;
    prime.tier = effectiveTier(prime);
    prime.status = prime.active === 1 ? 'active' : (prime.active === -1 ? 'suspended' : 'pending');
    return prime;
}

// Check and reset monthly limits if needed (call before limit checks)
async function maybeResetMonthlyLimits(db, prime) {
    const today = new Date();
    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().split('T')[0];

    if (!prime.views_reset_at || prime.views_reset_at < firstOfMonth) {
        await db.execute(
            'UPDATE primes SET monthly_views_used = 0, monthly_contacts_used = 0, views_reset_at = ? WHERE id = ?',
            [firstOfMonth, prime.id]
        );
        prime.monthly_views_used = 0;
        prime.monthly_contacts_used = 0;
        prime.views_reset_at = firstOfMonth;
    }
}

const VIEW_LIMITS    = { basic: 5,  pro: Infinity, enterprise: Infinity };
const CONTACT_LIMITS = { basic: 5,  pro: 20,       enterprise: Infinity };

// ── GET /prime ─────────────────────────────────────────────────────────────────
router.get('/', (req, res) => {
    res.render('prime/index', {
        title: 'Prime Contractor Portal | EVOGOVCON',
        flash: getFlash(req),
        tiers: SUBSCRIPTION_TIERS
    });
});

// ── GET /prime/register ────────────────────────────────────────────────────────
function renderPrimeReg(res, step, errors, values, extra = {}) {
    return res.render('prime/register', {
        title: 'Register as a Prime Contractor | EVOGOVCON',
        flash: null,
        states: US_STATES,
        stateNames: STATE_NAMES,
        tiers: SUBSCRIPTION_TIERS,
        queryTier: '',
        step,
        errors,
        values,
        ...extra
    });
}

router.get('/register', (req, res) => {
    const step = [1, 2, 3].includes(parseInt(req.query.step)) ? parseInt(req.query.step) : 1;
    const queryTier = req.query.tier || '';
    renderPrimeReg(res, step, [], req.session.primeReg || {}, { flash: getFlash(req), queryTier });
});

// ── POST /prime/register ───────────────────────────────────────────────────────
// 3-step wizard: tier → company info → account. Answers are kept in the session
// and the account is only created when step 3 is submitted.
// Only the final wizard step creates an account, so only it counts toward the
// registration rate limit (earlier steps just save progress in the session).
const finalStepLimiter = (req, res, next) =>
    (parseInt(req.body?.step) || 1) >= 3 ? regLimiter(req, res, next) : next();

router.post('/register', finalStepLimiter, async (req, res) => {
    const body = req.body || {};
    const step = parseInt(body.step) || 1;
    const saved = req.session.primeReg || {};
    const errors = [];
    const tier = ['basic', 'pro', 'enterprise'].includes(body.tier) ? body.tier : (saved.tier || 'pro');

    // ── Step 1: Plan selection ─────────────────────────────────────────────────
    if (step === 1) {
        req.session.primeReg = { ...saved, tier };
        return res.redirect('/prime/register?step=2');
    }

    // ── Step 2: Company info ───────────────────────────────────────────────────
    if (step === 2) {
        const data = {
            tier,
            company_name:  (body.company_name || '').trim(),
            contact_name:  (body.contact_name || '').trim(),
            phone:         (body.phone || '').trim(),
            company_type:  (body.company_type || '').trim(),
            city:          (body.city || '').trim(),
            state:         (body.state || '').trim().toUpperCase(),
            zip:           (body.zip || '').trim(),
            sam_uei:       (body.sam_uei || '').trim().toUpperCase(),
            project_types: (body.project_types || '').trim()
        };
        if (!data.company_name) errors.push('Company name is required.');
        if (!data.contact_name) errors.push('Contact name is required.');
        if (!data.phone)        errors.push('Phone number is required.');
        if (!data.city)         errors.push('City is required.');
        if (!data.state)        errors.push('State is required.');
        else if (!US_STATES.includes(data.state)) errors.push('State must be a 2-letter US state code (e.g. TX).');
        if (!data.zip)          errors.push('ZIP code is required.');
        if (!data.sam_uei)      errors.push('SAM.gov UEI is required.');

        req.session.primeReg = { ...saved, ...data };
        if (errors.length) return renderPrimeReg(res, 2, errors, req.session.primeReg);
        return res.redirect('/prime/register?step=3');
    }

    // ── Step 3: Account (final submit) ─────────────────────────────────────────
    const email = (body.email || '').trim().toLowerCase();
    const v = { ...saved, tier, email };
    req.session.primeReg = v;

    const company_name  = v.company_name || '';
    const contact_name  = v.contact_name || '';
    const phone         = v.phone || '';
    const password      = body.password || '';
    const confirm_pw    = body.confirm_password || '';
    const sam_uei       = v.sam_uei || '';
    const city          = v.city || '';
    const state         = v.state || '';
    const zip           = v.zip || '';

    if (!company_name || !contact_name || !phone || !sam_uei || !city || !state || !zip) {
        flash(req, 'error', 'Your session expired before registration finished. Please re-enter your company information.');
        return res.redirect('/prime/register?step=2');
    }
    if (!email)         errors.push('Email address is required.');
    else if (!validateEmail(email)) errors.push('Please enter a valid email address.');
    if (!password)      errors.push('Password is required.');
    else if (password.length < 8) errors.push('Password must be at least 8 characters.');
    if (password !== confirm_pw) errors.push('Passwords do not match.');

    if (errors.length) return renderPrimeReg(res, 3, errors, v);

    try {
        const db = getDb();

        // Check email uniqueness in primes table
        const [existing] = await db.execute('SELECT id FROM primes WHERE email = ?', [email]);
        if (existing.length) {
            return renderPrimeReg(res, 3, ['An account with that email already exists. Use a different email or log in.'], v);
        }

        const password_hash = await bcrypt.hash(password, 12);

        let naics_codes = [];
        try { naics_codes = JSON.parse(v.naics_codes_json || '[]'); } catch {}
        const sub_types_needed = Array.isArray(v.sub_types_needed) ? v.sub_types_needed : (v.sub_types_needed ? [v.sub_types_needed] : []);
        const subscription_tier = ['basic','pro','enterprise'].includes(v.tier) ? v.tier : 'basic';

        const [result] = await db.execute(`
            INSERT INTO primes
                (company_name, contact_name, email, password_hash, phone, sam_uei,
                 naics_codes, sub_types_needed, city, state, zip,
                 subscription_tier, active, approved_at, approved_by)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,NOW(),'auto')
        `, [
            company_name, contact_name, email, password_hash, phone, sam_uei,
            JSON.stringify(naics_codes),
            JSON.stringify(sub_types_needed),
            city, state, zip,
            subscription_tier
        ]);

        const primeId = result.insertId;
        delete req.session.primeReg;

        // Send full-access welcome (new prime registrations are auto-approved; non-blocking)
        const welcomeHtml = `
            <h2 style="color:#1a56db;">Welcome to EVOGOVCON, ${esc(company_name)}!</h2>
            <p>Hi ${esc(contact_name)},</p>
            <p>Your prime contractor account has been created and approved. You have full access to search for workers and subcontractors right away.</p>
            <h3 style="color:#374151;">Recommended next steps:</h3>
            <ol>
                <li><strong>Search the directory</strong> — Find workers and small businesses matched to your NAICS codes and subcontracting needs.</li>
                <li><strong>Send connection requests</strong> — Reach out to candidates directly from their profile.</li>
                <li><strong>Post an RFQ</strong> — Publish subcontract opportunities for qualified businesses to apply to.</li>
            </ol>
            <p><a href="${require('../agency.config').baseUrl}/prime/dashboard" style="display:inline-block;background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:700;">Go to My Dashboard</a></p>
            <p style="color:#6b7280;font-size:13px;">Questions? Reply to this email or visit <a href="${require('../agency.config').baseUrl}/prime/faq" style="color:#1a56db;">our FAQ</a>.</p>
        `;
        sendEmail({
            to: email,
            subject: 'Welcome to EVOGOVCON — your prime contractor account is approved',
            html: welcomeHtml,
            text: `Welcome to EVOGOVCON, ${company_name}!\n\nYour prime contractor account is approved with full access. Log in at: ${require('../agency.config').baseUrl}/prime/dashboard`
        }).catch(e => console.error('EVOGOVCON [prime/register] confirmation email error:', e));

        // Internal admin notification
        const adminEmail = process.env.ADMIN_EMAIL || 'admin@evoconnect.evobrand.net';
        const adminHtml = `
            <h2>New Prime Contractor Signup (auto-approved)</h2>
            <table style="border-collapse:collapse;width:100%;">
                <tr><td style="padding:8px;font-weight:700;">Company</td><td style="padding:8px;">${esc(company_name)}</td></tr>
                <tr style="background:#f9fafb;"><td style="padding:8px;font-weight:700;">Contact</td><td style="padding:8px;">${esc(contact_name)}</td></tr>
                <tr><td style="padding:8px;font-weight:700;">Email</td><td style="padding:8px;">${esc(email)}</td></tr>
                <tr style="background:#f9fafb;"><td style="padding:8px;font-weight:700;">Phone</td><td style="padding:8px;">${esc(phone)}</td></tr>
                <tr><td style="padding:8px;font-weight:700;">SAM UEI</td><td style="padding:8px;">${esc(sam_uei)}</td></tr>
                <tr style="background:#f9fafb;"><td style="padding:8px;font-weight:700;">Location</td><td style="padding:8px;">${esc(city)}, ${esc(state)} ${esc(zip)}</td></tr>
                <tr><td style="padding:8px;font-weight:700;">Tier Selected</td><td style="padding:8px;">${esc(subscription_tier)}</td></tr>
            </table>
            <p>This account was auto-approved and already has full platform access.</p>
            <p><a href="${require('../agency.config').baseUrl}/admin/dashboard" style="display:inline-block;background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:700;">View in Admin Dashboard</a></p>
        `;
        sendEmail({
            to: adminEmail,
            subject: `EVOGOVCON: New prime signup (auto-approved) — ${company_name}`,
            html: adminHtml,
            text: `New prime contractor signup (auto-approved):\nCompany: ${company_name}\nContact: ${contact_name}\nEmail: ${email}\nSAM UEI: ${sam_uei}\nTier: ${subscription_tier}\n\nView at: ${require('../agency.config').baseUrl}/admin/dashboard`
        }).catch(e => console.error('EVOGOVCON [prime/register] admin notification email error:', e));

        // Sign token and set cookie — account is already fully active
        const token = signToken({ id: primeId, email, type: 'prime', name: company_name });
        setAuthCookie(res, token);
        await require('../partners/store').attribute(req, 'prime', primeId, email);

        flash(req, 'success', `Welcome, ${company_name}! Your account is approved — start searching the directory below.`);
        res.redirect('/prime/dashboard');

    } catch (err) {
        console.error('EVOGOVCON [prime/register]:', err);
        renderPrimeReg(res, 3, ['A server error occurred. Please try again.'], v);
    }
});

// ── GET /prime/dashboard ───────────────────────────────────────────────────────
router.get('/dashboard', requireType('prime'), async (req, res) => {
    try {
        const db = getDb();
        const userId = req.user.id;

        const [pRows] = await db.execute('SELECT * FROM primes WHERE id = ?', [userId]);
        if (!pRows.length) {
            flash(req, 'error', 'Prime profile not found.');
            return res.redirect('/login');
        }

        const prime = decoratePrime(pRows[0]);
        prime.naics_codes    = safeJson(prime.naics_codes, []);
        prime.sub_types_needed = safeJson(prime.sub_types_needed, []);

        // Pending approval — show limited view
        if (prime.active !== 1) {
            return res.render('prime/dashboard', {
                title: 'Dashboard | EVOGOVCON Prime',
                flash: getFlash(req),
                prime,
                pendingApproval: true,
                connections: [],
                rfqs: []
            });
        }

        // Connections sent by this prime
        const connections=await require('../services/role-connections').list(db,{type:req.user.type,id:userId});

        // RFQs by this prime
        const [rfqs] = await db.execute(
            `SELECT id,title,category AS trade_service,district_name AS location,duration AS timeline,status,naics_codes,listing_type FROM opportunities WHERE posted_by_type='prime' AND posted_by=? ORDER BY posted_date DESC`,
            [userId]
        );

        const [[{ pendingAppsCount }]]=await db.execute("SELECT COUNT(*) AS pendingAppsCount FROM applications a JOIN opportunities o ON o.id=a.opportunity_id WHERE o.posted_by_type='prime' AND o.posted_by=? AND a.applicant_type='business' AND a.status IN ('submitted','pending','under_review')",[userId]);
        const [[{ myOppsCount }]] = await db.execute("SELECT COUNT(*) AS myOppsCount FROM opportunities WHERE posted_by = ? AND posted_by_type = 'prime'", [userId]);
        const [[{ wCnt }]] = await db.execute("SELECT COUNT(*) AS wCnt FROM workers WHERE status='active'");
        const [[{ bCnt }]] = await db.execute("SELECT COUNT(*) AS bCnt FROM businesses WHERE status='active'");
        res.render('prime/dashboard', {
            title: 'Dashboard | EVOGOVCON Prime',
            flash: getFlash(req),
            prime,
            pendingApproval: false,
            connections,
            rfqs,
            partnerMatches: await require('../services/naics-matching').partnerSummaries(db, rfqs),
            myOppsCount,
            pendingAppsCount,
            totalDirectoryCount: Number(bCnt)
        });

    } catch (err) {
        console.error('EVOGOVCON [prime/dashboard]:', err);
        flash(req, 'error', 'Failed to load dashboard.');
        res.redirect('/login');
    }
});

// ── GET /prime/billing ──────────────────────────────────────────────────────────
router.get('/billing', requireType('prime'), requireOwner, async (req, res) => {
    try {
        const db = getDb();
        const [pRows] = await db.execute('SELECT * FROM primes WHERE id = ?', [req.user.id]);
        if (!pRows.length) return res.redirect('/prime/dashboard');

        const prime = decoratePrime(pRows[0]);

        res.render('prime/billing', {
            title: 'Billing & Subscription | EVOGOVCON Prime',
            flash: getFlash(req),
            prime,
            tiers: SUBSCRIPTION_TIERS,
            stripeConfigured: stripeService.isConfigured()
        });
    } catch (err) {
        console.error('EVOGOVCON [prime/billing GET]:', err);
        flash(req, 'error', 'Failed to load billing.');
        res.redirect('/prime/dashboard');
    }
});

// ── POST /prime/billing/checkout ────────────────────────────────────────────────
router.post('/billing/checkout', requireType('prime'), requireOwner, async (req, res) => {
    try {
        const tier = req.body.tier;
        if (!['pro', 'enterprise'].includes(tier)) {
            flash(req, 'error', 'Please choose a valid plan.');
            return res.redirect('/prime/billing');
        }
        if (!stripeService.isConfigured()) {
            flash(req, 'error', 'Billing is not available right now. Please try again later.');
            return res.redirect('/prime/billing');
        }

        const db = getDb();
        const [pRows] = await db.execute('SELECT * FROM primes WHERE id = ?', [req.user.id]);
        if (!pRows.length) return res.redirect('/prime/dashboard');
        const prime = decoratePrime(pRows[0]);

        if (prime.active !== 1) {
            flash(req, 'error', 'Your account must be approved before you can subscribe to a paid plan.');
            return res.redirect('/prime/billing');
        }

        const session = await stripeService.createCheckoutSession(prime, tier);
        return res.redirect(303, session.url);
    } catch (err) {
        console.error('EVOGOVCON [prime/billing/checkout]:', err);
        flash(req, 'error', 'Could not start checkout. Please try again.');
        res.redirect('/prime/billing');
    }
});

// ── GET /prime/billing/success ──────────────────────────────────────────────────
router.get('/billing/success', requireType('prime'), requireOwner, async (req, res) => {
    try {
        // The webhook is the source of truth for activation; this is a
        // best-effort defensive sync in case it hasn't landed yet.
        if (stripeService.isConfigured() && req.query.session_id) {
            const session = await stripeService.requireStripe().checkout.sessions.retrieve(req.query.session_id);
            if (session.payment_status === 'paid' && session.metadata?.tier) {
                const db = getDb();
                await db.execute(
                    `UPDATE primes
                     SET stripe_customer_id = ?, stripe_subscription_id = ?,
                         subscription_tier = ?, subscription_status = 'active'
                     WHERE id = ?`,
                    [session.customer, session.subscription, session.metadata.tier, req.user.id]
                );
            }
        }
        flash(req, 'success', 'Subscription activated. Welcome aboard!');
    } catch (err) {
        console.error('EVOGOVCON [prime/billing/success]:', err);
    }
    res.redirect('/prime/billing');
});

// ── GET /prime/billing/cancel ────────────────────────────────────────────────────
router.get('/billing/cancel', requireType('prime'), requireOwner, (req, res) => {
    flash(req, 'info', 'Checkout was canceled — no changes were made to your plan.');
    res.redirect('/prime/billing');
});

// ── POST /prime/billing/portal ──────────────────────────────────────────────────
router.post('/billing/portal', requireType('prime'), requireOwner, async (req, res) => {
    try {
        if (!stripeService.isConfigured()) {
            flash(req, 'error', 'Billing is not available right now. Please try again later.');
            return res.redirect('/prime/billing');
        }
        const db = getDb();
        const [pRows] = await db.execute('SELECT stripe_customer_id FROM primes WHERE id = ?', [req.user.id]);
        if (!pRows.length || !pRows[0].stripe_customer_id) {
            flash(req, 'error', 'No billing account found yet. Subscribe to a paid plan first.');
            return res.redirect('/prime/billing');
        }
        const session = await stripeService.createPortalSession(pRows[0].stripe_customer_id);
        return res.redirect(303, session.url);
    } catch (err) {
        console.error('EVOGOVCON [prime/billing/portal]:', err);
        flash(req, 'error', 'Could not open billing portal. Please try again.');
        res.redirect('/prime/billing');
    }
});

// Directory searches shared by the result pages, CSV export and saved searches.
const { searchWorkers, searchBusinesses } = require('../services/directory-search');

// ── CSV export of directory searches (Pro and Enterprise) ──────────────────────
// Exports hold public profile fields only; email and phone stay private until
// the member accepts a connection.
const EXPORT_LIMIT = 1000;
async function paidPrime(req, res) {
    const [rows] = await getDb().execute('SELECT * FROM primes WHERE id = ?', [req.user.id]);
    const prime = rows[0];
    if (!prime || prime.active !== 1) { res.status(403).send('Account is not active.'); return null; }
    if (!require('../services/plans').hasPaidFeatures('prime', prime)) {
        flash(req, 'warning', 'CSV export is included with the Pro and Enterprise plans.');
        res.redirect('/prime/billing');
        return null;
    }
    return prime;
}
const profileUrl = (type, id) => `${require('../agency.config').baseUrl}/directory/${type}/${id}`;
router.get('/search/businesses.csv', requireType('prime'), async (req, res) => {
    try {
        if (!(await paidPrime(req, res))) return;
        const rows = await searchBusinesses(getDb(), req.query, EXPORT_LIMIT);
        require('../services/csv').send(res, 'evogovcon-businesses.csv',
            ['Company', 'Business type', 'NAICS codes', 'Certifications (self-reported)', 'SAM.gov registered', 'City', 'State', 'Service radius', 'Profile completeness %', 'Profile link'],
            rows.map(b => [b.company_name, b.business_type, b.naics_codes, b.certifications, b.sam_registered, b.city, b.state, b.service_radius, b.profile_pct, profileUrl('business', b.id)]));
    } catch (err) {
        console.error('EVOGOVCON [prime/search/businesses.csv]:', err);
        res.status(500).send('Export failed. Please try again.');
    }
});
router.get('/search/workers.csv', requireType('prime'), async (req, res) => {
    try {
        if (!(await paidPrime(req, res))) return;
        const rows = await searchWorkers(getDb(), req.query, EXPORT_LIMIT);
        require('../services/csv').send(res, 'evogovcon-workers.csv',
            ['Name', 'Trade', 'Skills', 'Certifications (self-reported)', 'Years experience', 'SAM.gov registered', 'City', 'State', 'Travel', 'Profile completeness %', 'Profile link'],
            rows.map(w => [w.full_name, w.trade_category, w.skills, w.certifications, w.years_experience, w.sam_registered, w.city, w.state, w.travel_willingness, w.profile_pct, profileUrl('worker', w.id)]));
    } catch (err) {
        console.error('EVOGOVCON [prime/search/workers.csv]:', err);
        res.status(500).send('Export failed. Please try again.');
    }
});

// ── GET /prime/search/workers ──────────────────────────────────────────────────
router.get('/search/workers', requireType('prime'), async (req, res) => {
    try {
        const db = getDb();
        const userId = req.user.id;

        const [pRows] = await db.execute('SELECT * FROM primes WHERE id = ?', [userId]);
        if (!pRows.length) return res.redirect('/prime/dashboard');

        const prime = decoratePrime(pRows[0]);
        if (prime.active !== 1) {
            return res.status(403).render('errors/403', {
                title: 'Account Pending Approval',
                message: 'Your account is pending approval. You\'ll receive full access once reviewed.'
            });
        }

        await maybeResetMonthlyLimits(db, prime);

        const viewLimit = VIEW_LIMITS[prime.tier] || 5;
        if (prime.tier === 'basic' && prime.monthly_views_used >= viewLimit) {
            return res.render('prime/search-workers', {
                title: 'Search Workers | EVOGOVCON',
                flash: { type: 'warning', message: `You've reached your ${viewLimit} monthly view limit. Upgrade to Pro for unlimited views.` },
                prime,
                results: [],
                filters: req.query,
                limitReached: true
            });
        }

        const filtered = await searchWorkers(db, req.query);

        // Increment view count for basic tier
        if (prime.tier === 'basic' && filtered.length > 0) {
            await db.execute(
                'UPDATE primes SET monthly_views_used = monthly_views_used + 1 WHERE id = ?',
                [userId]
            );
        }

        res.render('prime/search-workers', {
            title: 'Search Workers | EVOGOVCON',
            flash: getFlash(req),
            prime,
            results: await require('../services/directory-profiles')(db,'worker',filtered),
            filters: req.query,
            limitReached: false,
            states: US_STATES
        });

    } catch (err) {
        console.error('EVOGOVCON [prime/search/workers]:', err);
        flash(req, 'error', 'Search failed. Please try again.');
        res.redirect('/prime/dashboard');
    }
});

// ── GET /prime/search/businesses ──────────────────────────────────────────────
router.get('/search/businesses', requireType('prime'), async (req, res) => {
    try {
        const db = getDb();
        const userId = req.user.id;

        const [pRows] = await db.execute('SELECT * FROM primes WHERE id = ?', [userId]);
        if (!pRows.length) return res.redirect('/prime/dashboard');

        const prime = decoratePrime(pRows[0]);
        if (prime.active !== 1) {
            return res.status(403).render('errors/403', {
                title: 'Account Pending Approval',
                message: 'Your account is pending approval.'
            });
        }

        await maybeResetMonthlyLimits(db, prime);

        const viewLimit = VIEW_LIMITS[prime.tier] || 5;
        if (prime.tier === 'basic' && prime.monthly_views_used >= viewLimit) {
            return res.render('prime/search-businesses', {
                title: 'Search Businesses | EVOGOVCON',
                flash: { type: 'warning', message: `You've reached your ${viewLimit} monthly view limit. Upgrade to Pro for unlimited views.` },
                prime,
                results: [],
                filters: req.query,
                limitReached: true
            });
        }

        const filtered = await searchBusinesses(db, req.query);

        if (prime.tier === 'basic' && filtered.length > 0) {
            await db.execute(
                'UPDATE primes SET monthly_views_used = monthly_views_used + 1 WHERE id = ?',
                [userId]
            );
        }

        res.render('prime/search-businesses', {
            title: 'Search Businesses | EVOGOVCON',
            flash: getFlash(req),
            prime,
            results: await require('../services/directory-profiles')(db,'business',filtered),
            filters: req.query,
            limitReached: false,
            states: US_STATES
        });

    } catch (err) {
        console.error('EVOGOVCON [prime/search/businesses]:', err);
        flash(req, 'error', 'Search failed. Please try again.');
        res.redirect('/prime/dashboard');
    }
});

// ── POST /prime/connect ────────────────────────────────────────────────────────


// Legacy RFQ URLs now lead to the unified posting workflow.
router.get('/rfq', requireType('prime'), (req,res)=>res.redirect('/prime/opportunities'));
router.post(['/rfq','/rfq/post'], requireType('prime'), (req,res)=>{
    flash(req, 'info', 'Please complete the Request for Qualifications form to submit your RFQ.');
    res.redirect(303,'/prime/post-rfq');
});

// ── GET /prime/faq ─────────────────────────────────────────────────────────────
router.get('/faq', async (req, res, next) => {
    try {
        res.render('prime/faq', {
            title: 'FAQ | EVOGOVCON Prime',
            flash: getFlash(req),
            faqs: await require('../services/faqs').list(getDb(),'prime')
        });
    }catch(err){next(err);}
});

// ── GET /prime/login ───────────────────────────────────────────────────────────
router.get('/login', (req, res) => res.redirect('/login'));

// ── Search aliases ─────────────────────────────────────────────────────────────
router.get('/search/labor',    requireType('prime'), (req, res) => res.redirect('/prime/search/workers' + (Object.keys(req.query).length ? '?' + new URLSearchParams(req.query).toString() : '')));
router.get('/search/business', requireType('prime'), (req, res) => res.redirect('/prime/search/businesses' + (Object.keys(req.query).length ? '?' + new URLSearchParams(req.query).toString() : '')));

// ── GET /prime/connections ──────────────────────────────────────────────────────


// ── GET /prime/profile/edit ────────────────────────────────────────────────────
router.get('/profile/edit', requireType('prime'), requireOwner, async (req, res) => {
    try {
        const db = getDb();
        const [pRows] = await db.execute('SELECT * FROM primes WHERE id = ?', [req.user.id]);
        if (!pRows.length) return res.redirect('/prime/dashboard');

        const prime = decoratePrime(pRows[0]);
        prime.naics_codes = safeJson(prime.naics_codes, []);
        const [documents] = await db.execute('SELECT * FROM capability_documents WHERE owner_type = ? AND owner_id = ?', ['prime', req.user.id]);
        const completion = capabilityParser.evaluatePrimeCompletion(prime, documents.length > 0);

        res.render('prime/profile', {
            title: 'Edit Profile | EVOGOVCON Prime',
            flash: getFlash(req),
            prime,
            capabilityDocument: documents[0] || null,
            completion,
            states: US_STATES,
            stateNames: STATE_NAMES,
            tiers: SUBSCRIPTION_TIERS
        });

    } catch (err) {
        console.error('EVOGOVCON [prime/profile/edit GET]:', err);
        flash(req, 'error', 'Failed to load profile.');
        res.redirect('/prime/dashboard');
    }
});

// ── POST /prime/profile/update ─────────────────────────────────────────────────
router.post('/profile/update', requireType('prime'), requireOwner, async (req, res) => {
    try {
        const db = getDb();
        const v = req.body;
        const userId = req.user.id;

        let naics_codes = [];
        try { naics_codes = JSON.parse(v.naics_codes_json || '[]'); } catch {}

        await db.execute(`
            UPDATE primes SET
                company_name = ?, contact_name = ?, phone = ?,
                sam_uei = ?, contract_vehicles = ?, naics_codes = ?,
                city = ?, state = ?, zip = ?
            WHERE id = ?
        `, [
            (v.company_name || '').trim(),
            (v.contact_name || '').trim(),
            (v.phone || '').trim(),
            (v.sam_uei || '').trim(),
            v.contract_vehicles || null,
            JSON.stringify(naics_codes),
            (v.city || '').trim(),
            v.state || '',
            (v.zip || '').trim(),
            userId
        ]);

        flash(req, 'success', 'Profile updated successfully.');
        res.redirect('/prime/profile/edit');

    } catch (err) {
        console.error('EVOGOVCON [prime/profile/update POST]:', err);
        flash(req, 'error', 'Failed to update profile.');
        res.redirect('/prime/profile/edit');
    }
});


const pf = require('./portalFeatures');

router.get('/profile', requireType('prime'), (req, res) => res.redirect('/prime/profile/edit'));
router.get('/search', requireType('prime'), (req, res) => res.redirect('/prime/search/businesses'));

// Manage Opportunities
router.get('/opportunities', requireType('prime'), async (req, res) => {
    try {
        const db = getDb();
        const [opportunities] = await db.execute(
            "SELECT * FROM opportunities WHERE posted_by = ? AND posted_by_type = 'prime' ORDER BY posted_date DESC",
            [req.user.id]
        );
        const [businesses] = await db.execute("SELECT id, company_name FROM businesses WHERE status='active' ORDER BY company_name ASC LIMIT 50");
        const [workers] = await db.execute("SELECT id, full_name FROM workers WHERE status='active' ORDER BY full_name ASC LIMIT 50");
        const candidates = [
            ...businesses.map(b => ({ type: 'business', id: b.id, name: b.company_name, label: `🏢 ${b.company_name} (Business)` })),

        ];
        const partnerMatches = await require('../services/naics-matching').partnerSummaries(db, opportunities);
        res.render('prime/opportunities', {
            title: 'Manage RFQs | EVOGOVCON Prime',
            flash: getFlash(req),
            opportunities,
            partnerMatches,
            candidates
        });
    } catch (err) {
        console.error('EVOGOVCON [prime/opportunities]:', err);
        res.redirect('/prime/dashboard');
    }
});

// Applications Review
router.get('/applications', requireType('prime'), async (req, res) => {
    try {
        const db = getDb();
        const [applications] = await db.execute(`
            SELECT a.*, o.title AS opportunity_title,
                CASE a.applicant_type
                    WHEN 'worker' THEN w.full_name
                    WHEN 'business' THEN b.company_name
                END AS applicant_name,
                CASE a.applicant_type
                    WHEN 'worker' THEN w.email
                    WHEN 'business' THEN b.email
                END AS applicant_email
            FROM applications a
            JOIN opportunities o ON a.opportunity_id = o.id
            LEFT JOIN workers w ON a.applicant_type = 'worker' AND a.applicant_id = w.id
            LEFT JOIN businesses b ON a.applicant_type = 'business' AND a.applicant_id = b.id
            WHERE o.posted_by = ? AND o.posted_by_type = 'prime' AND a.applicant_type='business'
            ORDER BY a.applied_date DESC
        `, [req.user.id]);
        res.render('prime/applications', {
            title: 'Review Applications | EVOGOVCON Prime',
            flash: getFlash(req),
            applications
        });
    } catch (err) {
        console.error('EVOGOVCON [prime/applications]:', err);
        res.redirect('/prime/dashboard');
    }
});

// Messages & Settings
router.get('/messages', requireType('prime'), (req, res) => pf.renderMessages(req, res, 'prime', '/prime'));
router.post('/messages/send', requireType('prime'), (req, res) => pf.sendMessage(req, res, 'prime', '/prime'));
router.get('/settings', requireType('prime'), (req, res) => pf.renderSettings(req, res, '/prime'));
router.post('/settings/password', requireType('prime'), async (req, res) => {
    if (!req.user.seat) return pf.updatePassword(req, res, 'primes', '/prime');
    // An Enterprise teammate changes their own sign-in password, not the owner's.
    try {
        const { current_password, new_password, confirm_password } = req.body;
        if (!current_password || !new_password || new_password.length < 8) { flash(req, 'error', 'New password must be at least 8 characters.'); return res.redirect('/prime/settings'); }
        if (new_password !== confirm_password) { flash(req, 'error', 'New passwords do not match.'); return res.redirect('/prime/settings'); }
        const [rows] = await getDb().execute("SELECT password_hash FROM prime_seats WHERE id = ? AND prime_id = ? AND status = 'active'", [req.user.seat, req.user.id]);
        if (!rows.length || !(await bcrypt.compare(current_password, rows[0].password_hash))) { flash(req, 'error', 'Current password is incorrect.'); return res.redirect('/prime/settings'); }
        await getDb().execute('UPDATE prime_seats SET password_hash = ? WHERE id = ?', [await bcrypt.hash(new_password, 12), req.user.seat]);
        flash(req, 'success', 'Password updated.');
        res.redirect('/prime/settings');
    } catch (err) {
        console.error('EVOGOVCON [prime/settings/password seat]:', err);
        flash(req, 'error', 'Could not update your password. Please try again.');
        res.redirect('/prime/settings');
    }
});


// Resources Library for Primes
router.get('/resources', requireType('prime'), async (req, res) => {
    try {
        const db = getDb();
        const [resources] = await db.execute(`
            SELECT * FROM resources
            WHERE audience IN ('all','business','prime') AND status = 'active'
            ORDER BY sort_order ASC
        `);
        res.render('labor/resources', { title: 'Resources | EVOGOVCON Prime', flash: getFlash(req), resources });
    } catch (err) {
        console.error('EVOGOVCON [prime/resources]:', err);
        flash(req, 'error', 'Failed to load resources.');
        res.redirect('/prime/dashboard');
    }
});

module.exports = router;
