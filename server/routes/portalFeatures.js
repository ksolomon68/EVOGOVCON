'use strict';

const bcrypt = require('bcryptjs');
const { getDb } = require('../database');
const { openSql, isOpen } = require('../services/opportunity-lifecycle');
const policy = require('../services/role-policy');
const roles = require('../services/role-connections');
const sharedDocuments = require('../services/shared-documents');

function flash(req, type, message) {
    req.session.flash = { type, message };
}

function getFlash(req) {
    const f = req.session.flash || null;
    delete req.session.flash;
    return f;
}

// ── Shared Opportunities Search (Worker & Business) ──────────────────────────
async function renderOpportunitiesSearch(req, res, roleType, basePath) {
    try {
        const db = getDb();
        const contracts = req.path === '/opportunities' && req.query.board === 'contracts';
        const [q, category, naics, source, sort, rawState, location] = ['q','category','naics','source','sort','state','location'].map(key =>
            typeof req.query[key] === 'string' ? req.query[key].trim() : '');
        const { states, workStates, valid } = require('../services/work-location');
        const state = valid(rawState.toUpperCase()) ? rawState.toUpperCase() : '';
        const member = !(contracts && roleType === 'worker') && req.user && ['business','worker'].includes(roleType);
        const mine = !!member && req.query.mine === '1';
        const closing = req.query.closing === '1';

        const conditions = [openSql, 'listing_type=?'];
        const params = [contracts ? 'opportunity' : policy.listingType(roleType) || 'opportunity'];

        const STATE_SOURCES = ['txdot', 'caltrans', 'laramp', 'nyccrol', 'njstart', 'fdot', 'bonfire'];
        if (source === 'sam') {
            conditions.push("source = 'sam'");
        } else if (source === 'state') {
            conditions.push(`source IN (${STATE_SOURCES.map(s => `'${s}'`).join(',')})`);
        } else if (STATE_SOURCES.includes(source)) {
            conditions.push('source = ?');
            params.push(source);
        } else if (source === 'prime') {
            conditions.push("(source IS NULL OR source = '')");
        }

        if (q && q.trim()) {
            conditions.push('(title LIKE ? OR scope_summary LIKE ? OR posted_by_name LIKE ? OR district_name LIKE ?)');
            const term = `%${q.trim()}%`;
            params.push(term, term, term, term);
        }
        if (location) {
            // Match only the reported work location. Treat SQL wildcards literally.
            conditions.push("district_name LIKE ? ESCAPE '!'");
            params.push('%' + location.replace(/[!%_]/g, '!$&') + '%');
        }
        if (category && category.trim()) {
            conditions.push('(category = ? OR category_name = ?)');
            params.push(category.trim(), category.trim());
        }
        // One or more NAICS codes (comma-separated); a listing matches any of them.
        const naicsCodes = typeof naics === 'string'
            ? [...new Set(naics.split(',').map(c => c.replace(/\D/g, '')).filter(Boolean))].slice(0, 20)
            : [];
        if (naicsCodes.length) {
            conditions.push(`(${naicsCodes.map(() => 'naics_codes LIKE ?').join(' OR ')})`);
            naicsCodes.forEach(code => params.push(`%${code}%`));
        }

        const { listing, deadlineMs } = require('../services/live-board');
        const { codes, memberCodes } = require('../services/naics-matching');
        const memberCodeList = member ? await memberCodes(db, roleType, req.user.id) : [];
        const myCodes = new Set(memberCodeList);
        const now = Date.now();
        // Filter lightweight metadata before loading descriptions and application forms.
        const [candidates] = await db.execute(
            `SELECT id,district,district_name,due_date,due_time,naics_codes FROM opportunities
             WHERE ${conditions.join(' AND ')} ORDER BY posted_date DESC, id`, params);
        let unclassified = 0;
        const matches = [];
        for (const row of candidates) {
            if (mine && !codes(row.naics_codes).some(code => myCodes.has(code))) continue;
            const due = deadlineMs(row);
            if (closing && !(due >= now && due <= now + 7*86400000)) continue;
            if (state) {
                const locations = workStates(row);
                if (!locations.length) unclassified++;
                if (!locations.includes(state) && !locations.includes('US')) continue;
            }
            matches.push({id:row.id, due:Number.isFinite(due) ? due : Infinity});
        }
        if (closing || sort === 'closing') {
            matches.sort((a,b) => a.due-b.due || String(a.id).localeCompare(String(b.id)));
        }
        const size = 25;
        const pages = Math.max(1,Math.ceil(matches.length / size));
        const index = matches.findIndex(row => row.id === req.query.view);
        const page = index >= 0 ? 1 + Math.floor(index/size)
            : Math.min(pages,Math.max(1,parseInt(req.query.page,10) || 1));
        const ids = matches.slice((page-1)*size,page*size).map(row => row.id);
        const [opportunities] = ids.length ? await db.execute(
            `SELECT * FROM opportunities WHERE ${conditions.join(' AND ')} AND id IN (${ids.map(()=>'?').join(',')})`,
            [...params,...ids]) : [[]];
        opportunities.sort((a,b) => ids.indexOf(a.id)-ids.indexOf(b.id));

        let savedIds = [];
        let appliedIds = [];
        if (member) {
            const [sRows] = await db.execute(
                'SELECT opportunity_id FROM saved_opportunities WHERE user_type = ? AND user_id = ?',
                [roleType, req.user.id]
            );
            savedIds = sRows.map(r => String(r.opportunity_id));

            const [aRows] = await db.execute(
                "SELECT opportunity_id FROM applications WHERE applicant_type = ? AND applicant_id = ? AND status <> 'withdrawn'",
                [roleType, req.user.id]
            );
            appliedIds = aRows.map(r => String(r.opportunity_id));
        }

        const results = opportunities.map(row => ({
            ...listing(row,now),
            workStates: workStates(row),
            canSave: !!member && policy.canSave(roleType,row),
            eligible: !!member && policy.canApply(roleType,row)
        }));
        res.render('shared/opportunities-search', {
            activePage: req.path === '/opportunities' ? 'opportunities' : undefined,
            contracts,
            selected: String(req.query.view || ''),
            needsCodes: mine && !myCodes.size,
            memberCodes: memberCodeList,
            searchPath: req.path === '/opportunities' ? '/opportunities' : basePath + '/search',
            title: !contracts && roleType === 'worker' ? 'Find Jobs | EVOGOVCON' : 'Search Opportunities | EVOGOVCON',
            flash: getFlash(req) || res.locals.flash,
            basePath,
            opportunities: results, page, pages, unclassified, total: matches.length, stateName: states[state],
            savedIds,
            appliedIds,
            returnPath: req.originalUrl,
            filters: { q, category, naics, mine, closing, source, sort, state, location }
        });
    } catch (err) {
        console.error(`EVOGOVCON [${basePath}/search]:`, err);
        flash(req, 'error', 'Failed to load opportunities.');
        res.redirect(`${basePath}/dashboard`);
    }
}

