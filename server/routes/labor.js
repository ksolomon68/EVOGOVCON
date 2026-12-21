'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const path = require('path');
const multer = require('multer');
const { getDb } = require('../database');
const { requireType, signToken, setAuthCookie } = require('../middleware/auth');
const { sendEmail, esc } = require('../config/email');
const { regLimiter } = require('../middleware/rateLimit');
const capabilityParser = require('../services/capability-parser');
const matching = require('../services/naics-matching');
const router = express.Router();

// ── Comprehensive Federal & State Labor NAICS Map ────────────────────────────
const NAICS_MAP = {
    // Sector 23 & 51 — Broadband, Telecom & Low-Voltage Infrastructure
    'fiber-broadband':       ['237130', '517111', '517311'],
    'telecom_fiber':         ['237130', '517111', '517311'],
    'cell-site-tech':        ['517112', '517210', '237130', '238210'],
    'structured-cabling':    ['238210', '517410', '561621'],

    // Sector 23 — Heavy Civil, Utility & Specialty Trade Construction
    'electrical':            ['238210', '237130'],
    'civil-construction':    ['237310', '237990', '541370'],
    'civil_construction':    ['237310', '237990', '541370'],
    'underground-utilities': ['237110', '237120', '237130'],
    'underground_utilities': ['237110', '237120', '237130'],
    'concrete-cement':       ['238110', '238140', '237310'],
    'concrete_masonry':      ['238110', '238140', '237310'],
    'equipment-operation':   ['238910', '237310', '237990'],
    'equipment_operation':   ['238910', '237310', '237990'],
    'plumbing-hvac':         ['238220', '237110'],
    'plumbing':              ['238220', '237110'],
    'hvac-mechanical':       ['238220', '238290'],
    'hvac_mechanical':       ['238220', '238290'],
    'carpentry-framing':     ['238130', '238310', '238350', '238330', '238170'],
    'carpentry_framing':     ['238130', '238310', '238350', '238330', '238170'],
    'roofing':               ['238160', '238170'],
    'painting-finishing':    ['238320', '238150'],
    'painting_finishing':    ['238320', '238150'],
    'construction-general':  ['236220', '236210', '236116', '236118', '238130', '238910', '238990'],
    'general_labor':         ['238990', '236220', '561320'],

    // Sector 33 & 81 — Structural Welding, Fabrication & Industrial Repair
    'welding-fabrication':   ['238120', '332312', '332313', '332322', '811310'],

    // Sector 48 — CDL Freight, Dump Trucking & Highway Support
    'cdl-trucking':          ['484110', '484121', '484122', '484220', '484230', '488490'],

    // Sector 54 — Cloud, Network Engineering, IT & Technical Services
    'cloud-network-infra':   ['541512', '541513', '517210', '541330'],
    'it_network':            ['541512', '541513', '238210'],
    'it-support':            ['541511', '541512', '541519', '811212', '811210'],

    // Sector 56 — Environmental Remediation, Grounds, Facilities & Staffing
    'environmental':         ['562910', '541620', '562112'],
    'landscaping':           ['561730', '238910'],
    'facilities-maintenance':['561210', '561720', '561612'],
    'admin-clerical':        ['561110', '561320', '238990'],
    'other':                 [],
};

async function syncWorkerNaicsMatches(db, workerId, tradeCategory) {
    if (!workerId) return;
    const codes = NAICS_MAP[tradeCategory] || [];
    await db.execute('DELETE FROM worker_matches WHERE worker_id = ?', [workerId]);
    for (const code of codes) {
        const [nc] = await db.execute('SELECT code FROM naics_codes WHERE code = ?', [code]);
        if (nc.length) {
            await db.execute(
                'INSERT IGNORE INTO worker_matches (worker_id, naics_code) VALUES (?,?)',
                [workerId, code]
            );
        }
    }
}

// ── US States ─────────────────────────────────────────────────────────────────
const US_STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'];
const STATE_NAMES = { AL:'Alabama',AK:'Alaska',AZ:'Arizona',AR:'Arkansas',CA:'California',CO:'Colorado',CT:'Connecticut',DE:'Delaware',FL:'Florida',GA:'Georgia',HI:'Hawaii',ID:'Idaho',IL:'Illinois',IN:'Indiana',IA:'Iowa',KS:'Kansas',KY:'Kentucky',LA:'Louisiana',ME:'Maine',MD:'Maryland',MA:'Massachusetts',MI:'Michigan',MN:'Minnesota',MS:'Mississippi',MO:'Missouri',MT:'Montana',NE:'Nebraska',NV:'Nevada',NH:'New Hampshire',NJ:'New Jersey',NM:'New Mexico',NY:'New York',NC:'North Carolina',ND:'North Dakota',OH:'Ohio',OK:'Oklahoma',OR:'Oregon',PA:'Pennsylvania',RI:'Rhode Island',SC:'South Carolina',SD:'South Dakota',TN:'Tennessee',TX:'Texas',UT:'Utah',VT:'Vermont',VA:'Virginia',WA:'Washington',WV:'West Virginia',WI:'Wisconsin',WY:'Wyoming',DC:'District of Columbia' };

