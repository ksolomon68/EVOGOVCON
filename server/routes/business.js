'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { getDb } = require('../database');
const { requireType, signToken, setAuthCookie } = require('../middleware/auth');
const { sendEmail } = require('../config/email');
const { regLimiter } = require('../middleware/rateLimit');
const router = express.Router();

// ── US States ─────────────────────────────────────────────────────────────────
const US_STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'];
const STATE_NAMES = { AL:'Alabama',AK:'Alaska',AZ:'Arizona',AR:'Arkansas',CA:'California',CO:'Colorado',CT:'Connecticut',DE:'Delaware',FL:'Florida',GA:'Georgia',HI:'Hawaii',ID:'Idaho',IL:'Illinois',IN:'Indiana',IA:'Iowa',KS:'Kansas',KY:'Kentucky',LA:'Louisiana',ME:'Maine',MD:'Maryland',MA:'Massachusetts',MI:'Michigan',MN:'Minnesota',MS:'Mississippi',MO:'Missouri',MT:'Montana',NE:'Nebraska',NV:'Nevada',NH:'New Hampshire',NJ:'New Jersey',NM:'New Mexico',NY:'New York',NC:'North Carolina',ND:'North Dakota',OH:'Ohio',OK:'Oklahoma',OR:'Oregon',PA:'Pennsylvania',RI:'Rhode Island',SC:'South Carolina',SD:'South Dakota',TN:'Tennessee',TX:'Texas',UT:'Utah',VT:'Vermont',VA:'Virginia',WA:'Washington',WV:'West Virginia',WI:'Wisconsin',WY:'Wyoming',DC:'District of Columbia' };