// ── Toggle Saved Opportunity ─────────────────────────────────────────────────
// Only same-portal paths are accepted, so the form cannot redirect off-site.
function safeReturnPath(value, basePath) {
    const path = typeof value === 'string' ? value.trim() : '';
    const allowed = new RegExp(`^(${basePath}/(search|saved)|/opportunities|/(opportunities|jobs)/[\\w.%-]+)(\\?[^\\s\\\\]*)?$`);
    return allowed.test(path) ? path : `${basePath}/search`;
}

async function toggleSavedOpportunity(req, res, roleType, basePath) {
    try {
        const db = getDb();
        const oppId = String(req.body.opportunity_id || '').trim();
        const redirectTo = safeReturnPath(req.body.redirect_to, basePath);
        if (!oppId) return res.redirect(redirectTo);

        const [existing] = await db.execute(
            'SELECT id FROM saved_opportunities WHERE user_type = ? AND user_id = ? AND opportunity_id = ?',
            [roleType, req.user.id, oppId]
        );

        // Removing is always allowed, even once the listing has closed or been withdrawn.
        if (existing.length) {
            await db.execute(
                'DELETE FROM saved_opportunities WHERE user_type = ? AND user_id = ? AND opportunity_id = ?',
                [roleType, req.user.id, oppId]
            );
            flash(req, 'success', 'Removed from saved opportunities.');
            return res.redirect(redirectTo);
        }

        const [available] = await db.execute(`SELECT * FROM opportunities WHERE id = ? AND ${openSql}`, [oppId]);
        if (!available.length) return res.status(404).send('Listing unavailable.');
        if (!policy.canSave(roleType, available[0])) return res.status(403).send('You cannot save this listing.');

        // Guarded insert so a double click cannot create a duplicate bookmark.
        await db.execute(
            `INSERT INTO saved_opportunities (user_type, user_id, opportunity_id)
             SELECT ?, ?, ? FROM DUAL
             WHERE NOT EXISTS (SELECT 1 FROM saved_opportunities WHERE user_type = ? AND user_id = ? AND opportunity_id = ?)`,
            [roleType, req.user.id, oppId, roleType, req.user.id, oppId]
        );
        flash(req, 'success', 'Opportunity saved. Find it any time under Saved Opportunities.');
        res.redirect(redirectTo);
    } catch (err) {
        console.error(`EVOGOVCON [${basePath}/saved/toggle]:`, err);
        flash(req, 'error', 'Could not update your saved opportunities.');
        res.redirect(`${basePath}/search`);
    }
}