// ── Profile Completion Calculator ─────────────────────────────────────────────
function calcWorkerPct(w, hasDoc = false) {
    return capabilityParser.evaluateWorkerCompletion(w, hasDoc).pct;
}

// ── Multer Upload ─────────────────────────────────────────────────────────────
const parseResume = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req,file,cb)=>['.pdf','.doc','.docx'].includes(path.extname(file.originalname).toLowerCase())
        ? cb(null,true) : cb(new Error('Only PDF and Word documents are allowed.'))
});
const uploadResume = { single: field => (req,res,next) => {
    parseResume.single(field)(req,res,err=>{
        if(err || !req.file)return next(err);
        req.file.filename=`resume_${require('crypto').randomUUID()}${path.extname(req.file.originalname).toLowerCase()}`;
        require('../services/file-storage').put('resumes',req.file.filename,req.file.buffer)
            .then(()=>next()).catch(next);
    });
}};

// ── Helpers ───────────────────────────────────────────────────────────────────
function flash(req, type, message) {
    req.session.flash = { type, message };
}

function getFlash(req) {
    const f = req.session.flash || req.res?.locals?.flash || null;
    delete req.session.flash;
    return f;
}

function validateEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// ── GET /labor ─────────────────────────────────────────────────────────────────
router.get('/', (req, res) => {
    res.render('labor/index', {
        title: 'Labor Portal | EVOGOVCON',
        flash: getFlash(req)
    });
});

// ── GET /labor/register ────────────────────────────────────────────────────────
router.get('/register', (req, res) => {
    const step = parseInt(req.query.step) || 1;
    if (req.query.trade && NAICS_MAP[req.query.trade] !== undefined) {
        req.session.laborReg = {
            ...(req.session.laborReg || {}),
            trade_category: req.query.trade
        };
    }
    res.render('labor/register', {
        title: 'Register | EVOGOVCON Labor',
        flash: getFlash(req),
        states: US_STATES,
        stateNames: STATE_NAMES,
        step,
        errors: [],
        values: req.session.laborReg || {}
    });
});