// ── Profile Completion Calculator ─────────────────────────────────────────────
function calcBusinessPct(b) {
    const certs = safeJson(b.certifications, []);
    const naics = safeJson(b.naics_codes, []);
    const fields = [
        b.company_name, b.contact_name, b.email, b.phone, b.business_type,
        certs.length > 0 ? true : null,
        b.sam_registered,
        naics.length > 0 ? true : null,
        b.service_description,
        b.city, b.state, b.zip, b.service_radius
    ];
    const filled = fields.filter(f => f !== null && f !== undefined && f !== '').length;
    return Math.round(filled / 13 * 100);
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function flash(req, type, message) {
    req.session.flash = { type, message };
}

function getFlash(req) {
    const f = req.session.flash || null;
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

// ── GET /business ──────────────────────────────────────────────────────────────
router.get('/', (req, res) => {
    res.render('business/index', {
        title: 'Business Portal | EVOGOVCON',
        flash: getFlash(req)
    });
});

// ── GET /business/register ─────────────────────────────────────────────────────
function renderBusinessReg(res, step, errors, values, flash = null) {
    return res.render('business/register', {
        title: 'Register Your Business | EVOGOVCON',
        flash,
        states: US_STATES,
        stateNames: STATE_NAMES,
        step,
        errors,
        values
    });
}

router.get('/register', (req, res) => {
    const step = [1, 2, 3].includes(parseInt(req.query.step)) ? parseInt(req.query.step) : 1;
    renderBusinessReg(res, step, [], req.session.businessReg || {}, getFlash(req));
});

// ── POST /business/register ────────────────────────────────────────────────────
// The form is a 3-step wizard: each step's answers are kept in the session and
// the account is only created when step 3 is submitted.
// Only the final wizard step creates an account, so only it counts toward the
// registration rate limit (earlier steps just save progress in the session).
const finalStepLimiter = (req, res, next) =>
    (parseInt(req.body?.step) || 1) >= 3 ? regLimiter(req, res, next) : next();

router.post('/register', finalStepLimiter, async (req, res) => {
    const body = req.body || {};
    const step = parseInt(body.step) || 1;
    const saved = req.session.businessReg || {};
    const errors = [];

    // ── Step 1: Company Info ───────────────────────────────────────────────────
    if (step === 1) {
        const data = {
            company_name:      (body.company_name || '').trim(),
            contact_name:      (body.contact_name || '').trim(),
            email:             (body.email || '').trim().toLowerCase(),
            phone:             (body.phone || '').trim(),
            entity_type:       (body.entity_type || '').trim(),
            years_in_business: body.years_in_business || '0',
            city:              (body.city || '').trim(),
            state:             (body.state || '').trim().toUpperCase(),
            zip:               (body.zip || '').trim()
        };
        if (!data.company_name) errors.push('Company name is required.');
        if (!data.contact_name) errors.push('Contact name is required.');
        if (!data.email)        errors.push('Email address is required.');
        else if (!validateEmail(data.email)) errors.push('Please enter a valid email address.');
        if (!data.phone)        errors.push('Phone number is required.');
        if (!data.city)         errors.push('City is required.');
        if (!data.state)        errors.push('State is required.');
        else if (!US_STATES.includes(data.state)) errors.push('State must be a 2-letter US state code (e.g. TX).');
        if (!data.zip)          errors.push('ZIP code is required.');

        req.session.businessReg = { ...saved, ...data };
        if (errors.length) return renderBusinessReg(res, 1, errors, req.session.businessReg);
        return res.redirect('/business/register?step=2');
    }

    // ── Step 2: Certifications & NAICS ─────────────────────────────────────────
    if (step === 2) {
        const certifications = Array.isArray(body.certifications) ? body.certifications : (body.certifications ? [body.certifications] : []);
        req.session.businessReg = {
            ...saved,
            certifications,
            sam_uei: (body.sam_uei || '').trim(),
            naics_codes_json: body.naics_codes_json || '[]'
        };
        return res.redirect('/business/register?step=3');
    }

    // ── Step 3: Services & Account (final submit) ─────────────────────────────
    const v = {
        ...saved,
        service_description: (body.service_description || '').trim(),
        service_radius:      body.service_radius || 'local',
        sam_registered:      body.sam_registered || ''
    };
    // Keep step 3 answers (never the password) if the user has to go back.
    req.session.businessReg = v;

    const company_name  = v.company_name || '';
    const contact_name  = v.contact_name || '';
    const email         = v.email || '';
    const phone         = v.phone || '';
    const password      = body.password || '';
    const confirm_pw    = body.confirm_password || '';
    const city          = v.city || '';
    const state         = v.state || '';
    const zip           = v.zip || '';

    if (!company_name || !contact_name || !email || !phone || !city || !state || !zip) {
        flash(req, 'error', 'Your session expired before registration finished. Please re-enter your company information.');
        return res.redirect('/business/register?step=1');
    }
    if (!v.service_description) errors.push('Service description is required.');
    if (!password)      errors.push('Password is required.');
    else if (password.length < 8) errors.push('Password must be at least 8 characters.');
    if (password !== confirm_pw) errors.push('Passwords do not match.');

    if (errors.length) return renderBusinessReg(res, 3, errors, v);

    try {
        const db = getDb();

        // Check email uniqueness
        const [existing] = await db.execute('SELECT id FROM businesses WHERE email = ?', [email]);
        if (existing.length) {
            return renderBusinessReg(res, 1, ['An account with that email already exists. Use a different email or log in.'], v);
        }

        const password_hash = await bcrypt.hash(password, 12);

        // Parse certifications and NAICS codes
        const certifications = Array.isArray(v.certifications) ? v.certifications : (v.certifications ? [v.certifications] : []);
        let naics_codes = [];
        try { naics_codes = JSON.parse(v.naics_codes_json || '[]'); } catch {}

        const [result] = await db.execute(`
            INSERT INTO businesses
                (company_name, contact_name, email, password_hash, phone, business_type,
                 certifications, sam_uei, sam_registered, naics_codes, service_description,
                 city, state, zip, service_radius, profile_pct)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `, [
            company_name, contact_name, email, password_hash, phone,
            v.entity_type || null,
            JSON.stringify(certifications),
            v.sam_uei || null,
            ({ yes: 'yes', need_help: 'needs_help', needs_help: 'needs_help' })[v.sam_registered] || 'no',
            JSON.stringify(naics_codes),
            v.service_description || null,
            city, state, zip,
            v.service_radius || 'local',
            0
        ]);

        const bizId = result.insertId;
        delete req.session.businessReg;

        // Recalculate profile_pct
        const [bRows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [bizId]);
        const pct = calcBusinessPct(bRows[0]);
        await db.execute('UPDATE businesses SET profile_pct = ? WHERE id = ?', [pct, bizId]);

        // Send confirmation email (non-blocking)
        const confirmHtml = `
            <h2 style="color:#1a56db;">Welcome to EVOGOVCON, ${company_name}!</h2>
            <p>Hi ${contact_name},</p>
            <p>Your business profile is now live on EVOGOVCON and visible to approved prime contractors seeking subcontractors in your area.</p>
            <h3 style="color:#374151;">Recommended next steps:</h3>
            <ol>
                <li><strong>Complete the Vendor Readiness Checklist</strong> — Ensures your profile is fully visible and ready for subcontract opportunities.</li>
                <li><strong>Generate your Capability Statement</strong> — A one-page formatted document you can send to prime contractors immediately. Available in your dashboard.</li>
                <li><strong>Add your NAICS codes</strong> — Primes search by NAICS code. The more accurate your codes, the better your match rate.</li>
                <li><strong>Obtain set-aside certifications</strong> — 8(a), HUBZone, WOSB, and SDVOSB certifications significantly increase your opportunities.</li>
            </ol>
            <p><a href="${require('../agency.config').baseUrl}/business/dashboard" style="display:inline-block;background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:700;">Go to My Dashboard</a></p>
        `;
        sendEmail({
            to: email,
            subject: 'Welcome to EVOGOVCON — your business profile is live',
            html: confirmHtml,
            text: `Welcome to EVOGOVCON, ${company_name}!\n\nYour profile is live. Log in: ${require('../agency.config').baseUrl}/business/dashboard`
        }).catch(e => console.error('EVOGOVCON [business/register] email error:', e));

        // Internal admin notification (non-blocking)
        const adminEmail = process.env.ADMIN_EMAIL || 'admin@evoconnect.evobrand.net';
        sendEmail({
            to: adminEmail,
            subject: `EVOGOVCON: New business signup — ${company_name}`,
            html: `
                <h2>New Business Signup</h2>
                <table style="border-collapse:collapse;width:100%;">
                    <tr><td style="padding:8px;font-weight:700;">Company</td><td style="padding:8px;">${company_name}</td></tr>
                    <tr style="background:#f9fafb;"><td style="padding:8px;font-weight:700;">Contact</td><td style="padding:8px;">${contact_name}</td></tr>
                    <tr><td style="padding:8px;font-weight:700;">Email</td><td style="padding:8px;">${email}</td></tr>
                    <tr style="background:#f9fafb;"><td style="padding:8px;font-weight:700;">Phone</td><td style="padding:8px;">${phone}</td></tr>
                    <tr><td style="padding:8px;font-weight:700;">Location</td><td style="padding:8px;">${city}, ${state} ${zip}</td></tr>
                </table>
                <p><a href="${require('../agency.config').baseUrl}/admin/dashboard" style="display:inline-block;background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:700;">View in Admin Dashboard</a></p>
            `,
            text: `New business signup:\nCompany: ${company_name}\nContact: ${contact_name}\nEmail: ${email}\nPhone: ${phone}\nLocation: ${city}, ${state} ${zip}\n\nView at: ${require('../agency.config').baseUrl}/admin/dashboard`
        }).catch(e => console.error('EVOGOVCON [business/register] admin notification email error:', e));

        // Sign in
        const token = signToken({ id: bizId, email, type: 'business', name: company_name });
        setAuthCookie(res, token);
        await require('../partners/store').attribute(req, 'business', bizId, email);

        flash(req, 'success', `Welcome, ${company_name}! Your profile is live. Generate your capability statement from the dashboard.`);
        res.redirect('/business/dashboard');

    } catch (err) {
        console.error('EVOGOVCON [business/register]:', err);
        renderBusinessReg(res, 3, ['A server error occurred. Please try again.'], v);
    }
});

// ── GET /business/dashboard ────────────────────────────────────────────────────
router.get('/dashboard', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const userId = req.user.id;

        const [bRows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [userId]);
        if (!bRows.length) {
            flash(req, 'error', 'Business profile not found.');
            return res.redirect('/login');
        }

        const business = bRows[0];
        business.certifications = safeJson(business.certifications, []);
        const naicsCodesArray = safeJson(business.naics_codes, []);
        business.naics_codes = naicsCodesArray;

        // NAICS code details
        let naicsDetails = [];
        if (naicsCodesArray.length) {
            const placeholders = naicsCodesArray.map(() => '?').join(',');
            const [nd] = await db.execute(
                `SELECT * FROM naics_codes WHERE code IN (${placeholders})`,
                naicsCodesArray
            );
            naicsDetails = nd;
        }

        // Checklist progress
        const [checklist] = await db.execute(
            `SELECT track, item_key, completed FROM checklist_progress WHERE user_type='business' AND user_id = ?`,
            [userId]
        );
        const checklistByTrack = {};
        for (const row of checklist) {
            if (!checklistByTrack[row.track]) checklistByTrack[row.track] = {};
            checklistByTrack[row.track][row.item_key] = row.completed;
        }

        // Connections
        const connections=await require('../services/role-connections').list(db,{type:req.user.type,id:userId});

        // Resources
        const [resources] = await db.execute(`
            SELECT * FROM resources
            WHERE audience IN ('all','business') AND status = 'active'
            ORDER BY sort_order ASC LIMIT 4
        `);

        const [[{ openOppsCount }]] = await db.execute("SELECT COUNT(*) AS openOppsCount FROM opportunities WHERE status='published' AND listing_type='opportunity'");
        const [[{ savedCount }]] = await db.execute(
            `SELECT COUNT(DISTINCT s.opportunity_id) AS savedCount
             FROM saved_opportunities s JOIN opportunities o ON o.id = s.opportunity_id
             WHERE s.user_type = 'business' AND s.user_id = ? AND o.listing_type = 'opportunity'`,
            [userId]
        );
        const autoMatches = await require('../services/naics-matching').opportunities(db,req.user.type,userId);
        res.render('business/dashboard', {
            autoMatches,
            openOppsCount,
            savedCount: Number(savedCount) || 0,
            title: 'My Dashboard | EVOGOVCON Business',
            flash: getFlash(req),
            business,
            naicsDetails,
            checklistByTrack,
            connections,
            resources
        });

    } catch (err) {
        console.error('EVOGOVCON [business/dashboard]:', err);
        flash(req, 'error', 'Failed to load dashboard.');
        res.redirect('/login');
    }
});

