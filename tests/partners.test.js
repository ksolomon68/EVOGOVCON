const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { spawn } = require('node:child_process');
const { signToken } = require('../server/middleware/auth');
const base = 'http://127.0.0.1:3196';
function browser(cookie = '') {
  let csrf;
  return async (path, data, status = 200) => {
    let payload;
    if (data) {
      payload = data.file ? new FormData() : new URLSearchParams();
      for (const [key, value] of Object.entries({ _csrf: csrf, ...data })) payload.set(key, value);
    }
    const r = await fetch(base + path, {
      redirect: 'manual',
      headers: { cookie },
      ...(data ? { method: 'POST', body: payload } : {}),
    });
    const sid = r.headers.getSetCookie().find((s) => s.startsWith('connect.sid='));
    if (sid) cookie = cookie.replace(/;? ?connect.sid=[^;]+/, '') + '; ' + sid.split(';')[0];
    const body = await r.text();
    csrf =
      body.match(/name="csrf-token" content="([^"]+)"/)?.[1] ||
      body.match(/name="_csrf" value="([^"]+)"/)?.[1] ||
      csrf;
    assert.equal(r.status, status, path + ' ' + body.slice(0, 120));
    return body;
  };
}
test('partner review, isolation, registration attribution and suspension', async (t) => {
  const database = 'evo_multi_test_' + process.pid + '_partners_test';
  const cfg = {
    host: process.env.DB_HOST || '127.0.0.1',
    user: process.env.DB_USER || 'dev',
    password: process.env.DB_PASSWORD,
  };
  const db = await mysql.createConnection(cfg);
  await db.query('CREATE DATABASE ' + database);
  await db.query('USE ' + database);
  const child = spawn(process.execPath, ['server/index.js'], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      DB_HOST: cfg.host,
      DB_USER: cfg.user,
      DB_NAME: database,
      PORT: '3196',
      EMAIL_USER: '',
      RESEND_API_KEY: '',
      OPPORTUNITY_IMPORT: 'off',
      EVOALLIANCE_FEED_SECRET: '',
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const done = require('node:events').once(child, 'exit');
      child.kill();
      await done;
    }
    await db.query('DROP DATABASE ' + database);
    await db.end();
  });
  for (let i = 0; i < 240; i++) {
    try {
      if ((await fetch(base + '/api/health')).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const [[a]] = await db.query('SELECT id FROM admins LIMIT 1');
  const admin = browser('evo_token=' + signToken({ type: 'admin', id: a.id, email: 'test@example.invalid' }));
  const anon = browser(),
    member = browser(),
    rep = browser();
  assert.doesNotMatch(await anon('/partners'), /Crack The Code/);
  await anon('/partners/crack-the-code', null, 404);
  assert.match(await admin('/partners/crack-the-code'), /PRIVATE PARTNERSHIP/);
  const [[ctc]] = await db.query("SELECT id FROM sp_orgs WHERE slug='crack-the-code'");
  const ctcPath = '/admin/partners/' + ctc.id;
  await admin(ctcPath);
  await admin(ctcPath + '/share', { label: 'Proposal recipient', days: 0 }, 400);
  await admin(ctcPath + '/share', { label: 'Proposal recipient', days: 14 }, 302);
  const shareLink = (await admin(ctcPath)).match(/value="(https?:[^"]+share=[^"]+)"/)[1];
  assert.doesNotMatch(await admin(ctcPath), /share=/);
  const sharePath = new URL(shareLink.replace(/&amp;/g, '&')).pathname + new URL(shareLink).search;
  assert.match(await anon(sharePath), /PRIVATE PARTNERSHIP/);
  await anon('/partners/crack-the-code?share=' + 'x'.repeat(32), null, 404);
  const [[share]] = await db.query('SELECT id,views FROM sp_shares WHERE org=?', [ctc.id]);
  assert.equal(share.views, 1);
  const token = new URL(shareLink.replace(/&amp;/g, '&')).searchParams.get('share');
  await anon('/partners/crack-the-code/respond', { share: 'x'.repeat(32), contact: 'A', email: 'a@example.invalid' }, 404);
  await anon(sharePath);
  await anon(
    '/partners/crack-the-code/respond',
    { share: token, interest: 'Start the pilot', contact: 'Proposal Recipient', email: 'recipient@example.invalid', notes: 'Ready <b>now</b>' },
    302,
  );
  assert.match(await admin(ctcPath), /Proposal response: Start the pilot/);
  await admin(ctcPath + '/unshare', { share: share.id }, 302);
  await anon(sharePath, null, 404);
  await db.query('UPDATE sp_shares SET revoked=0,expires=UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id=?', [share.id]);
  await anon(sharePath, null, 404);
  await anon('/admin/partners', null, 302);
  await anon('/partners/apply');
  const profile = {
    name: 'Academy',
    email: 'contact@example.invalid',
    category: 1,
    consent: 'yes',
    type: 'School',
    contact: 'Staff',
    title: 'Director',
    website: 'https://example.org',
    phone: '5555555555',
    area: 'Texas',
    industry: 'Trades',
    audience: 'Workers',
    size: 20,
    collaboration: 'Workshop',
    objectives: 'Training',
  };
  await anon('/partners/apply', { ...profile, consent: '' }, 400);
  await anon('/partners/apply', profile, 302);
  const [[p]] = await db.query("SELECT id FROM sp_orgs WHERE name='Academy'");
  const path = '/admin/partners/' + p.id;
  await admin('/admin/partners');
  await admin(path);
  const review = { ...profile, days: 30, policy: 'First', stage: 'Approved' };
  await admin(path + '/review', { ...review, stage: 'Under Review' }, 302);
  await admin(path + '/review', review, 302);
  await admin(path + '/page', { slug: 'academy', state: 'Published', confirm: 'yes' }, 302);
  const credentials = { email: 'rep@example.invalid', password: 'test-only-password' };
  await admin(path + '/rep', credentials, 302);
  await rep('/partner/login');
  await rep('/partner/login', credentials, 302);
  const page = await rep('/partner/dashboard');
  assert.match(page, /Academy/);
  await rep('/partner/qr');
  await rep(path, null, 302);
  await admin(
    '/admin/partners/1/item',
    { kind: 'Document', title: 'Confidential', visibility: 'Internal' },
    302,
  );
  await rep('/partner/files/1', null, 404);
  await admin('/admin/partners', { name: 'Another school', category: 1 }, 302);
  const [[other]] = await db.query("SELECT id FROM sp_orgs WHERE name='Another school'");
  const otherPath = '/admin/partners/' + other.id;
  await admin(otherPath + '/review', { ...review, name: 'Another school' }, 302);
  const document = { kind: 'Document', title: 'Other school only', visibility: 'Partner' };
  await admin(otherPath + '/item', {
    ...document, file: new Blob(['invalid'], { type: 'application/pdf' })
  }, 400);
  const file = new Blob(['%PDF-1.4\nTest attachment\n%%EOF'], { type: 'application/pdf' });
  await admin(otherPath + '/item', { ...document, file }, 302);
  const [[doc]] = await db.query('SELECT id FROM sp_items WHERE org=?', [other.id]);
  assert.match(await admin(otherPath + '/files/' + doc.id), /Test attachment/);
  await rep('/partner/files/' + doc.id, null, 404);
  await admin(path + '/item', { ...document, title:'Shared kit', file }, 302);
  const [[own]] = await db.query("SELECT id FROM sp_items WHERE org=? AND title='Shared kit'", [p.id]);
  assert.match(await rep('/partner/files/' + own.id), /Test attachment/);
  assert.doesNotMatch(await rep('/partner/dashboard'), /Other school only/);
  await admin(path + '/item', { kind: 'Follow-up', title: 'Call back', visibility: 'Internal' }, 302);
  assert.match(await admin(path), /Mark complete/);
  await admin(path + '/review', { ...review, _csrf: 'invalid' }, 403);
  await member('/partners/academy');
  await member('/register?ref=academy');
  await member(
    '/labor/register',
    {
      step: 1,
      full_name: 'Test Member',
      phone: '5555555555',
      email: 'member@example.invalid',
      password: credentials.password,
      confirm_password: credentials.password,
    },
    302,
  );
  await member('/labor/register', { step: 2, trade_category: 'electrical' }, 302);
  await member('/labor/register', { step: 3, city: 'Dallas', state: 'TX', zip: '75201' }, 302);
  assert.match(await rep('/partner/dashboard'), /Registration · 1/);
  const [[worker]] = await db.query("SELECT id FROM workers WHERE email='member@example.invalid'");
  const participant = browser('evo_token=' + signToken({ id: worker.id, type: 'worker' }));
  await admin(path + '/programs');
  await admin(
    path + '/programs',
    {
      title: 'Launch',
      kindProgram: 'Pilot',
      open: '2025-01-01',
      close: '2090-01-01',
      start: '2025-01-01',
      end: '2090-01-01',
      capacity: 1,
      tasks: 'One',
      evaluation: 'private review',
    },
    302,
  );
  await admin(
    path + '/programs/resource',
    {
      title: 'Kit',
      classification: 'Logos',
      version: 'v1',
      resource: 'https://example.org',
      visibility: 'Partner',
    },
    302,
  );
  const program = '/partners/programs/1';
  await participant(program);
  await participant(program, { consent: 'yes' }, 302);
  await participant(program, { save: 'yes', step0: 'yes', feedback: 'great' }, 302);
  assert.match(await participant(program), /Complete · 1/);
  const programs = await rep('/partner/programs');
  assert.match(programs, /1 complete/);
  assert.doesNotMatch(programs, /private review|member@example/);
  await admin(path + '/programs/update', { program: 1 }, 302);
  await participant(program, null, 404);
  const finance = path + '/commercial';
  await admin(finance);
  await rep(finance, null, 302);
  const terms = {
    model: 'Affiliate',
    frequency: 'Once',
    start: '2025-01-01',
    end: '2090-01-01',
    percent: '10',
    eligibility: 'Approved sales',
  };
  const sale = { entry: 'Sale', amount: '100', reference: 'unique-1', eligible: 'yes' };
  await admin(finance + '/terms', terms, 302);
  await admin(finance + '/entry', sale, 400);
  await admin(finance + '/terms', { ...terms, approve: 'yes' }, 302);
  await admin(finance + '/entry', sale, 302);
  await admin(finance + '/entry', sale, 409);
  await admin('/admin/partners/reports');
  const report = JSON.parse(await admin('/admin/partners/reports.json?partner=' + p.id));
  assert.equal(Number(report.rows[0].Pending), 10);
  assert.match(await admin('/admin/partners/reports.csv'), /Academy/);
  await admin(finance + '/decision', { id: 1, decision: 'Approved' }, 302);
  await admin(path + '/revoke', { rep: 1 }, 302);
  await rep('/partner/dashboard', null, 302);
  await admin(path + '/rep', credentials, 302);
  await rep('/partner/dashboard', null, 302);
  await rep('/partner/login');
  await rep('/partner/login', credentials, 302);
  await admin(path + '/review', { ...review, stage: 'Suspended' }, 302);
  await rep('/partner/dashboard', null, 302);
  await anon('/partners/academy', null, 404);
});