// ── POST /labor/register ───────────────────────────────────────────────────────
router.post('/register', regLimiter, (req, res, next) => {
    uploadResume.single('resume')(req, res, (err) => {
        if (err instanceof multer.MulterError || err) req.fileError = err.message || 'File upload error.';
        next();
    });
}, async (req, res) => {
    const v    = req.body;
    const step = parseInt(v.step) || 1;
    const errors = [];

    // ── Step 1: Personal Info ──────────────────────────────────────────────────
    if (step === 1) {
        const full_name  = (v.full_name || '').trim();
        const email      = (v.email || '').trim().toLowerCase();
        const phone      = (v.phone || '').trim();
        const password   = v.password || '';
        const confirm_pw = v.confirm_password || '';

        if (!full_name)  errors.push('Full name is required.');
        if (!email)      errors.push('Email address is required.');
        else if (!validateEmail(email)) errors.push('Please enter a valid email address.');
        if (!phone)      errors.push('Phone number is required.');
        if (!password)   errors.push('Password is required.');
        else if (password.length < 8) errors.push('Password must be at least 8 characters.');
        if (password !== confirm_pw)   errors.push('Passwords do not match.');

        if (errors.length) {
            return res.render('labor/register', {
                title: 'Register | EVOGOVCON Labor',
                flash: null, states: US_STATES, stateNames: STATE_NAMES,
                step: 1, errors, values: { ...(req.session.laborReg || {}), ...v }
            });
        }
        // Never keep the plaintext password in the session: hash it now and
        // use the hash when the account is created on step 3.
        const password_hash = await bcrypt.hash(password, 12);
        const { password: _legacyPlaintext, ...prev } = req.session.laborReg || {};
        req.session.laborReg = { ...prev, full_name, email, phone, password_hash };
        return res.redirect('/labor/register?step=2');
    }

    // ── Step 2: Trade & Skills ─────────────────────────────────────────────────
    if (step === 2) {
        const trade_category = (v.trade_category || '').trim();
        if (!trade_category) errors.push('Trade category is required.');

        if (errors.length) {
            return res.render('labor/register', {
                title: 'Register | EVOGOVCON Labor',
                flash: null, states: US_STATES, stateNames: STATE_NAMES,
                step: 2, errors, values: { ...(req.session.laborReg || {}), ...v }
            });
        }
        let skills = [];
        try { skills = JSON.parse(v.skills_json || '[]'); } catch {}
        const certifications = Array.isArray(v.certifications) ? v.certifications : (v.certifications ? [v.certifications] : []);
        req.session.laborReg = {
            ...(req.session.laborReg || {}),
            trade_category,
            skills_json: JSON.stringify(skills),
            certifications,
            years_experience: v.years_experience || '0'
        };
        return res.redirect('/labor/register?step=3');
    }

    // ── Step 3: Location & Final Submit ───────────────────────────────────────
    const saved = req.session.laborReg || {};
    const full_name      = saved.full_name || '';
    const email          = saved.email || '';
    const phone          = saved.phone || '';
    const password_hash  = saved.password_hash || '';
    const trade_category = saved.trade_category || '';
    const city           = (v.city || '').trim();
    const state          = (v.state || '').trim();
    const zip            = (v.zip || '').trim();

    if (!full_name || !email || !phone || !password_hash) errors.push('Session expired — please start your registration over.');
    if (!trade_category) errors.push('Trade category missing — please go back to Step 2.');
    if (!city)           errors.push('City is required.');
    if (!state)          errors.push('State is required.');
    if (!zip)            errors.push('ZIP code is required.');
    if (req.fileError)   errors.push(req.fileError);

    if (errors.length) {
        return res.render('labor/register', {
            title: 'Register | EVOGOVCON Labor',
            flash: null, states: US_STATES, stateNames: STATE_NAMES,
            step: 3, errors, values: { ...saved, ...v }
        });
    }

    try {
        const db = getDb();

        const [existing] = await db.execute('SELECT id FROM workers WHERE email = ?', [email]);
        if (existing.length) {
            return res.render('labor/register', {
                title: 'Register | EVOGOVCON Labor',
                flash: null, states: US_STATES, stateNames: STATE_NAMES,
                errors: ['An account with that email already exists.'],
                step: 1, values: saved
            });
        }

        let skills = [];
        try { skills = JSON.parse(saved.skills_json || '[]'); } catch {}
        const certifications = Array.isArray(saved.certifications) ? saved.certifications : (saved.certifications ? [saved.certifications] : []);
        const resume_path = req.file ? req.file.filename : null;

        const [result] = await db.execute(`
            INSERT INTO workers
                (full_name, email, password_hash, phone, trade_category, skills, certifications,
                 years_experience, sam_registered, business_entity, city, state, zip,
                 travel_willingness, experience_summary, resume_path, profile_pct)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `, [
            full_name, email, password_hash, phone, trade_category,
            JSON.stringify(skills),
            JSON.stringify(certifications),
            parseInt(saved.years_experience) || 0,
            v.sam_registered || 'no',
            v.entity_type || 'none',
            city, state, zip,
            v.travel_willingness || 'local',
            v.experience_summary || null,
            resume_path,
            0
        ]);

        const workerId = result.insertId;

        // NAICS auto-match
        await syncWorkerNaicsMatches(db, workerId, trade_category);

        // Calculate and update profile_pct
        const [wRows] = await db.execute('SELECT * FROM workers WHERE id = ?', [workerId]);
        const pct = calcWorkerPct(wRows[0]);
        await db.execute('UPDATE workers SET profile_pct = ? WHERE id = ?', [pct, workerId]);

        // Send confirmation email (non-blocking)
        const confirmHtml = `
            <h2 style="color:#1a56db;">Welcome to EVOGOVCON, ${esc(full_name)}!</h2>
            <p>Your labor profile has been created and is now visible to approved prime contractors on the platform.</p>
            <h3 style="color:#374151;">Here's what happens next:</h3>
            <ol>
                <li><strong>Complete the Vendor Readiness Checklist</strong> — This boosts your profile ranking and walks you through SAM.gov registration, business entity setup, and key certifications.</li>
                <li><strong>Prime contractors will find you</strong> — When a prime sends a connection request, you'll receive an email and can accept or decline from your dashboard.</li>
                <li><strong>Build your certifications</strong> — Workers with at least one set-aside certification (8(a), SDVOSB, HUBZone, WOSB) receive significantly more connection requests.</li>
            </ol>
            <p><a href="${require('../agency.config').baseUrl}/labor/dashboard" style="display:inline-block;background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:700;">Go to My Dashboard</a></p>
            <p style="color:#6b7280;font-size:13px;">Questions? Reply to this email or visit our FAQ at <a href="${require('../agency.config').baseUrl}/labor/faq" style="color:#1a56db;">our FAQ</a></p>
        `;
        sendEmail({
            to: email,
            subject: 'Welcome to EVOGOVCON — here\'s what happens next',
            html: confirmHtml,
            text: `Welcome to EVOGOVCON, ${full_name}!\n\nYour labor profile is live. Log in at: ${require('../agency.config').baseUrl}/labor/dashboard\n\nNext steps:\n1. Complete the Vendor Readiness Checklist\n2. Watch for prime contractor connection requests\n3. Add certifications to improve visibility`
        }).catch(e => console.error('EVOGOVCON [labor/register] email error:', e));

        // Internal admin notification (non-blocking)
        const adminEmail = process.env.ADMIN_EMAIL || 'admin@evoconnect.evobrand.net';
        sendEmail({
            to: adminEmail,
            subject: `EVOGOVCON: New labor signup — ${full_name}`,
            html: `
                <h2>New Labor Signup</h2>
                <table style="border-collapse:collapse;width:100%;">
                    <tr><td style="padding:8px;font-weight:700;">Name</td><td style="padding:8px;">${esc(full_name)}</td></tr>
                    <tr style="background:#f9fafb;"><td style="padding:8px;font-weight:700;">Email</td><td style="padding:8px;">${esc(email)}</td></tr>
                    <tr><td style="padding:8px;font-weight:700;">Phone</td><td style="padding:8px;">${esc(phone)}</td></tr>
                    <tr style="background:#f9fafb;"><td style="padding:8px;font-weight:700;">Trade</td><td style="padding:8px;">${esc(trade_category)}</td></tr>
                    <tr><td style="padding:8px;font-weight:700;">Location</td><td style="padding:8px;">${esc(city)}, ${esc(state)} ${esc(zip)}</td></tr>
                </table>
                <p><a href="${require('../agency.config').baseUrl}/admin/dashboard" style="display:inline-block;background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:700;">View in Admin Dashboard</a></p>
            `,
            text: `New labor signup:\nName: ${full_name}\nEmail: ${email}\nPhone: ${phone}\nTrade: ${trade_category}\nLocation: ${city}, ${state} ${zip}\n\nView at: ${require('../agency.config').baseUrl}/admin/dashboard`
        }).catch(e => console.error('EVOGOVCON [labor/register] admin notification email error:', e));

        // Clear registration session
        delete req.session.laborReg;

        // Sign in
        const token = signToken({ id: workerId, email, type: 'worker', name: full_name });
        setAuthCookie(res, token);
        await require('../partners/store').attribute(req, 'worker', workerId, email);

        flash(req, 'success', 'Welcome to EVOGOVCON! Your profile is live — start with the checklist below.');
        res.redirect('/labor/dashboard');

    } catch (err) {
        console.error('EVOGOVCON [labor/register]:', err);
        const saved = req.session.laborReg || {};
        res.render('labor/register', {
            title: 'Register | EVOGOVCON Labor',
            flash: null, states: US_STATES, stateNames: STATE_NAMES,
            errors: ['A server error occurred. Please try again.'],
            step: 3, values: { ...saved, ...v }
        });
    }
});