// ── GET /business/profile ──────────────────────────────────────────────────────
router.get('/profile', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const [rows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [req.user.id]);
        if (!rows.length) return res.redirect('/business/dashboard');

        const business = rows[0];
        business.certifications = safeJson(business.certifications, []);
        business.naics_codes = safeJson(business.naics_codes, []);

        const [documents] = await db.execute('SELECT * FROM capability_documents WHERE owner_type = ? AND owner_id = ?', ['business', req.user.id]);
        res.render('business/profile', {
            capabilityDocument: documents[0],
            title: 'My Profile | EVOGOVCON Business',
            flash: getFlash(req),
            business,
            states: US_STATES,
            stateNames: STATE_NAMES
        });

    } catch (err) {
        console.error('EVOGOVCON [business/profile GET]:', err);
        flash(req, 'error', 'Failed to load profile.');
        res.redirect('/business/dashboard');
    }
});

// ── POST /business/profile ─────────────────────────────────────────────────────
router.post('/profile', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const v = req.body;
        const userId = req.user.id;

        const certifications = Array.isArray(v.certifications) ? v.certifications : (v.certifications ? [v.certifications] : []);
        let naics_codes = [];
        try { naics_codes = JSON.parse(v.naics_codes_json || '[]'); } catch {}

        await db.execute(`
            UPDATE businesses SET
                company_name = ?, contact_name = ?, phone = ?, business_type = ?,
                certifications = ?, sam_registered = ?, naics_codes = ?,
                service_description = ?, city = ?, state = ?, zip = ?, service_radius = ?
            WHERE id = ?
        `, [
            (v.company_name || '').trim(),
            (v.contact_name || '').trim(),
            (v.phone || '').trim(),
            v.entity_type || null,
            JSON.stringify(certifications),
            v.sam_registered || 'no',
            JSON.stringify(naics_codes),
            v.service_description || null,
            (v.city || '').trim(),
            v.state || '',
            (v.zip || '').trim(),
            v.service_radius || 'local',
            userId
        ]);

        // Recalculate profile_pct
        const [bRows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [userId]);
        const pct = calcBusinessPct(bRows[0]);
        await db.execute('UPDATE businesses SET profile_pct = ? WHERE id = ?', [pct, userId]);

        flash(req, 'success', 'Profile updated successfully.');
        res.redirect('/business/profile');

    } catch (err) {
        console.error('EVOGOVCON [business/profile POST]:', err);
        flash(req, 'error', 'Failed to update profile.');
        res.redirect('/business/profile');
    }
});

