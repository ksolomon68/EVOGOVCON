'use strict';
const { query, one, transaction, approved, audit } = require('./store');
const { read, program } = require('./fields');
const { requireType } = require('../middleware/auth');
const today = () => new Date().toISOString().slice(0, 10);
const validDate = (v) => !isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const tasks = (d) => d.tasks.split(/\r?\n/).filter((x) => x.trim());
const identity = (req) => req.user.type + ':' + req.user.id;
const canJoin = (d) => today() >= d.open && today() <= d.close;
const running = (d) => today() >= d.start && today() <= d.end;
const memberAuth = requireType('business', 'prime', 'worker');
const library = {
  title: 'Resource title',
  classification: 'Category',
  version: 'Version',
  resource: 'Approved HTTPS link',
  notes: 'Description',
  visibility: 'Visibility',
};
module.exports = (router, { wrap, csrf, render, admin, actor, upload, checkFile }) => {
  const manage = admin + '/:id/programs';
  router.get(
    [manage, '/partner/programs'],
    wrap(async (req, res) => {
      const internal = !!req.params.id;
      const p = internal ? await one('SELECT * FROM sp_orgs WHERE id=?', [req.params.id]) : req.partner;
      if (!p || p.slug === 'crack-the-code') return res.sendStatus(404);
      const programs = await query(
        'SELECT p.*,COUNT(e.id) joined,SUM(e.complete) finished,SUM(e.attended) attended FROM sp_programs p LEFT JOIN sp_enrollments e ON e.program=p.id WHERE p.org=? GROUP BY p.id ORDER BY p.id DESC',
        [p.id],
      );
      const people = internal
        ? await query(
            'SELECT e.*,s.name sourceName FROM sp_enrollments e JOIN sp_programs p ON p.id=e.program LEFT JOIN sp_orgs s ON s.id=e.source WHERE p.org=?',
            [p.id],
          )
        : [];
      const resources = await query(
        "SELECT id,title,details,visibility,file IS NOT NULL AS attachment FROM sp_items WHERE kind='Resource' AND org=?" +
          (internal ? '' : " AND visibility='Partner'") +
          ' ORDER BY id DESC',
        [p.id],
      );
      render(res, 'programs', {
        p,
        programs,
        internal,
        people,
        resources,
        library,
        base: admin + '/' + p.id,
      });
    }),
  );
  router.post(
    manage,
    csrf,
    wrap(async (req, res) => {
      const p = await one('SELECT * FROM sp_orgs WHERE id=?', [req.params.id]);
      if (!p || p.slug === 'crack-the-code' || (!approved(p) && p.stage !== 'Pilot Active'))
        return res.sendStatus(403);
      const d = read(req.body, program, [
        'kindProgram',
        'title',
        'start',
        'end',
        'open',
        'close',
        'capacity',
        'tasks',
      ]);
      if (
        ![d.start, d.end, d.open, d.close].every(validDate) ||
        d.end < d.start ||
        d.close < d.open ||
        d.close > d.end ||
        Number(d.capacity) < 1 ||
        !tasks(d).length ||
        tasks(d).length > 100
      )
        return res.status(400).send('Check dates, capacity and tasks (1–100).');
      await query('INSERT INTO sp_programs(org,kind,title,config) VALUES(?,?,?,?)', [
        p.id,
        d.kindProgram,
        d.title,
        JSON.stringify(d),
      ]);
      await audit(p.id, actor(req), 'Created ' + d.kindProgram + ' ' + d.title);
      res.redirect(admin + '/' + p.id + '/programs');
    }),
  );
  router.post(
    manage + '/update',
    csrf,
    wrap(async (req, res) => {
      const { id } = req.params,
        b = req.body;
      if (b.enrollment)
        await query(
          'UPDATE sp_enrollments e JOIN sp_programs p ON e.program=p.id SET e.attended=? WHERE e.id=? AND p.org=?',
          [Number(b.attended === 'yes'), b.enrollment, id],
        );
      else if (b.resourceId)
        await query("UPDATE sp_items SET visibility=? WHERE org=? AND id=? AND kind='Resource'", [
          b.share === 'yes' ? 'Partner' : 'Internal',
          id,
          b.resourceId,
        ]);
      else {
        const { evaluation } = read(b, { evaluation: 'Evaluation' });
        await query(
          "UPDATE sp_programs SET enabled=?,config=JSON_SET(config,'$.evaluation',?) WHERE org=? AND id=?",
          [Number(b.enabled === 'yes'), evaluation, id, b.program],
        );
      }
      await audit(
        id,
        actor(req),
        'Updated participation, resource or program #' + (b.enrollment || b.resourceId || b.program),
      );
      res.redirect(admin + '/' + id + '/programs');
    }),
  );
  router.post(
    manage + '/resource',
    upload,
    csrf,
    wrap(async (req, res) => {
      const d = read(req.body, library, ['title', 'classification', 'version', 'visibility']);
      if (!checkFile(req) || (!req.file && !d.resource))
        return res.status(400).send('Provide a PDF or an HTTPS resource.');
      if (!(await one("SELECT id FROM sp_orgs WHERE id=? AND slug<>'crack-the-code'", [req.params.id])))
        return res.sendStatus(404);
      await query(
        "INSERT INTO sp_items(org,kind,title,visibility,details,file) VALUES(?,'Resource',?,?,?,?)",
        [req.params.id, d.title, d.visibility, JSON.stringify(d), req.file?.buffer || null],
      );
      await audit(req.params.id, actor(req), 'Added resource ' + d.title + ' ' + d.version);
      res.redirect(admin + '/' + req.params.id + '/programs');
    }),
  );
  const path = '/partners/programs/:program';
  async function load(req, db) {
    const p = await one(
      'SELECT p.*,o.name,o.stage,o.slug FROM sp_programs p JOIN sp_orgs o ON p.org=o.id WHERE p.id=? AND p.enabled=1' +
        (db ? ' FOR UPDATE' : ''),
      [req.params.program],
      db,
    );
    return p && (approved(p) || p.stage === 'Pilot Active') ? p : null;
  }
  router.get(
    path,
    ...memberAuth,
    wrap(async (req, res) => {
      const p = await load(req);
      if (!p) return res.sendStatus(404);
      const e = await one('SELECT * FROM sp_enrollments WHERE program=? AND member=?', [p.id, identity(req)]);
      render(res, 'participate', {
        p,
        e,
        d: p.config,
        tasks: tasks(p.config),
        running: running(p.config),
        canJoin: canJoin(p.config),
      });
    }),
  );
  router.post(
    path,
    ...memberAuth,
    csrf,
    wrap(async (req, res) => {
      const status = await transaction(async (db) => {
        const p = await load(req, db);
        if (!p) return 404;
        const d = p.config,
          member = identity(req);
        const e = await one('SELECT * FROM sp_enrollments WHERE program=? AND member=?', [p.id, member], db);
        if (!e) {
          if (!canJoin(d) || req.body.consent !== 'yes') return 403;
          const { n } = await one('SELECT COUNT(*) n FROM sp_enrollments WHERE program=?', [p.id], db);
          if (n >= Number(d.capacity)) return 409;
          const ref = await one(
            "SELECT org FROM sp_events WHERE member=? AND kind='Registration'",
            [member],
            db,
          );
          await query(
            "INSERT INTO sp_enrollments(program,member,source,steps) VALUES(?,?,?,'[]')",
            [p.id, member, ref?.org || null],
            db,
          );
        } else {
          if (!running(d) || req.body.save !== 'yes') return 403;
          const { feedback } = read(req.body, { feedback: 'Feedback' });
          const steps = tasks(d)
            .map((_, i) => i)
            .filter((i) => req.body['step' + i] === 'yes');
          await query(
            'UPDATE sp_enrollments SET steps=?,complete=?,feedback=? WHERE id=?',
            [JSON.stringify(steps), Number(steps.length === tasks(d).length), feedback, e.id],
            db,
          );
        }
        return 200;
      });
      if (status !== 200)
        return res
          .status(status)
          .send(status === 409 ? 'Program is full.' : 'Enrollment or access unavailable.');
      res.redirect(req.path);
    }),
  );
};