// ── GET /labor/dashboard ───────────────────────────────────────────────────────
router.get('/dashboard', requireType('worker'), async (req, res) => {
    try {
        const db = getDb();
        const userId = req.user.id;

        const [wRows] = await db.execute('SELECT * FROM workers WHERE id = ?', [userId]);
        if (!wRows.length) {
            flash(req, 'error', 'Worker profile not found.');
            return res.redirect('/login');
        }
        const worker = wRows[0];
        worker.skills = safeJson(worker.skills, []);
        worker.certifications = safeJson(worker.certifications, []);

        // NAICS matches (auto-sync if empty for worker's trade_category)
        let [matches] = await db.execute(`
            SELECT wm.naics_code, nc.description, nc.avg_contract_size, nc.set_aside_eligible
            FROM worker_matches wm
            JOIN naics_codes nc ON wm.naics_code = nc.code
            WHERE wm.worker_id = ?
        `, [userId]);

        if (!matches.length && worker.trade_category && (NAICS_MAP[worker.trade_category] || []).length) {
            await syncWorkerNaicsMatches(db, userId, worker.trade_category);
            [matches] = await db.execute(`
                SELECT wm.naics_code, nc.description, nc.avg_contract_size, nc.set_aside_eligible
                FROM worker_matches wm
                JOIN naics_codes nc ON wm.naics_code = nc.code
                WHERE wm.worker_id = ?
            `, [userId]);
        }

        // Checklist progress (all tracks)
        const [checklist] = await db.execute(
            `SELECT track, item_key, completed FROM checklist_progress WHERE user_type='worker' AND user_id = ?`,
            [userId]
        );

        // Group checklist by track
        const checklistByTrack = {};
        for (const row of checklist) {
            if (!checklistByTrack[row.track]) checklistByTrack[row.track] = {};
            checklistByTrack[row.track][row.item_key] = row.completed;
        }

        // Connection requests from primes
        const connections=await require('../services/role-connections').list(db,{type:req.user.type,id:userId});

        // Resources
        const [resources] = await db.execute(`
            SELECT * FROM resources
            WHERE audience IN ('all','worker') AND status = 'active'
            ORDER BY sort_order ASC LIMIT 4
        `);

        const autoMatches = await require('../services/naics-matching').opportunities(db,req.user.type,userId);
        res.render('labor/dashboard', {
            autoMatches,
            title: 'My Dashboard | EVOGOVCON Labor',
            flash: getFlash(req),
            worker,
            matches,
            checklistByTrack,
            connections,
            resources
        });

    } catch (err) {
        console.error('EVOGOVCON [labor/dashboard]:', err);
        flash(req, 'error', 'Failed to load dashboard.');
        res.redirect('/login');
    }
});