// ── POST /business/checklist ───────────────────────────────────────────────────
router.post('/checklist', requireType('business'), async (req, res) => {
    const { track, item_key, completed } = req.body;
    const userId = req.user.id;
    const isCompleted = completed === true || completed === 'true' || completed === 1 || completed === '1';

    try {
        const db = getDb();

        if (isCompleted) {
            await db.execute(`
                INSERT INTO checklist_progress (user_type, user_id, track, item_key, completed)
                VALUES ('business', ?, ?, ?, 1)
                ON DUPLICATE KEY UPDATE completed = 1, completed_at = CURRENT_TIMESTAMP
            `, [userId, track, item_key]);
        } else {
            await db.execute(
                `DELETE FROM checklist_progress WHERE user_type='business' AND user_id=? AND track=? AND item_key=?`,
                [userId, track, item_key]
            );
        }

        const TRACK_ITEMS = {
            federal:         ['sam-register','uei-number','naics-identify','cage-code','representations','capability-statement','past-performance','banking'],
            state:           ['state-vendor','hub-lookup','state-certify','local-bid-list','prequalify','bonding','insurance','references'],
            subcontractor:   ['llc-setup','ein-number','insurance-basic','w9-ready','direct-deposit','lien-waiver','payment-terms','references-sub']
        };
        const trackItems = TRACK_ITEMS[track] || [];
        const [completedRows] = await db.execute(
            `SELECT COUNT(*) AS cnt FROM checklist_progress WHERE user_type='business' AND user_id=? AND track=? AND completed=1`,
            [userId, track]
        );
        const completedCount = completedRows[0].cnt;
        const pct = trackItems.length > 0 ? Math.round(completedCount / trackItems.length * 100) : 0;

        const MILESTONES = [25, 50, 100];
        const prevCount = isCompleted ? completedCount - 1 : completedCount + 1;
        const prevPct = trackItems.length > 0 ? Math.round(prevCount / trackItems.length * 100) : 0;

        for (const milestone of MILESTONES) {
            if (prevPct < milestone && pct >= milestone) {
                const [bRows] = await db.execute('SELECT company_name, contact_name, email FROM businesses WHERE id = ?', [userId]);
                if (bRows.length) {
                    const { company_name, contact_name, email } = bRows[0];
                    const milestoneHtml = `
                        <h2 style="color:#1a56db;">${company_name} has hit ${milestone}% on the ${track} checklist!</h2>
                        <p>Hi ${contact_name},</p>
                        <p>Congratulations — your business has completed <strong>${milestone}%</strong> of the <strong>${track.charAt(0).toUpperCase() + track.slice(1)} Contracting</strong> readiness track on EVOGOVCON.</p>
                        ${milestone === 100 ? '<p><strong>Your business is fully ready in this track!</strong> Prime contractors see your completed readiness score when searching for subcontractors.</p>' : '<p>Keep going — each completed item increases your visibility to prime contractors searching in your area.</p>'}
                        <p><a href="${require('../agency.config').baseUrl}/business/dashboard" style="display:inline-block;background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:700;">Continue Checklist</a></p>
                    `;
                    sendEmail({
                        to: email,
                        subject: `EVOGOVCON: ${company_name} hit ${milestone}% on the ${track} checklist!`,
                        html: milestoneHtml,
                        text: `Congratulations! ${company_name} has completed ${milestone}% of the ${track} checklist on EVOGOVCON.`
                    }).catch(e => console.error('EVOGOVCON [business/checklist] milestone email error:', e));
                }
                break;
            }
        }

        res.json({ success: true, pct });

    } catch (err) {
        console.error('EVOGOVCON [business/checklist]:', err);
        res.status(500).json({ success: false, error: 'Server error.' });
    }
});

