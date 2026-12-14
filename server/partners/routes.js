'use strict';
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { requireAdmin } = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimit');
const { sendEmail } = require('../config/email');
const { query, one, transaction, approved, uid, audit, stages, track } = require('./store');
const fields = require('./fields');
const { application, page, read } = fields;
const crypto = require('crypto');
const digest = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const upload = require('multer')({
  storage: require('multer').memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 45, fieldSize: 20000 },
}).single('file');
const csrf = (req, res, next) =>
  req.session.csrfToken && req.body?._csrf === req.session.csrfToken
    ? next()
    : res.status(403).send('Refresh the form and try again.');
const active = () => query('SELECT * FROM sp_categories WHERE enabled=1 ORDER BY id');
const org = (id) => one('SELECT * FROM sp_orgs WHERE id=?', [id]);
const admin = '/admin/partners';
const actor = (req) => 'Admin ' + req.user.id;
const render = (res, view, values = {}) =>
  res.render('partners/' + view, {
    title: 'Strategic Partners',
    activePage: 'partners',
    fields,
    stages,
    approved,
    ...values,
  });
const send = (to, subject, text) => {
  if (to)
    sendEmail({
      to,
      subject,
      text,
      html: '<p>' + String(text).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';') + '</p>',
    }).catch((e) =>
      console.warn('Partner mail failed', e.code),
    );
};
const checkFile = (req) =>
  !req.file ||
  (req.file.mimetype === 'application/pdf' &&
    req.file.buffer.subarray(0, 5).toString() === '%PDF-' &&
    req.file.buffer.subarray(-1024).includes('%%EOF'));
const download = (res, item) =>
  item?.file ? res.attachment('document-' + item.id + '.pdf').send(item.file) : res.sendStatus(404);
const stats = async (id) =>
  query('SELECT kind,campaign,COUNT(*) total FROM sp_events WHERE org=? GROUP BY kind,campaign', [id]);
const timeline = async (id, shared = false) =>
  query(
    'SELECT id,kind,title,details,visibility,file IS NOT NULL AS attachment,created FROM sp_items WHERE org=?' +
      (shared ? " AND visibility='Partner'" : '') +
      ' ORDER BY id DESC',
    [id],
  );
