'use strict';
const { query, one, transaction, approved, audit } = require('./store');
const { terms, read } = require('./fields');
const today = () => new Date().toISOString().slice(0, 10);
const money = (v) => /^\d{1,8}(\.\d{1,2})?$/.test(v || '0');
const effective = (d) => d.start <= today() && today() <= d.end;
const restricted = (p) =>
  p.category === 7 ||
  /government|public agency|public institution|municipal|university/i.test(p.profile.type);
const entry = {
  reference: 'Unique transaction reference',
  entry: 'Transaction',
  amount: 'Revenue USD (positive)',
  adjustment: 'Commission reversal USD (refund or cancellation)',
};
module.exports = (router, { wrap, csrf, render, admin, actor }) => {
  const path = admin + '/:id/commercial';
  router.get(
    path,
    wrap(async (req, res) => {
      const p = await one('SELECT * FROM sp_orgs WHERE id=?', [req.params.id]);
      if (!p || p.slug === 'crack-the-code') return res.sendStatus(404);
      const plan = await one('SELECT * FROM sp_terms WHERE org=?', [p.id]);
      render(res, 'commercial', {
        p,
        plan,
        restricted: restricted(p),
        entry,
        ledger: await query('SELECT * FROM sp_ledger WHERE org=? ORDER BY id DESC', [p.id]),
        base: req.path,
      });
    }),
  );
  router.post(
    path + '/:operation',
    csrf,
    wrap(async (req, res) => {
      const b = req.body;
      const ok = await transaction(async (db) => {
        const p = await one('SELECT * FROM sp_orgs WHERE id=? FOR UPDATE', [req.params.id], db);
        if (!p || p.slug === 'crack-the-code') return false;
        const plan = await one('SELECT * FROM sp_terms WHERE org=?', [p.id], db);
        const op = req.params.operation;
        let msg;
        if (op === 'terms') {
          const d = read(b, terms, ['model', 'frequency', 'start', 'end']);
          if (
            ![d.start, d.end].every(
              (v) => !isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v,
            ) ||
            d.start > d.end ||
            ![d.percent, d.threshold, d.fixed].every(money) ||
            Number(d.percent) > 100
          )
            return false;
          const enable = b.approve === 'yes';
          if (enable && (!approved(p) || restricted(p) || !d.eligibility)) return false;
          await query(
            'INSERT INTO sp_terms(org,config,enabled,approvedBy) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE config=VALUES(config),enabled=VALUES(enabled),approvedBy=VALUES(approvedBy)',
            [p.id, JSON.stringify(d), Number(enable), enable ? req.user.id : null],
            db,
          );
          msg = (enable ? 'Approved ' : 'Disabled ') + d.model;
        } else if (op === 'entry') {
          const d = read(b, entry, ['reference', 'entry', 'amount']);
          const reversal = ['Refund', 'Cancellation'].includes(d.entry);
          if (!plan || !money(d.amount) || !money(d.adjustment) || d.reference.length > 120) return false;
          const config = plan.config;
          if (
            !reversal &&
            (!plan.enabled || restricted(p) || !approved(p) || !effective(config) || b.eligible !== 'yes')
          )
            return false;
          const fee =
            d.entry === 'Renewal' && config.frequency !== 'Recurring'
              ? 0
              : Number(config.fixed) + (Number(d.amount) * Number(config.percent)) / 100;
          await query(
            'INSERT INTO sp_ledger(org,referenceCode,kind,revenue,commission,terms) VALUES(?,?,?,?,?,?)',
            [
              p.id,
              d.reference,
              d.entry,
              reversal ? -Number(d.amount) : Number(d.amount),
              reversal ? -Number(d.adjustment) : Math.round(fee * 100) / 100,
              JSON.stringify(config),
            ],
            db,
          );
          msg = d.entry + ' ' + d.reference;
        } else if (op === 'decision') {
          if (!['Approved', 'Declined'].includes(b.decision)) return false;
          const result = await query(
            "UPDATE sp_ledger SET state=? WHERE org=? AND id=? AND state='Pending' AND (commission<=0 OR ?=1 OR ?='Declined')",
            [
              b.decision,
              p.id,
              b.id,
              Number(Boolean(plan?.enabled && approved(p) && !restricted(p) && effective(plan.config))),
              b.decision,
            ],
            db,
          );
          if (!result.affectedRows) return false;
          msg = b.decision + ' commission #' + b.id;
        } else return false;
        await audit(p.id, actor(req), msg, db);
        return true;
      });
      if (!ok) return res.status(400).send('Check the agreement dates, eligibility, approval and amounts.');
      res.redirect(admin + '/' + req.params.id + '/commercial');
    }),
  );
  require('./reports')(router, { wrap, render, admin });
};
