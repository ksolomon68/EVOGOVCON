'use strict';
const { query } = require('./store');
const rate = (a, b) => (Number(b) > 0 ? Math.round((100 * a) / b) + '%' : '—');
const csv = (v) =>
  '"' +
  String(v ?? '')
    .replace(/^([\s]*[=+@-])/, "'$1")
    .replaceAll('"', '""') +
  '"';
module.exports = (router, { admin, wrap, render }) => {
  router.get(
    [admin + '/reports', admin + '/reports.csv', admin + '/reports.json'],
    wrap(async (req, res) => {
      const {
        from = '2000-01-01',
        to = new Date().toISOString().slice(0, 10),
        category = '',
        partner = '',
      } = req.query;
      if (
        ![from, to].every(
          (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v)),
        ) ||
        from > to ||
        ![partner, category].every((x) => typeof x === 'string' && /^\d*$/.test(x))
      )
        return res.sendStatus(400);
      const list = await query(
        "SELECT o.id,o.name,o.category,c.name categoryName,o.stage,JSON_UNQUOTE(JSON_EXTRACT(o.profile,'$.area')) area,JSON_UNQUOTE(JSON_EXTRACT(t.config,'$.end')) renewal,t.enabled FROM sp_orgs o LEFT JOIN sp_categories c ON o.category=c.id LEFT JOIN sp_terms t ON o.id=t.org",
      );
      const selected = list.filter(
        (p) => (!partner || p.id === Number(partner)) && (!category || p.category === Number(category)),
      );
      const range = ' BETWEEN ? AND ?';
      const dates = [from + ' 00:00:00', to + ' 23:59:59'];
      const events = await query(
        "SELECT e.org,SUM(e.kind='Return') returningDays,SUM(e.kind='Visit') visits,SUM(e.kind='Start') starts,SUM(e.kind='Click') clicks,SUM(e.kind='Registration') registrations,COUNT(b.id) businesses,SUM(IF(b.profile_pct>=100,1,0)) profiles,SUM(IF(b.status='active' OR w.status='active' OR p.active=1,1,0)) activated FROM sp_events e LEFT JOIN businesses b ON e.member=CONCAT('business:',b.id) LEFT JOIN workers w ON e.member=CONCAT('worker:',w.id) LEFT JOIN primes p ON e.member=CONCAT('prime:',p.id) WHERE e.created" +
          range +
          ' GROUP BY e.org',
        dates,
      );
      const ledger = await query(
        "SELECT org,SUM(revenue) revenue,SUM(IF(state='Pending',commission,0)) pending,SUM(kind='Sale' AND revenue>0) sales FROM sp_ledger WHERE created" +
          range +
          ' GROUP BY org',
        dates,
      );
      const programs = await query(
        "SELECT p.org,COUNT(DISTINCT IF(p.enabled AND p.kind='Pilot' AND UTC_DATE() BETWEEN JSON_UNQUOTE(JSON_EXTRACT(p.config,'$.start')) AND JSON_UNQUOTE(JSON_EXTRACT(p.config,'$.end')),p.id,NULL)) pilots,COUNT(e.id) enrolled,SUM(e.complete) finished,SUM(e.attended) attended FROM sp_programs p LEFT JOIN sp_enrollments e ON e.program=p.id AND e.created" +
          range +
          ' GROUP BY p.org',
        dates,
      );
      const reminders = await query(
        "SELECT org,title,JSON_UNQUOTE(JSON_EXTRACT(details,'$.date')) due FROM sp_items WHERE kind='Follow-up' AND visibility='Internal' ORDER BY due",
      );
      const retained = await query(
        "SELECT DISTINCT org FROM sp_history WHERE created<? AND (message LIKE '%→ Active ·%' OR message LIKE '%→ Approved ·%')",
        [from],
      );
      const rows = selected.map((p) => {
        const a = events.find((x) => x.org === p.id) || {},
          l = ledger.find((x) => x.org === p.id),
          m = programs.find((x) => x.org === p.id) || {};
        return {
          Partner: p.name,
          Stage: p.stage,
          Category: p.categoryName,
          Region: p.area || '—',
          Visits: a.visits || 0,
          Clicks: a.clicks || 0,
          Starts: a.starts || 0,
          Registrations: a.registrations || 0,
          Conversion: rate(a.registrations, a.starts),
          ReturnDays: a.returningDays || 0,
          Activated: a.activated || 0,
          Profiles: rate(a.profiles, a.businesses),
          Pilots: m.pilots || 0,
          Enrolled: m.enrolled || 0,
          Completed: m.finished || 0,
          Attendance: m.attended || 0,
          Sales: l?.sales ?? '—',
          Revenue: l?.revenue ?? '—',
          Pending: l?.pending ?? '—',
          Renewal: p.enabled ? p.renewal : '—',
          Followups: reminders
            .filter((x) => x.org === p.id)
            .map((x) => (x.due || 'Unscheduled') + ' ' + x.title)
            .join(', '),
        };
      });
      const cohort = selected.filter((p) => retained.some((r) => r.org === p.id));
      const summary = {
        Prospects: rows.filter((x) => x.Stage === 'Prospect / Discovery').length,
        Active: rows.filter((x) => x.Stage === 'Active').length,
        Retention: rate(cohort.filter((p) => ['Active', 'Approved'].includes(p.stage)).length, cohort.length),
      };
      if (req.path.endsWith('.json')) return res.json({ summary, rows });
      if (req.path.endsWith('.csv'))
        return res
          .attachment('partners.csv')
          .type('text/csv')
          .send(
            rows.length
              ? [Object.keys(rows[0]), ...rows.map(Object.values)]
                  .map((r) => r.map(csv).join(','))
                  .join('\r\n')
              : 'Partner',
          );
      render(res, 'reports', {
        summary,
        rows,
        list,
        categories: await query('SELECT * FROM sp_categories'),
        from,
        to,
        category,
        partner,
      });
    }),
  );
};