// ── POST /business/connections/:id ─────────────────────────────────────────────


// ── GET /business/capability-statement ────────────────────────────────────────
router.get('/capability-statement', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const [rows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [req.user.id]);
        if (!rows.length) return res.redirect('/business/dashboard');

        const business = rows[0];
        business.certifications = safeJson(business.certifications, []);
        const naicsCodesArray = safeJson(business.naics_codes, []);
        business.naics_codes = naicsCodesArray;

        let naicsDetails = [];
        if (naicsCodesArray.length) {
            const placeholders = naicsCodesArray.map(() => '?').join(',');
            const [nd] = await db.execute(
                `SELECT * FROM naics_codes WHERE code IN (${placeholders})`,
                naicsCodesArray
            );
            naicsDetails = nd;
        }

        res.setHeader('X-Page-For-Print', 'true');
        res.render('business/capability-statement', {
            title: `${business.company_name} — Capability Statement`,
            flash: getFlash(req),
            business,
            naicsDetails
        });

    } catch (err) {
        console.error('EVOGOVCON [business/capability-statement GET]:', err);
        flash(req, 'error', 'Failed to generate capability statement.');
        res.redirect('/business/dashboard');
    }
});

// ── POST /business/capability-statement/generate ──────────────────────────────
router.post('/capability-statement/generate', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        await db.execute(
            'UPDATE businesses SET capability_statement_generated_at = NOW() WHERE id = ?',
            [req.user.id]
        );
        res.redirect('/business/capability-statement');
    } catch (err) {
        console.error('EVOGOVCON [business/capability-statement/generate]:', err);
        flash(req, 'error', 'Failed to generate capability statement.');
        res.redirect('/business/dashboard');
    }
});