// ── GET /labor/profile ─────────────────────────────────────────────────────────
async function renderLaborProfilePage(req, res, pageTitle) {
    const db = getDb();
    const [rows] = await db.execute('SELECT * FROM workers WHERE id = ?', [req.user.id]);
    if (!rows.length) return res.redirect('/labor/dashboard');

    const completion = await capabilityParser.refreshProfileCompletion(db, 'worker', req.user.id);
    const worker = rows[0];
    worker.profile_pct = completion.pct;
    worker.skills = safeJson(worker.skills, []);
    worker.certifications = safeJson(worker.certifications, []);

    const [documents] = await db.execute('SELECT * FROM capability_documents WHERE owner_type = ? AND owner_id = ?', ['worker', req.user.id]);
    const matchResult = await matching.opportunities(db, 'worker', req.user.id);
    const [naicsDirectory] = await db.execute('SELECT code, description FROM naics_codes ORDER BY code');

    return res.render('labor/profile', {
        title: pageTitle,
        flash: getFlash(req),
        worker,
        capabilityDocument: documents[0] || null,
        completion,
        matchResult,
        naicsDirectory,
        states: US_STATES,
        stateNames: STATE_NAMES
    });
}

router.get('/profile', requireType('worker'), async (req, res) => {
    try {
        await renderLaborProfilePage(req, res, 'My Profile | EVOGOVCON Labor');
    } catch (err) {
        console.error('EVOGOVCON [labor/profile GET]:', err);
        flash(req, 'error', 'Failed to load profile.');
        res.redirect('/labor/dashboard');
    }
});

// ── POST /labor/profile ────────────────────────────────────────────────────────
router.post('/profile', requireType('worker'), async (req, res) => {
    try {
        const db = getDb();
        const v = req.body;
        const userId = req.user.id;

        let skills = [];
        try { skills = JSON.parse(v.skills_json || '[]'); } catch {}
        const certifications = Array.isArray(v.certifications) ? v.certifications : (v.certifications ? [v.certifications] : []);

        await db.execute(`
            UPDATE workers SET
                full_name = ?, phone = ?, trade_category = ?,
                skills = ?, certifications = ?, years_experience = ?,
                sam_registered = ?, business_entity = ?,
                city = ?, state = ?, zip = ?,
                travel_willingness = ?, experience_summary = ?
            WHERE id = ?
        `, [
            (v.full_name || '').trim(),
            (v.phone || '').trim(),
            v.trade_category || '',
            JSON.stringify(skills),
            JSON.stringify(certifications),
            parseInt(v.years_experience) || 0,
            v.sam_registered || 'no',
            v.business_entity || 'none',
            (v.city || '').trim(),
            v.state || '',
            (v.zip || '').trim(),
            v.travel_willingness || 'local',
            v.experience_summary || null,
            userId
        ]);

        if (v.trade_category) {
            await syncWorkerNaicsMatches(db, userId, v.trade_category);
        }

        // Recalculate profile_pct
        await capabilityParser.refreshProfileCompletion(db, 'worker', userId);

        flash(req, 'success', 'Profile updated successfully.');
        res.redirect('/labor/profile');

    } catch (err) {
        console.error('EVOGOVCON [labor/profile POST]:', err);
        flash(req, 'error', 'Failed to update profile.');
        res.redirect('/labor/profile');
    }
});