router.use(['/partner', '/partners', admin], (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (req.user?.demo) return res.sendStatus(403);
  next();
});
router.use(admin, requireAdmin);
router.get(['/labor/dashboard', '/business/dashboard', '/prime/dashboard'], (req, res, next) => {
  require('./store')
    .engagement(req.user)
    .catch((e) => console.warn('Engagement unavailable', e.code));
  next();
});
router.get(
  '/partners',
  wrap(async (req, res) =>
    render(res, 'home', {
      categories: await active(),
      directory: await query(
        "SELECT name,slug FROM sp_orgs WHERE state='Published' AND stage IN ('Approved','Active') AND slug<>'crack-the-code'",
      ),
    }),
  ),
);
router.get(
  '/partners/apply',
  wrap(async (req, res) =>
    render(res, 'apply', {
      categories: await active(),
      values: { category: typeof req.query.category === 'string' ? req.query.category : '' },
    }),
  ),
);
router.get('/partners/thanks', (req, res) => render(res, 'thanks'));
async function apply(req, res) {
  const manual = req.path === admin;
  const data = read(
    req.body,
    application,
    manual ? ['name', 'category'] : Object.keys(application).filter((k) => !['social', 'extra'].includes(k)),
  );
  if (
    !checkFile(req) ||
    (!manual && req.body.consent !== 'yes') ||
    !(await active()).some((c) => String(c.id) === data.category)
  )
    return res.status(400).send('Check category, consent and PDF format.');
  if (!manual) data.consent = new Date().toISOString();
  if (!manual && /^crack[\s_-]*the[\s_-]*code$/i.test(data.name)) return res.sendStatus(409);
  const stage = manual ? stages[0] : stages[1];
  const id = await transaction(async (db) => {
    const { insertId } = await query(
      'INSERT INTO sp_orgs(name,email,category,profile,page,slug,code,stage) VALUES(?,?,?,?,?,?,?,?)',
      [data.name, data.email, data.category, JSON.stringify(data), '{}', 'partner-' + uid(), uid(), stage],
      db,
    );
    await audit(insertId, manual ? actor(req) : 'Applicant', stage, db);
    if (req.file)
      await query(
        "INSERT INTO sp_items(org,kind,title,visibility,file,details) VALUES(?,'Document','Application','Internal',?,'{}')",
        [insertId, req.file.buffer],
        db,
      );
    return insertId;
  });
  if (!manual) {
    send(
      data.email,
      'EVOGOVCON application received',
      'Thank you. Your strategic partnership application is under review. Reference #' + id,
    );
    send(
      process.env.PARTNER_REVIEW_EMAIL || process.env.ADMIN_EMAIL,
      'New partner application',
      'Sign in to Strategic Partners to review application #' + id,
    );
  }
  res.redirect(manual ? admin + '/' + id : '/partners/thanks');
}
router.post(
  '/partners/apply',
  require('express-rate-limit')({ windowMs: 900000, limit: 20 }),
  upload,
  csrf,
  wrap(apply),
);
router.post(admin, upload, csrf, wrap(apply));
router.get(
  admin,
  wrap(async (req, res) =>
    render(res, 'admin', {
      categories: await query('SELECT * FROM sp_categories'),
      list: await query('SELECT * FROM sp_orgs ORDER BY id DESC'),
    }),
  ),
);
router.post(
  admin + '/categories',
  csrf,
  wrap(async (req, res) => {
    const { name } = read(req.body, { name: 'category' }, ['name']);
    if (name.length > 160) return res.sendStatus(400);
    if (req.body.id)
      await query('UPDATE sp_categories SET name=?,enabled=? WHERE id=?', [
        name,
        Number(req.body.enabled === 'yes'),
        req.body.id,
      ]);
    else await query('INSERT INTO sp_categories(name) VALUES(?)', [name]);
    await audit(0, actor(req), 'Category saved: ' + name);
    res.redirect(admin);
  }),
);
const shareFlash = (req, id) => {
  const link = req.session.shareLink;
  if (link?.org !== id) return null;
  delete req.session.shareLink;
  return link.url;
};
router.get(
  admin + '/:id(\\d+)',
  wrap(async (req, res) => {
    const p = await org(req.params.id);
    if (!p) return res.sendStatus(404);
    render(res, 'record', {
      p,
      categories: await query('SELECT * FROM sp_categories'),
      history: await query('SELECT * FROM sp_history WHERE org=? ORDER BY id DESC', [p.id]),
      reps: await query('SELECT id,email,enabled FROM sp_reps WHERE org=?', [p.id]),
      shares: await query(
        'SELECT id,label,expires,revoked,views,lastViewed,created,(revoked=0 AND expires>UTC_TIMESTAMP()) live FROM sp_shares WHERE org=? ORDER BY id DESC',
        [p.id],
      ),
      newShare: shareFlash(req, p.id),
      items: await timeline(p.id),
      metrics: await stats(p.id),
    });
  }),
);
router.get(
  admin + '/:id/files/:file',
  wrap(async (req, res) =>
    download(
      res,
      await one('SELECT id,file FROM sp_items WHERE org=? AND id=?', [req.params.id, req.params.file]),
    ),
  ),
);
router.post(
  admin + '/:id(\\d+)/:action(done|review|page|rep|revoke|item|share|unshare)',
  upload,
  csrf,
  wrap(async (req, res) => {
    const b = req.body,
      action = req.params.action;
    if (!checkFile(req)) return res.status(400).send('Choose a valid PDF up to 3 MB.');
    const hash =
      action === 'rep' &&
      typeof b.password === 'string' &&
      b.password.length >= 12 &&
      Buffer.byteLength(b.password) <= 72
        ? await bcrypt.hash(b.password, 12)
        : null;
    const result = await transaction(async (db) => {
      const p = await one('SELECT * FROM sp_orgs WHERE id=? FOR UPDATE', [req.params.id], db);
      if (!p || (p.slug === 'crack-the-code' && !['item', 'share', 'unshare'].includes(action))) return 403;
      let message = action;
      if (action === 'done') {
        await query(
          "UPDATE sp_items SET kind='Completed follow-up' WHERE org=? AND id=? AND kind='Follow-up'",
          [p.id, b.item],
          db,
        );
        message = 'Closed follow-up ' + b.item;
      } else if (action === 'review') {
        const d = read(b, { ...application, manager: 'Manager', days: 'Days', policy: 'Rule' }, [
          'name',
          'category',
          'days',
          'policy',
        ]);
        if (
          /^crack[\s_-]*the[\s_-]*code$/i.test(d.name) ||
          !stages.includes(b.stage) ||
          d.days < 1 ||
          d.days > 365 ||
          d.manager.length > 160 ||
          !(await one('SELECT id FROM sp_categories WHERE id=?', [d.category], db))
        )
          return 400;
        const { manager, days, policy, ...profile } = d;
        if (p.category !== Number(d.category) || p.profile.type !== d.type || !approved({ stage: b.stage }))
          await query('UPDATE sp_terms SET enabled=0 WHERE org=?', [p.id], db);
        await query(
          'UPDATE sp_orgs SET name=?,email=?,category=?,stage=?,manager=?,days=?,policy=?,profile=? WHERE id=?',
          [
            d.name,
            d.email,
            d.category,
            b.stage,
            manager,
            Number(days),
            policy,
            JSON.stringify({ ...profile, consent: p.profile.consent || null }),
            p.id,
          ],
          db,
        );
        if (!approved({ stage: b.stage })) {
          await query('UPDATE sp_reps SET enabled=0 WHERE org=?', [p.id], db);
          await query("UPDATE sp_orgs SET state='Draft' WHERE id=? AND state='Published'", [p.id], db);
        }
        message = p.stage + ' → ' + b.stage + ' · Manager: ' + manager;
      } else if (action === 'page') {
        const d = read(b, page, ['slug', 'state']);
        if (await one('SELECT id FROM sp_orgs WHERE code=?', [d.slug])) return 409;
        if (
          !/^[a-z0-9][a-z0-9-]{1,79}$/.test(d.slug) ||
          ['apply', 'thanks', 'crack-the-code'].includes(d.slug) ||
          (d.state === 'Published' && (!approved(p) || b.confirm !== 'yes'))
        )
          return 400;
        await query(
          'UPDATE sp_orgs SET slug=?,state=?,page=? WHERE id=?',
          [d.slug, d.state, JSON.stringify(d), p.id],
          db,
        );
        message = 'Page: ' + d.state;
      } else if (action === 'rep') {
        const { email } = read(b, { email: 'Email' }, ['email']);
        if (!hash || !approved(p)) return 400;
        const old = await one('SELECT id,org,enabled FROM sp_reps WHERE email=? FOR UPDATE', [email], db);
        if (old && (old.org !== p.id || old.enabled)) return 409;
        if (old) await query('DELETE FROM sp_reps WHERE id=? AND enabled=0', [old.id], db);
        await query('INSERT INTO sp_reps(org,email,hash) VALUES(?,?,?)', [p.id, email, hash], db);
        message = 'Access granted to ' + email;
      } else if (action === 'revoke') {
        await query('UPDATE sp_reps SET enabled=0 WHERE org=? AND id=?', [p.id, b.rep], db);
        message = 'Revoked representative ' + b.rep;
      } else if (action === 'share') {
        const { days, label } = read(b, { days: 'Days', label: 'Recipient' }, ['days']);
        if (Number(days) < 1 || Number(days) > 90 || p.state === 'Archived') return 400;
        const token = crypto.randomBytes(24).toString('base64url');
        await query(
          'INSERT INTO sp_shares(org,hash,label,expires) VALUES(?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL ? DAY))',
          [p.id, digest(token), label, Number(days)],
          db,
        );
        const url = new URL('/partners/' + p.slug, process.env.APP_URL || 'https://evogovcon.com');
        url.searchParams.set('share', token);
        req.session.shareLink = { org: p.id, url: url.toString() };
        message = 'Private share link created' + (label ? ' for ' + label : '') + ' · ' + days + ' days';
      } else if (action === 'unshare') {
        await query('UPDATE sp_shares SET revoked=1 WHERE org=? AND id=?', [p.id, b.share], db);
        message = 'Revoked share link ' + b.share;
      } else if (action === 'item') {
        const { kind, title, visibility, ...data } = read(
          b,
          { kind: 'Type', title: 'Title', date: 'Due date', notes: 'Details', visibility: 'Visibility' },
          ['kind', 'title', 'visibility'],
        );
        if (
          visibility === 'Partner' &&
          !['Agreement', 'Document', 'Announcement', 'Support', 'Pilot', 'Performance'].includes(kind)
        )
          return 400;
        await query(
          'INSERT INTO sp_items(org,kind,title,visibility,details,file) VALUES(?,?,?,?,?,?)',
          [p.id, kind, title, visibility, JSON.stringify(data), req.file?.buffer || null],
          db,
        );
        message = kind + ': ' + title;
      } else return 404;
      await audit(p.id, actor(req), message, db);
      return 200;
    });
    if (result !== 200)
      return res.status(result).send('Check permissions, approval, page slug and form values.');
    if (action === 'share') await new Promise((done) => req.session.save(done));
    res.redirect(admin + '/' + req.params.id + (action === 'share' || action === 'unshare' ? '#share' : ''));
  }),
);
router.get('/partner/login', (req, res) => render(res, 'login'));
router.post(
  '/partner/login',
  authLimiter,
  csrf,
  wrap(async (req, res) => {
    const { email, password } = req.body;
    const rep =
      typeof email === 'string' &&
      (await one('SELECT * FROM sp_reps WHERE email=? AND enabled=1', [email.trim()]));
    if (
      !rep ||
      typeof password !== 'string' ||
      !(await bcrypt.compare(password, rep.hash)) ||
      !approved(await org(rep.org))
    )
      return res.status(403).send('Invalid credentials or inactive partnership.');
    await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.partner = { id: rep.id, role: 'partner', until: Date.now() + 86400000 };
    await new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
    res.redirect('/partner/dashboard');
  }),
);
router.use(
  '/partner',
  wrap(async (req, res, next) => {
    const s = req.session.partner;
    const rep =
      s?.role === 'partner' &&
      s.until > Date.now() &&
      (await one('SELECT * FROM sp_reps WHERE id=? AND enabled=1', [s.id]));
    const p = rep && (await org(rep.org));
    if (!approved(p)) return res.redirect('/partner/login');
    req.partner = p;
    next();
  }),
);
router.post('/partner/logout', csrf, (req, res, next) => {
  delete req.session.partner;
  req.session.save((err) => (err ? next(err) : res.redirect('/partner/login')));
});
function link(p, campaign) {
  const url = new URL('/register', process.env.APP_URL || 'https://evogovcon.com');
  url.searchParams.set('ref', p.code);
  if (campaign)
    url.searchParams.set(
      'campaign',
      String(campaign)
        .replace(/[^a-z0-9_-]/gi, '')
        .slice(0, 80),
    );
  return url.href;
}
router.get(
  '/partner/dashboard',
  wrap(async (req, res) => {
    const p = req.partner;
    render(res, 'dashboard', {
      p,
      items: await timeline(p.id, true),
      metrics: await stats(p.id),
      url: link(p, req.query.campaign),
      campaign: req.query.campaign || '',
    });
  }),
);
router.get(
  '/partner/qr',
  wrap(async (req, res) =>
    res
      .attachment('referral.png')
      .send(await require('qrcode').toBuffer(link(req.partner, req.query.campaign), { width: 512 })),
  ),
);
router.get(
  '/partner/files/:id',
  wrap(async (req, res) =>
    download(
      res,
      await one("SELECT id,file FROM sp_items WHERE org=? AND id=? AND visibility='Partner'", [
        req.partner.id,
        req.params.id,
      ]),
    ),
  ),
);
router.post(
  '/partner/support',
  csrf,
  wrap(async (req, res) => {
    const data = read(req.body, { notes: 'Request' }, ['notes']);
    await query(
      "INSERT INTO sp_items(org,kind,title,visibility,details) VALUES(?,'Support','Support request','Partner',?)",
      [req.partner.id, JSON.stringify(data)],
    );
    await audit(req.partner.id, 'Representative ' + req.session.partner.id, 'Support requested');
    res.redirect('/partner/dashboard');
  }),
);
require('./commercial')(router, { wrap, csrf, render, admin, actor });
require('./programs')(router, { wrap, csrf, render, admin, actor, upload, checkFile });
const sharedLink = async (p, token) =>
  typeof token === 'string' && token.length >= 20 && token.length <= 64
    ? one('SELECT id FROM sp_shares WHERE org=? AND hash=? AND revoked=0 AND expires>UTC_TIMESTAMP()', [
        p.id,
        digest(token),
      ])
    : null;