// ── GET /business/faq ──────────────────────────────────────────────────────────
router.get('/faq', async (req, res, next) => {
    try {
        res.render('business/faq', {
            title: 'FAQ | EVOGOVCON Business',
            flash: getFlash(req),
            faqs: await require('../services/faqs').list(getDb(),'business')
        });
    }catch(err){next(err);}
});

// ── POST /business/profile/section ────────────────────────────────────────────
router.post('/profile/section', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const userId = req.user.id;
        const section = req.body.section;

        const updates = {};

        switch (section) {
            case 'basic':
                if (req.body.company_name !== undefined) updates.company_name = (req.body.company_name || '').trim();
                if (req.body.contact_name !== undefined) updates.contact_name = (req.body.contact_name || '').trim();
                if (req.body.phone        !== undefined) updates.phone        = (req.body.phone        || '').trim();
                break;
            case 'business':
                if (req.body.business_type !== undefined) updates.business_type = req.body.business_type || null;
                if (req.body.service_description !== undefined) updates.service_description = req.body.service_description || null;
                break;
            case 'certifications': {
                const certs = Array.isArray(req.body.certifications)
                    ? req.body.certifications
                    : (req.body.certifications ? [req.body.certifications] : []);
                updates.certifications = JSON.stringify(certs);
                break;
            }
            case 'vendor':
                if (req.body.sam_registered !== undefined) updates.sam_registered = req.body.sam_registered || 'no';
                if (req.body.sam_uei        !== undefined) updates.sam_uei        = (req.body.sam_uei || '').trim();
                break;
            case 'naics': {
                const naics = safeJson(req.body.naics_codes_json, []);
                updates.naics_codes = JSON.stringify(naics);
                break;
            }
            case 'location':
                if (req.body.city          !== undefined) updates.city          = (req.body.city   || '').trim();
                if (req.body.state         !== undefined) updates.state         = req.body.state    || '';
                if (req.body.zip           !== undefined) updates.zip           = (req.body.zip     || '').trim();
                if (req.body.service_radius !== undefined) updates.service_radius = req.body.service_radius || 'local';
                break;
        }

        if (Object.keys(updates).length) {
            const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
            await db.execute(`UPDATE businesses SET ${setClauses} WHERE id = ?`, [...Object.values(updates), userId]);
        }

        const [bRows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [userId]);
        const pct = calcBusinessPct(bRows[0]);
        await db.execute('UPDATE businesses SET profile_pct = ? WHERE id = ?', [pct, userId]);

        const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
        if (wantsJson) return res.json({ success: true, pct });
        flash(req, 'success', 'Section saved.');
        res.redirect('/business/profile/edit');

    } catch (err) {
        console.error('EVOGOVCON [business/profile/section]:', err);
        const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
        if (wantsJson) return res.status(500).json({ success: false, error: 'Server error.' });
        flash(req, 'error', 'Failed to save section.');
        res.redirect('/business/profile/edit');
    }
});

// ── GET /business/login ────────────────────────────────────────────────────────
router.get('/login', (req, res) => res.redirect('/login'));