// ── Saved Opportunities List ─────────────────────────────────────────────────
async function renderSavedOpportunities(req, res, roleType, basePath) {
    try {
        const db = getDb();
        const [opportunities] = await db.execute(`
            SELECT o.*, MAX(s.saved_at) AS saved_at
            FROM saved_opportunities s
            JOIN opportunities o ON s.opportunity_id = o.id
            WHERE s.user_type = ? AND s.user_id = ? AND o.listing_type = ?
            GROUP BY o.id
            ORDER BY saved_at DESC
        `, [roleType, req.user.id, policy.listingType(roleType)]);

        const [aRows] = await db.execute(
            'SELECT opportunity_id FROM applications WHERE applicant_type = ? AND applicant_id = ?',
            [roleType, req.user.id]
        );
        const appliedIds = aRows.map(r => String(r.opportunity_id));
        opportunities.forEach(opp => { opp.is_open = isOpen(opp); });

        res.render('shared/opportunities-saved', {
            title: 'Saved Opportunities | EVOGOVCON',
            flash: getFlash(req),
            basePath,
            opportunities,
            appliedIds
        });
    } catch (err) {
        console.error(`EVOGOVCON [${basePath}/saved]:`, err);
        res.redirect(`${basePath}/dashboard`);
    }
}

// ── Submit Application ───────────────────────────────────────────────────────
async function submitApplication(req, res, roleType, basePath) {
    const payload = req.body || {};
    const oppId = typeof payload.opportunity_id === 'string' ? payload.opportunity_id.trim() : '';
    const notes = typeof payload.notes === 'string' ? payload.notes.trim() : '';
    const amount = typeof payload.proposed_amount === 'string' ? payload.proposed_amount.trim() : '';
    if (!oppId || !notes || notes.length > 10000 || amount.length > 100) return res.status(400).send('Provide an application note of up to 10,000 characters.');
    let connection;
    try {
        connection = await getDb().getConnection();
        await connection.beginTransaction();
        // Serializing submissions for this listing also prevents duplicate applications on double clicks.
        const [available] = await connection.execute(`SELECT * FROM opportunities WHERE id=? AND ${openSql} FOR UPDATE`, [oppId]);
        const listing = available[0];
        if (!listing) { await connection.rollback(); return res.status(404).send('Listing unavailable.'); }
        if (!policy.canApply(roleType, listing)) { await connection.rollback(); return res.status(403).send('Businesses apply to prime opportunities; labor workers apply to small-business jobs.'); }
        const [existing] = await connection.execute('SELECT id,status FROM applications WHERE opportunity_id=? AND applicant_type=? AND applicant_id=? FOR UPDATE', [oppId, roleType, req.user.id]);
        if (existing.length && existing[0].status !== 'withdrawn') { await connection.rollback(); return res.status(409).send('You have already applied to this listing.'); }
        const body = amount ? `[Proposed: ${amount}] ${notes}` : notes;
        if (existing.length) await connection.execute("UPDATE applications SET notes=?,status='submitted',applied_date=CURRENT_TIMESTAMP WHERE id=?", [body, existing[0].id]);
        else await connection.execute("INSERT INTO applications (opportunity_id,applicant_type,applicant_id,notes,status) VALUES (?,?,?,?,'submitted')", [oppId, roleType, req.user.id, body]);
        const owner = await policy.account(connection, listing.posted_by_type, listing.posted_by);
        const actor = await policy.account(connection, roleType, req.user.id);
        if (owner && actor) {
            const [message] = await connection.execute("INSERT INTO messages (sender_type,sender_id,sender_business_name,receiver_type,receiver_id,receiver_business_name,opportunity_id,message_type,subject,body) VALUES (?,?,?,?,?,?,?,'application',?,?)", [roleType, req.user.id, actor.name, owner.type, owner.id, owner.name, oppId, `New Application: ${listing.title}`, `${actor.name} applied for ${listing.title}.\n\n${body}`]);
            await connection.execute('INSERT INTO notifications (user_type,user_id,message_id) VALUES (?,?,?)', [owner.type, owner.id, message.insertId]);
        }
        await connection.commit();
        flash(req, 'success', 'Application submitted.');
        const redirectDest = payload.redirect_to ? safeReturnPath(payload.redirect_to, basePath) : `${basePath}/applications`;
        res.redirect(redirectDest);
    } catch (err) { if (connection) await connection.rollback().catch(() => { }); console.error('Application submission:', err.code || err.message); res.status(500).send('Unable to submit your application. Please try again.'); }
    finally { if (connection) connection.release(); }
}