// ── POST /labor/checklist ──────────────────────────────────────────────────────
router.post('/checklist', requireType('worker'), async (req, res) => {
    const { track, item_key, completed } = req.body;
    const userId = req.user.id;
    const isCompleted = completed === true || completed === 'true' || completed === 1 || completed === '1';

    try {
        const db = getDb();

        if (isCompleted) {
            await db.execute(`
                INSERT INTO checklist_progress (user_type, user_id, track, item_key, completed)
                VALUES ('worker', ?, ?, ?, 1)
                ON DUPLICATE KEY UPDATE completed = 1, completed_at = CURRENT_TIMESTAMP
            `, [userId, track, item_key]);
        } else {
            await db.execute(
                `DELETE FROM checklist_progress WHERE user_type='worker' AND user_id=? AND track=? AND item_key=?`,
                [userId, track, item_key]
            );
        }

        // Count completion for the track — use a known item set per track
        const TRACK_ITEMS = {
            federal:         ['sam-register','uei-number','naics-identify','cage-code','representations','capability-statement','past-performance','banking'],
            state:           ['state-vendor','hub-lookup','state-certify','local-bid-list','prequalify','bonding','insurance','references'],
            subcontractor:   ['llc-setup','ein-number','insurance-basic','w9-ready','direct-deposit','lien-waiver','payment-terms','references-sub']
        };
        const trackItems = TRACK_ITEMS[track] || [];
        const [completedRows] = await db.execute(
            `SELECT COUNT(*) AS cnt FROM checklist_progress WHERE user_type='worker' AND user_id=? AND track=? AND completed=1`,
            [userId, track]
        );
        const completedCount = completedRows[0].cnt;
        const pct = trackItems.length > 0 ? Math.round(completedCount / trackItems.length * 100) : 0;

        // Check milestones and send email if just crossed
        const MILESTONES = [25, 50, 100];
        const prevCount = isCompleted ? completedCount - 1 : completedCount + 1;
        const prevPct = trackItems.length > 0 ? Math.round(prevCount / trackItems.length * 100) : 0;

        for (const milestone of MILESTONES) {
            if (prevPct < milestone && pct >= milestone) {
                const [wRows] = await db.execute('SELECT full_name, email FROM workers WHERE id = ?', [userId]);
                if (wRows.length) {
                    const { full_name, email } = wRows[0];
                    const milestoneHtml = `
                        <h2 style="color:#1a56db;">You've hit ${milestone}% on the ${esc(track)} checklist!</h2>
                        <p>Hi ${esc(full_name)},</p>
                        <p>Congratulations — you've completed <strong>${milestone}%</strong> of the <strong>${track.charAt(0).toUpperCase() + track.slice(1)} Contracting</strong> readiness track on EVOGOVCON.</p>
                        ${milestone === 100 ? '<p><strong>You\'re fully ready in this track!</strong> Prime contractors who search for workers in your trade will see your completed readiness score.</p>' : '<p>Keep going — each completed item increases your visibility to prime contractors.</p>'}
                        <p><a href="${require('../agency.config').baseUrl}/labor/dashboard" style="display:inline-block;background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:700;">Continue Checklist</a></p>
                    `;
                    sendEmail({
                        to: email,
                        subject: `EVOGOVCON: You've hit ${milestone}% on the ${track} checklist!`,
                        html: milestoneHtml,
                        text: `Congratulations! You've completed ${milestone}% of the ${track} checklist on EVOGOVCON. Log in to keep going: ${require('../agency.config').baseUrl}/labor/dashboard`
                    }).catch(e => console.error('EVOGOVCON [labor/checklist] milestone email error:', e));
                }
                break;
            }
        }

        res.json({ success: true, pct });

    } catch (err) {
        console.error('EVOGOVCON [labor/checklist]:', err);
        res.status(500).json({ success: false, error: 'Server error.' });
    }
});

// ── GET /labor/faq ─────────────────────────────────────────────────────────────
router.get('/faq', async (req, res, next) => {
    try {
        res.render('labor/faq', {
            title: 'FAQ | EVOGOVCON Labor',
            flash: getFlash(req),
            faqs: await require('../services/faqs').list(getDb(),'labor')
        });
    }catch(err){next(err);}
});