// ── GET /business/profile/edit ─────────────────────────────────────────────────
router.get('/profile/edit', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const [rows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [req.user.id]);
        if (!rows.length) return res.redirect('/business/dashboard');

        const business = rows[0];
        business.certifications = safeJson(business.certifications, []);
        business.naics_codes = safeJson(business.naics_codes, []);

        const [documents] = await db.execute('SELECT * FROM capability_documents WHERE owner_type = ? AND owner_id = ?', ['business', req.user.id]);
        res.render('business/profile', {
            capabilityDocument: documents[0],
            title: 'Edit Profile | EVOGOVCON Business',
            flash: getFlash(req),
            business,
            states: US_STATES,
            stateNames: STATE_NAMES
        });

    } catch (err) {
        console.error('EVOGOVCON [business/profile/edit GET]:', err);
        flash(req, 'error', 'Failed to load profile.');
        res.redirect('/business/dashboard');
    }
});

// ── POST /business/profile/update ─────────────────────────────────────────────
router.post('/profile/update', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const v = req.body;
        const userId = req.user.id;

        const certifications = Array.isArray(v.certifications) ? v.certifications : (v.certifications ? [v.certifications] : []);
        let naics_codes = [];
        try { naics_codes = JSON.parse(v.naics_codes_json || '[]'); } catch {}

        await db.execute(`
            UPDATE businesses SET
                company_name = ?, contact_name = ?, phone = ?, business_type = ?,
                certifications = ?, sam_registered = ?, naics_codes = ?,
                service_description = ?, city = ?, state = ?, zip = ?, service_radius = ?
            WHERE id = ?
        `, [
            (v.company_name || '').trim(),
            (v.contact_name || '').trim(),
            (v.phone || '').trim(),
            v.entity_type || null,
            JSON.stringify(certifications),
            v.sam_registered || 'no',
            JSON.stringify(naics_codes),
            v.service_description || null,
            (v.city || '').trim(),
            v.state || '',
            (v.zip || '').trim(),
            v.service_radius || 'local',
            userId
        ]);

        const [bRows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [userId]);
        const pct = calcBusinessPct(bRows[0]);
        await db.execute('UPDATE businesses SET profile_pct = ? WHERE id = ?', [pct, userId]);

        flash(req, 'success', 'Profile updated successfully.');
        res.redirect('/business/profile/edit');

    } catch (err) {
        console.error('EVOGOVCON [business/profile/update POST]:', err);
        flash(req, 'error', 'Failed to update profile.');
        res.redirect('/business/profile/edit');
    }
});

// ── GET /business/readiness ────────────────────────────────────────────────────
router.get('/readiness', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const crypto = require('crypto');
        if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
        const [bRows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [req.user.id]);
        if (!bRows.length) return res.redirect('/business/dashboard');

        const business = bRows[0];
        business.certifications = safeJson(business.certifications, []);
        business.naics_codes = safeJson(business.naics_codes, []);

        const [documents] = await db.execute(
            'SELECT id, original_name, size_bytes, created_at FROM capability_documents WHERE owner_type = ? AND owner_id = ?',
            ['business', req.user.id]
        );
        const [progressRows] = await db.execute(
            `SELECT track, item_key FROM checklist_progress WHERE user_type='business' AND user_id=? AND completed=1`,
            [req.user.id]
        );
        const checklistByTrack = { federal: [], state: [], subcontractor: [] };
        for (const row of progressRows) {
            if (checklistByTrack[row.track]) checklistByTrack[row.track].push(row.item_key);
        }

        const readinessService = require('../services/business-readiness');
        const readiness = readinessService.evaluateReadiness(business, documents.length > 0, checklistByTrack);

        res.render('business/readiness', {
            title: 'GovCon Readiness Center | EVOGOVCON Business',
            flash: getFlash(req),
            csrfToken: req.session.csrfToken,
            business,
            capabilityDocument: documents[0] || null,
            readiness,
            samPrepSteps: readinessService.SAM_PREP_STEPS,
            capabilitySections: readinessService.CAPABILITY_SECTIONS,
            certificationGuides: readinessService.CERTIFICATION_GUIDES,
            subcontractorDocs: readinessService.SUBCONTRACTOR_DOCS
        });
    } catch (err) {
        console.error('EVOGOVCON [business/readiness GET]:', err);
        flash(req, 'error', 'Failed to load GovCon Readiness Center.');
        res.redirect('/business/dashboard');
    }
});