// ── My Applications List ─────────────────────────────────────────────────────
async function renderApplicationsList(req, res, roleType, basePath) {
    try {
        const db = getDb();
        const [applications] = await db.execute(`
            SELECT a.*, o.title AS opportunity_title, o.id AS project_ref, o.posted_by_name, o.posted_by_type, o.posted_by
            FROM applications a
            JOIN opportunities o ON a.opportunity_id = o.id
            WHERE a.applicant_type = ? AND a.applicant_id = ?
            ORDER BY a.applied_date DESC
        `, [roleType, req.user.id]);

        res.render('shared/applications-list', {
            title: 'My Applications | EVOGOVCON',
            flash: getFlash(req),
            basePath,
            applications
        });
    } catch (err) {
        console.error(`EVOGOVCON [${basePath}/applications]:`, err);
        res.redirect(`${basePath}/dashboard`);
    }
}

// ── Messages Inbox & Compose ─────────────────────────────────────────────────
async function renderMessages(req, res, roleType, basePath) {
    try {
        const db = getDb();
        const userId = req.user.id;

        // Mark unread messages & notifications as read
        await db.execute(
            'UPDATE messages SET is_read = 1 WHERE receiver_type = ? AND receiver_id = ? AND is_read = 0',
            [roleType, userId]
        );
        await db.execute(
            'UPDATE notifications SET is_read = 1 WHERE user_type = ? AND user_id = ? AND is_read = 0',
            [roleType, userId]
        );

        const [inboxRows] = await db.execute(
            'SELECT * FROM messages WHERE receiver_type = ? AND receiver_id = ? ORDER BY created_at DESC LIMIT 50',
            [roleType, userId]
        );
        const [sentRows] = await db.execute(
            'SELECT * FROM messages WHERE sender_type = ? AND sender_id = ? ORDER BY created_at DESC LIMIT 50',
            [roleType, userId]
        );
        const attachmentsMap = await sharedDocuments.attachmentsByMessage(db, [
            ...inboxRows.map(m => m.id),
            ...sentRows.map(m => m.id)
        ]);
        const inbox = inboxRows.map(m => ({
            ...m,
            sender_name: m.sender_type === 'admin' ? 'EVOBRAND' : (m.sender_business_name || m.sender_name || m.sender_type),
            attachments: attachmentsMap.get(m.id) || []
        }));
        // For a prime company, show which teammate (or the owner) sent each message.
        const [team] = roleType === 'prime' ? await db.execute('SELECT id, name, email FROM prime_seats WHERE prime_id = ?', [userId]) : [[]];
        const teamNames = new Map(team.map(t => [t.id, t.name || t.email]));
        const sent = sentRows.map(m => ({
            ...m,
            sent_by: team.length || m.sender_seat_id ? (m.sender_seat_id ? (teamNames.get(m.sender_seat_id) || 'Former teammate') : 'Account owner') : null,
            receiver_name: m.receiver_type === 'admin' ? 'EVOBRAND' : (m.receiver_business_name || m.receiver_name || m.receiver_type),
            attachments: attachmentsMap.get(m.id) || []
        }));
        const sharedDocs = await sharedDocuments.listForUser(db, { type: roleType, id: userId });

        const recipients = await roles.recipients(db, { type: roleType, id: userId });
        const recipientKeys = new Set(recipients.map(r => `${r.type}:${r.id}`));
        for (const message of inbox) {
            const key = `${message.sender_type}:${message.sender_id}`;
            // Admins can reply to any actual sender, including accounts beyond
            // the initial recipient list. Members can always reply to support.
            if (!recipientKeys.has(key) && (roleType === 'admin' || message.sender_type === 'admin')) {
                const sender = await policy.account(db, message.sender_type, message.sender_id);
                if (sender && !(sender.type === roleType && Number(sender.id) === Number(userId))) {
                    recipients.push({ type: sender.type, id: sender.id, name: sender.name, label: sender.type === 'admin' ? 'EVOBRAND — Platform Support' : `${sender.name} (${sender.type})` });
                    recipientKeys.add(key);
                }
            }
            message.can_reply = recipientKeys.has(key);
        }
        const reply = inbox.find(m => String(m.id) === req.query.reply && m.can_reply);
        const requestedRecipient = reply ? `${reply.sender_type}:${reply.sender_id}` : req.query.recipient;
        const selectedRecipient = recipientKeys.has(requestedRecipient) ? requestedRecipient : '';
        const supportRecipient = roleType === 'admin' ? null : recipients.find(r => r.type === 'admin');

        res.render('shared/messages', {
            title: 'Messages | EVOGOVCON',
            flash: getFlash(req),
            basePath,
            inbox,
            sent,
            sharedDocs,
            recipients,
            selectedRecipient,
            supportRecipient,
            replySubject: reply ? (/^re:/i.test(reply.subject || '') ? reply.subject : `Re: ${reply.subject || 'Your message'}`).slice(0, 255) : ''
        });
    } catch (err) {
        console.error(`EVOGOVCON [${basePath}/messages]:`, err);
        res.redirect(`${basePath}/dashboard`);
    }
}