// ── POST /labor/profile/section ────────────────────────────────────────────────
router.post('/profile/section', requireType('worker'), uploadResume.single('resume'), async (req, res) => {
    try {
        const db = getDb();
        const userId = req.user.id;
        const section = req.body.section;

        const updates = {};

        switch (section) {
            case 'basic':
                if (req.body.full_name !== undefined) updates.full_name = (req.body.full_name || '').trim();
                if (req.body.phone     !== undefined) updates.phone     = (req.body.phone     || '').trim();
                break;
            case 'trade':
                if (req.body.trade_category   !== undefined) updates.trade_category   = req.body.trade_category   || null;
                if (req.body.years_experience !== undefined) updates.years_experience = parseInt(req.body.years_experience) || 0;
                if (req.body.skills_json      !== undefined) updates.skills           = JSON.stringify(safeJson(req.body.skills_json, []));
                break;
            case 'certifications': {
                const certs = Array.isArray(req.body.certifications)
                    ? req.body.certifications
                    : (req.body.certifications ? [req.body.certifications] : []);
                updates.certifications = JSON.stringify(certs);
                break;
            }
            case 'vendor':
                if (req.body.sam_registered  !== undefined) updates.sam_registered  = req.body.sam_registered  || 'no';
                if (req.body.business_entity !== undefined) updates.business_entity = req.body.business_entity || null;
                break;
            case 'availability':
                if (req.body.travel_willingness !== undefined) updates.travel_willingness = req.body.travel_willingness || null;
                if (req.body.city               !== undefined) updates.city               = (req.body.city   || '').trim();
                if (req.body.state              !== undefined) updates.state              = req.body.state    || '';
                if (req.body.zip                !== undefined) updates.zip                = (req.body.zip     || '').trim();
                if (req.body.experience_summary !== undefined) updates.experience_summary = req.body.experience_summary || null;
                break;
            case 'resume':
                if (req.file) updates.resume_path = '/uploads/resumes/' + req.file.filename;
                break;
        }

        if (Object.keys(updates).length) {
            const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
            await db.execute(`UPDATE workers SET ${setClauses} WHERE id = ?`, [...Object.values(updates), userId]);
        }

        let populatedFields = [];
        if (section === 'resume' && req.file && path.extname(req.file.originalname).toLowerCase() === '.pdf') {
            const pop = await capabilityParser.populateProfileFromPdf(db, 'worker', userId, req.file.buffer).catch(() => ({ populatedFields: [] }));
            populatedFields = pop.populatedFields || [];
        }

        if (section === 'trade' && updates.trade_category) {
            await syncWorkerNaicsMatches(db, userId, updates.trade_category);
        }

        const completion = await capabilityParser.refreshProfileCompletion(db, 'worker', userId);
        const pct = completion.pct;

        const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
        if (wantsJson) return res.json({ success: true, pct, populatedFields, missing: completion.missing });
        flash(req, 'success', populatedFields.length ? `Section saved. Auto-populated: ${populatedFields.join(', ')}.` : 'Section saved.');
        res.redirect('/labor/profile/edit');

    } catch (err) {
        console.error('EVOGOVCON [labor/profile/section]:', err);
        const wantsJson = req.headers.accept && req.headers.accept.includes('application/json');
        if (wantsJson) return res.status(500).json({ success: false, error: 'Server error.' });
        flash(req, 'error', 'Failed to save section.');
        res.redirect('/labor/profile/edit');
    }
});

// ── GET /labor/login → redirect to unified login ───────────────────────────────
router.get('/login', (req, res) => res.redirect('/login'));

// ── GET /labor/profile/edit → alias for /labor/profile ────────────────────────
router.get('/profile/edit', requireType('worker'), async (req, res) => {
    try {
        await renderLaborProfilePage(req, res, 'Edit Profile | EVOGOVCON Labor');
    } catch (err) {
        console.error('EVOGOVCON [labor/profile/edit]:', err);
        res.redirect('/labor/dashboard');
    }
});