const booking = () => (/^https:\/\/\S+$/.test(process.env.PARTNER_BOOKING_URL || '') ? process.env.PARTNER_BOOKING_URL : '');
const interests = ['Start the pilot', 'Schedule a call', 'I have questions'];
router.get(
  '/partners/:slug',
  wrap(async (req, res) => {
    const p = await one('SELECT * FROM sp_orgs WHERE slug=?', [req.params.slug]);
    if (!p || p.state === 'Archived') return res.sendStatus(404);
    if (!approved(p) || p.state !== 'Published') {
      res.set('X-Robots-Tag', 'noindex, nofollow');
      const share = await sharedLink(p, req.query.share);
      if (share) {
        if (!req.query.sent)
          await query('UPDATE sp_shares SET views=views+1,lastViewed=UTC_TIMESTAMP() WHERE id=?', [share.id]);
        res.set('Referrer-Policy', 'no-referrer');
        return render(res, 'landing', {
          p,
          preview: true,
          share: req.query.share,
          sent: !!req.query.sent,
          booking: booking(),
          interests,
        });
      }
      if (req.user?.type !== 'admin') return res.sendStatus(404);
      return requireAdmin(req, res, () =>
        render(res, 'landing', { p, preview: true, share: null, sent: false, booking: booking(), interests }),
      );
    }
    await track(req, p, 'Visit');
    render(res, 'landing', { p, preview: false });
  }),
);
router.post(
  '/partners/:slug/respond',
  require('express-rate-limit')({ windowMs: 900000, limit: 10 }),
  csrf,
  wrap(async (req, res) => {
    const p = await one('SELECT * FROM sp_orgs WHERE slug=?', [req.params.slug]);
    if (!p || p.state === 'Archived' || !(await sharedLink(p, req.body.share))) return res.sendStatus(404);
    const d = read(
      req.body,
      { contact: 'Name', email: 'Email', title: 'Role', phone: 'Phone', notes: 'Message' },
      ['contact', 'email'],
    );
    const interest = interests.includes(req.body.interest) ? req.body.interest : interests[2];
    const summary = [
      interest + ' · ' + d.contact + (d.title ? ', ' + d.title : ''),
      d.email + (d.phone ? ' · ' + d.phone : ''),
      d.notes,
    ]
      .filter(Boolean)
      .join('\n');
    await transaction(async (db) => {
      await query(
        "INSERT INTO sp_items(org,kind,title,visibility,details) VALUES(?,'Communication',?,'Internal',?)",
        [p.id, 'Proposal response: ' + interest, JSON.stringify({ notes: summary })],
        db,
      );
      await audit(p.id, 'Share link visitor', 'Proposal response: ' + interest, db);
    });
    send(
      process.env.PARTNER_REVIEW_EMAIL || process.env.ADMIN_EMAIL,
      p.name + ' responded to your proposal: ' + interest,
      summary.replace(/\n/g, ' · ') + ' · Open Strategic Partners to follow up.',
    );
    send(
      d.email,
      'EVOGOVCON received your response',
      'Thank you, ' + d.contact + '. We received your response to the ' + p.name + ' × EVOGOVCON proposal and will follow up with you directly.',
    );
    const back = new URL('/partners/' + p.slug, 'http://x');
    back.searchParams.set('share', req.body.share);
    back.searchParams.set('sent', '1');
    res.redirect(back.pathname + back.search + '#respond');
  }),
);
router.get(
  ['/register', '/business/register', '/prime/register', '/labor/register'],
  wrap(async (req, res, next) => {
    try {
      const ref = req.query.ref;
      if (typeof ref === 'string' && ref.length <= 90) {
        const p = await one('SELECT * FROM sp_orgs WHERE code=? OR slug=?', [ref, ref]);
        if (p) await track(req, p, 'Click');
      }
      if (req.session.source) await track(req, await org(req.session.source.org), 'Start');
    } catch (e) {
      console.warn('Referral unavailable', e.code);
    }
    next();
  }),
);
router.use((err, req, res, next) => {
  if (err.code === 'ER_DUP_ENTRY')
    return res.status(409).send('This email, category or slug is already in use.');
  if (err.name === 'MulterError' || err.status === 400) return res.status(400).send(err.message);
  next(err);
});
module.exports = router;