async function sendMessage(req, res, roleType, basePath) {
    try {
        const db = getDb();
        const { recipient_key, subject, body } = req.body;
        if (typeof recipient_key !== 'string' || typeof body !== 'string' || !body.trim()) {
            flash(req, 'error', 'Recipient and message are required.');
            return res.redirect(`${basePath}/messages`);
        }

        const parts = recipient_key.split(':');
        const receiverType = parts[0];
        const receiverId = Number(parts[1]);
        const target = await policy.account(db, receiverType, receiverId);
        if (!target) return res.status(404).send('Recipient unavailable.');
        if (roleType !== 'admin' && receiverType !== 'admin') {
            if (!policy.canConnect(roleType, receiverType)) return res.status(403).send('These roles cannot communicate directly.');
            const allowed = await roles.canCommunicate(db, { type: roleType, id: req.user.id }, target);
            if (!allowed) return res.status(403).send('Accept a connection request or have an approved project match before sending direct messages.');
        }
        if (req.file) {
            const check = sharedDocuments.validateFile(req.file);
            if (check.error) return res.status(400).send(check.error);
        }
        const receiverName = receiverType === 'admin' ? 'EVOBRAND' : target.name;
        if (typeof body !== 'string' || body.trim().length > 10000 || typeof subject !== 'string' || subject.length > 255) return res.status(400).send('Enter a valid subject and a message up to 10,000 characters.');

        const projectRel = (roleType !== 'admin' && receiverType !== 'admin') ? await roles.projectRelationship(db, { type: roleType, id: req.user.id }, target) : null;
        // An Enterprise teammate's message names them and the company.
        let senderName = roleType === 'admin' ? 'EVOBRAND' : (req.user.name || req.user.email);
        if (req.user.seat) {
            const [[company]] = await db.execute('SELECT company_name FROM primes WHERE id = ?', [req.user.id]);
            senderName = `${req.user.name || req.user.email}, ${company?.company_name || req.user.company || 'Prime contractor'}`.slice(0, 255);
        }
        const [msgRes] = await db.execute(`
            INSERT INTO messages (sender_type, sender_id, sender_seat_id, sender_business_name, receiver_type, receiver_id, receiver_business_name, opportunity_id, message_type, subject, body)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reply', ?, ?)
        `, [roleType, req.user.id, req.user.seat || null, senderName, receiverType, receiverId, receiverName, projectRel?.opportunity_id || null, (subject || '').trim() || 'New Message', body.trim()]);

        if (req.file) {
            await sharedDocuments.saveSharedDocument(db, {
                senderType: roleType,
                senderId: req.user.id,
                receiverType,
                receiverId,
                opportunityId: projectRel?.opportunity_id || null,
                messageId: msgRes.insertId,
                file: req.file
            });
        }

        await db.execute(
            'INSERT INTO notifications (user_type, user_id, message_id) VALUES (?, ?, ?)',
            [receiverType, receiverId, msgRes.insertId]
        );

        flash(req, 'success', req.file ? `Message and document sent to ${receiverName}.` : `Message sent to ${receiverName}.`);
        res.redirect(`${basePath}/messages`);
    } catch (err) {
        console.error(`EVOGOVCON [${basePath}/messages/send]:`, err);
        flash(req, 'error', 'Failed to send message.');
        res.redirect(`${basePath}/messages`);
    }
}