// ── POST /labor/profile/update → alias for POST /labor/profile ────────────────
router.post('/profile/update', requireType('worker'), uploadResume.single('resume'), async (req, res) => {
    try {
        const db = getDb();
        const v = req.body;
        const userId = req.user.id;
        let skills = [];
        try { skills = JSON.parse(v.skills_json || '[]'); } catch {}
        const certifications = Array.isArray(v.certifications) ? v.certifications : (v.certifications ? [v.certifications] : []);

        const updates = [
            (v.full_name || '').trim(), (v.phone || '').trim(),
            v.trade_category || '', JSON.stringify(skills), JSON.stringify(certifications),
            parseInt(v.years_experience) || 0, v.sam_registered || 'no',
            v.business_entity || 'none', (v.city || '').trim(),
            v.state || '', (v.zip || '').trim(),
            v.travel_willingness || 'local', v.experience_summary || null, userId
        ];
        await db.execute(`UPDATE workers SET full_name=?,phone=?,trade_category=?,skills=?,certifications=?,years_experience=?,sam_registered=?,business_entity=?,city=?,state=?,zip=?,travel_willingness=?,experience_summary=? WHERE id=?`, updates);
        if (req.file) {
            await db.execute('UPDATE workers SET resume_path=? WHERE id=?', [req.file.filename, userId]);
            if (path.extname(req.file.originalname).toLowerCase() === '.pdf') {
                await capabilityParser.populateProfileFromPdf(db, 'worker', userId, req.file.buffer).catch(() => {});
            }
        }
        if (v.trade_category) {
            await syncWorkerNaicsMatches(db, userId, v.trade_category);
        }
        await capabilityParser.refreshProfileCompletion(db, 'worker', userId);
        flash(req, 'success', 'Profile updated successfully.');
        res.redirect('/labor/profile/edit');
    } catch (err) {
        console.error('EVOGOVCON [labor/profile/update]:', err);
        flash(req, 'error', 'Failed to update profile.');
        res.redirect('/labor/profile/edit');
    }
});

// ── GET /labor/checklist ───────────────────────────────────────────────────────
router.get('/checklist', requireType('worker'), async (req, res) => {
    try {
        const db = getDb();
        const userId = req.user.id;
        const [wRows] = await db.execute('SELECT full_name, profile_pct FROM workers WHERE id=?', [userId]);
        const [checklist] = await db.execute(
            `SELECT track, item_key, completed FROM checklist_progress WHERE user_type='worker' AND user_id=?`, [userId]
        );
        const checklistByTrack = {};
        for (const row of checklist) {
            if (!checklistByTrack[row.track]) checklistByTrack[row.track] = {};
            checklistByTrack[row.track][row.item_key] = row.completed;
        }
        res.render('labor/checklist', {
            title: 'Vendor Readiness Checklist | EVOGOVCON Labor',
            flash: getFlash(req),
            worker: wRows[0] || {},
            checklistByTrack
        });
    } catch (err) {
        console.error('EVOGOVCON [labor/checklist GET]:', err);
        res.redirect('/labor/dashboard');
    }
});

// ── GET /labor/resources ───────────────────────────────────────────────────────
router.get('/resources', requireType('worker'), async (req, res) => {
    try {
        const db = getDb();
        const [resources] = await db.execute(
            `SELECT * FROM resources WHERE audience IN ('all','worker') AND status='active' ORDER BY sort_order ASC`
        );
        res.render('labor/resources', {
            title: 'Resources | EVOGOVCON Labor',
            flash: getFlash(req),
            resources
        });
    } catch (err) {
        console.error('EVOGOVCON [labor/resources]:', err);
        res.redirect('/labor/dashboard');
    }
});

// ── Utility ───────────────────────────────────────────────────────────────────
function safeJson(val, fallback) {
    if (!val) return fallback;
    if (typeof val === 'object') return val;
    try { return JSON.parse(val); } catch { return fallback; }
}


const pf = require('./portalFeatures');

router.get('/search', requireType('worker'), (req, res) => pf.renderOpportunitiesSearch(req, res, 'worker', '/labor'));
router.get('/saved', requireType('worker'), (req, res) => pf.renderSavedOpportunities(req, res, 'worker', '/labor'));
router.post('/saved/toggle', requireType('worker'), (req, res) => pf.toggleSavedOpportunity(req, res, 'worker', '/labor'));
router.get('/applications', requireType('worker'), (req, res) => pf.renderApplicationsList(req, res, 'worker', '/labor'));
router.post('/applications/apply', requireType('worker'), (req, res) => pf.submitApplication(req, res, 'worker', '/labor'));
router.get('/messages', requireType('worker'), (req, res) => pf.renderMessages(req, res, 'worker', '/labor'));
router.post('/messages/send', requireType('worker'), (req, res) => pf.sendMessage(req, res, 'worker', '/labor'));
router.get('/settings', requireType('worker'), (req, res) => pf.renderSettings(req, res, '/labor'));
router.post('/settings/password', requireType('worker'), (req, res) => pf.updatePassword(req, res, 'workers', '/labor'));

module.exports = router;