// ── POST /business/readiness/sam ───────────────────────────────────────────────
router.post('/readiness/sam', requireType('business'), async (req, res) => {
    try {
        if (typeof req.body?._csrf !== 'string' || req.body._csrf !== req.session.csrfToken) {
            return res.status(403).send('Please refresh the page and try again.');
        }
        const db = getDb();
        const samRegistered = ['yes', 'no', 'needs_help'].includes(req.body.sam_registered) ? req.body.sam_registered : 'no';
        const samUei = (req.body.sam_uei || '').trim().toUpperCase().slice(0, 50);

        if (samUei && !/^[A-Z0-9-]{6,50}$/.test(samUei)) {
            flash(req, 'error', 'Enter a valid SAM.gov UEI (alphanumeric, at least 6 characters).');
            return res.redirect('/business/readiness#sam-prep');
        }

        await db.execute(
            'UPDATE businesses SET sam_registered = ?, sam_uei = ? WHERE id = ?',
            [samRegistered, samUei || null, req.user.id]
        );
        const [bRows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [req.user.id]);
        if (bRows.length) {
            const pct = calcBusinessPct(bRows[0]);
            await db.execute('UPDATE businesses SET profile_pct = ? WHERE id = ?', [pct, req.user.id]);
        }

        flash(req, 'success', 'SAM.gov registration details updated.');
        res.redirect('/business/readiness#sam-prep');
    } catch (err) {
        console.error('EVOGOVCON [business/readiness/sam POST]:', err);
        flash(req, 'error', 'Failed to update SAM.gov details.');
        res.redirect('/business/readiness#sam-prep');
    }
});

// ── GET /business/checklist ────────────────────────────────────────────────────
router.get('/checklist', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const [bRows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [req.user.id]);
        const business = bRows[0] || {};
        business.certifications = safeJson(business.certifications, []);

        const [progressRows] = await db.execute(
            `SELECT track, item_key FROM checklist_progress WHERE user_type='business' AND user_id=? AND completed=1`,
            [req.user.id]
        );
        const checklistByTrack = { federal: [], state: [], subcontractor: [] };
        for (const row of progressRows) {
            if (checklistByTrack[row.track]) checklistByTrack[row.track].push(row.item_key);
        }

        res.render('business/checklist', {
            title: 'Vendor Readiness Checklist | EVOGOVCON Business',
            flash: getFlash(req),
            business,
            checklistByTrack
        });

    } catch (err) {
        console.error('EVOGOVCON [business/checklist GET]:', err);
        flash(req, 'error', 'Failed to load checklist.');
        res.redirect('/business/dashboard');
    }
});

// ── GET /business/connections ──────────────────────────────────────────────────



const pf = require('./portalFeatures');

router.get('/search', requireType('business'), (req, res) => pf.renderOpportunitiesSearch(req, res, 'business', '/business'));
router.get('/saved', requireType('business'), (req, res) => pf.renderSavedOpportunities(req, res, 'business', '/business'));
router.post('/saved/toggle', requireType('business'), (req, res) => pf.toggleSavedOpportunity(req, res, 'business', '/business'));
router.get('/applications', requireType('business'), (req, res) => pf.renderApplicationsList(req, res, 'business', '/business'));
router.post('/applications/apply', requireType('business'), (req, res) => pf.submitApplication(req, res, 'business', '/business'));
router.get('/messages', requireType('business'), (req, res) => pf.renderMessages(req, res, 'business', '/business'));
router.post('/messages/send', requireType('business'), (req, res) => pf.sendMessage(req, res, 'business', '/business'));
router.get('/settings', requireType('business'), (req, res) => pf.renderSettings(req, res, '/business'));
router.post('/settings/password', requireType('business'), (req, res) => pf.updatePassword(req, res, 'businesses', '/business'));
router.get('/resources', requireType('business'), async (req, res) => {
    try {
        const db = getDb();
        const [resources] = await db.execute("SELECT * FROM resources WHERE audience IN ('all','business') AND status='active' ORDER BY sort_order ASC");
        res.render('labor/resources', { title: 'Resources | EVOGOVCON Business', flash: getFlash(req), resources });
    } catch (err) {
        res.redirect('/business/dashboard');
    }
});

module.exports = router;