// ── Account Settings & Password Update ───────────────────────────────────────
function renderSettings(req, res, basePath) {
    res.render('shared/settings', {
        title: 'Account Settings | EVOGOVCON',
        flash: getFlash(req),
        basePath
    });
}

async function updatePassword(req, res, tableName, basePath) {
    try {
        const db = getDb();
        const { current_password, new_password, confirm_password } = req.body;

        if (!current_password || !new_password || new_password.length < 8) {
            flash(req, 'error', 'New password must be at least 8 characters.');
            return res.redirect(`${basePath}/settings`);
        }
        if (new_password !== confirm_password) {
            flash(req, 'error', 'New passwords do not match.');
            return res.redirect(`${basePath}/settings`);
        }

        const [rows] = await db.execute(`SELECT password_hash FROM ${tableName} WHERE id = ?`, [req.user.id]);
        if (!rows.length) return res.redirect('/login');

        const valid = await bcrypt.compare(current_password, rows[0].password_hash);
        if (!valid) {
            flash(req, 'error', 'Current password is incorrect.');
            return res.redirect(`${basePath}/settings`);
        }

        const newHash = await bcrypt.hash(new_password, 12);
        await db.execute(`UPDATE ${tableName} SET password_hash = ? WHERE id = ?`, [newHash, req.user.id]);

        flash(req, 'success', 'Password updated successfully.');
        res.redirect(`${basePath}/settings`);
    } catch (err) {
        console.error(`EVOGOVCON [${basePath}/settings/password]:`, err);
        flash(req, 'error', 'Failed to update password.');
        res.redirect(`${basePath}/settings`);
    }
}

module.exports = {
    renderOpportunitiesSearch,
    toggleSavedOpportunity,
    safeReturnPath,
    renderSavedOpportunities,
    submitApplication,
    renderApplicationsList,
    renderMessages,
    sendMessage,
    renderSettings,
    updatePassword
};
