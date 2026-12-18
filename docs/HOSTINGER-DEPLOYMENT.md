# Hostinger deployment

EVOGOVCON runs as an Express application on Hostinger. Deploy the GitHub repository `ksolomon68/evoconnect`, branch `main`.

Use these application settings:

| Setting | Value |
| --- | --- |
| Application type | Express / Node.js |
| Node.js | 22 |
| Entry file | `server/index.js` |
| Build command | None |
| Output directory | None |
| Package install | `npm install` |
| Start command, if requested | `npm start` |

Hostinger's Git integration automatically redeploys after pushes to main. The server supports Hostinger Passenger and the platform-provided `PORT`; it does not publish a static `dist/netlify` directory or require Netlify Functions.

Keep the current Hostinger database settings in the hosting environment: `DB_HOST`, `DB_PORT` if needed, `DB_USER`, `DB_PASSWORD`, and `DB_NAME`. `127.0.0.1` is appropriate when MySQL runs on the same Hostinger server. Keep a strong `JWT_SECRET` and the real administrator configuration. Set `NODE_ENV=production`. Set `DOMAIN` to the current hostname and `APP_URL` to its full HTTPS URL. Never commit credentials.

Startup initializes the required database tables and applies additive migrations. Existing members, admin accounts, role connections, RFQs, jobs, applications, analytics, FAQs, and CMS content remain in the current database; no data export or external database is required. CMS content stays database-backed so edits made after the Netlify preparation remain available. Templates and the latest dashboard designs are preserved.

PDF capability statements, resume PDFs, and posting attachments support up to 10 MB. The legacy labor profile resume endpoint accepts up to 5 MB. Files use the filesystem rather than Netlify Blobs. Retain the existing `CAPABILITY_STORAGE_DIR` if configured; its default is `../evoconnect-private/capabilities` relative to the checkout, outside public directories. CMS images remain in `uploads/cms-media`, and legacy resumes in `uploads/resumes`. Back up these directories with the database and preserve them across releases.

SMTP settings are unchanged. Check `/api/health` after deployment, then sign in and verify CMS access and existing uploaded documents. The application does not depend on `EVO_SERVERLESS`, `FILE_STORAGE`, or any Netlify token. A future migration can be recovered from Git history without changing the current Hostinger deployment.

## Stripe billing (Prime Contractor Pro/Enterprise)

Set `STRIPE_SECRET_KEY` in the Hostinger environment with your Stripe secret key (start with the test-mode key, switch to live when ready). In the Stripe dashboard, add a webhook endpoint at `<APP_URL>/api/stripe/webhook` listening for `checkout.session.completed`, `customer.subscription.updated`, and `customer.subscription.deleted`, then set `STRIPE_WEBHOOK_SECRET` to that endpoint's signing secret. Without these two variables, `/prime/billing` still renders but upgrade buttons stay disabled — the free Basic tier is unaffected either way.

## EVOGOVCON name and planned domain

The public name is **EVOGOVCON**. The intended custom domain is **evogovcon.com**; this does not imply it is registered, owned, or connected. Keep the current Hostinger hostname active. The branding change does not rename the GitHub repository, MySQL databases, auth cookies, session signing namespace, application IDs, browser storage keys, upload paths, or existing support mailboxes.

Once the domain is acquired, add it to the Hostinger application, configure DNS using Hostinger's supplied records, and issue/verify HTTPS. Then set `DOMAIN=evogovcon.com` and `APP_URL=https://evogovcon.com`, restart the app, and test login, password-reset emails, CMS access, and downloads on the new hostname. Configure and verify any new email addresses separately before changing `EMAIL_FROM` or `SUPPORT_EMAIL`. Existing sessions stay valid on the current hostname; browsers require a new login when visiting a different hostname. Add redirects from the old address only after the new domain works.

Branding saved in CMS pages and FAQs is updated by an additive, idempotent display-text migration. Custom content is retained; no users or credentials are renamed. Website and email links use the current configured deployment URL, rather than prematurely sending visitors to the planned domain.

## Private administrator sign-in

Use `/admin/login` with the real administrator email and existing account password. This page checks only administrator accounts and establishes a real session shared with the CMS. `/login` continues to support real administrators as well as member accounts. Login and password-recovery feedback remains visible after redirects. No password is reset by this change.

## Pro and Enterprise email jobs

Two hourly background jobs run on the elected scheduler process and send mail
through the configured email transport (Resend or SMTP):

- **New-match alerts** (Pro and Enterprise): emails a prime when members whose
  NAICS codes match one of their open postings join or update their codes.
  Matches a posting already had are not emailed. Primes can turn alerts off on
  `/prime/tools`. Set `MATCH_ALERTS=off` to stop the job.
- **Saved-search email** (Enterprise): once a week per saved search, emails new
  members that fit it. Set `SAVED_SEARCH_EMAILS=off` to stop the job.

Both only run for primes whose Stripe subscription is `active`.

## Enterprise team seats

An Enterprise owner can invite up to 4 teammates from `/prime/tools#team`.
Invitations are emailed with a link to `/team/join/<token>` that works once
and expires after 7 days. Teammates sign in on the normal login page and work
in the company's Prime dashboard; billing, the team and the company profile
stay owner-only. A removed teammate, or every teammate when the Enterprise
subscription is no longer `active`, is signed out on their next request.
