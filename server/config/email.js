const nodemailer = require('nodemailer');
const cfg = require('../agency.config');

// Resend HTTPS API — no SMTP mailbox required. Preferred delivery path when configured.
function createResendTransport() {
    const apiKey = process.env.RESEND_API_KEY;
    return {
        sendMail: async (opts) => {
            const res = await fetch('https://api.resend.com/emails', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    from: opts.from,
                    to: opts.to,
                    subject: opts.subject,
                    html: opts.html,
                    text: opts.text,
                    ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
                }),
            });
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                throw new Error(`Resend API error ${res.status}: ${body.slice(0, 500)}`);
            }
            const data = await res.json();
            return { messageId: data.id };
        }
    };
}

function createTransport() {
    if (process.env.RESEND_API_KEY) {
        return createResendTransport();
    }
    if (process.env.EMAIL_HOST) {
        return nodemailer.createTransport({
            host:   process.env.EMAIL_HOST,
            port:   parseInt(process.env.EMAIL_PORT || '587', 10),
            secure: process.env.EMAIL_SECURE === 'true',
            auth: {
                user: process.env.EMAIL_USER,
                pass: process.env.EMAIL_PASS,
            },
        });
    }
    // Dev fallback: log to console
    return {
        sendMail: async (opts) => {
            console.log('\n═══ EMAIL (dev mode) ═══');
            console.log('To:', opts.to);
            console.log('Subject:', opts.subject);
            console.log('Text:', opts.text || '(html only)');
            console.log('════════════════════════\n');
            return { messageId: 'dev-' + Date.now() };
        }
    };
}

const BASE_URL = require('../agency.config').baseUrl;

// Member-supplied text (names, messages) must not render as markup in mail.
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function wrap(content) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <style>
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#F8FAFC;margin:0;padding:0}
    .container{max-width:600px;margin:40px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08)}
    .header{background:#0F172A;padding:24px 32px;text-align:center}
    .header h1{color:#06B6D4;margin:0;font-size:1.5rem}
    .header p{color:#94A3B8;margin:4px 0 0;font-size:.85rem}
    .body{padding:32px}
    .body p{color:#334155;line-height:1.6;margin:0 0 16px}
    .btn{display:inline-block;background:#06B6D4;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;font-weight:600;margin:8px 0}
    .footer{background:#F1F5F9;padding:16px 32px;text-align:center}
    .footer p{color:#94A3B8;font-size:.8rem;margin:0}
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>EVOGOVCON</h1>
      <p>Connect the Contract. Build the Future.</p>
    </div>
    <div class="body">${content}</div>
    <div class="footer">
      <p>© 2026 EVOGOVCON — a PrimeReach Brand by EVOBRAND Concepts<br>
         <a href="${BASE_URL}" style="color:#06B6D4">${BASE_URL}</a>
      </p>
    </div>
  </div>
</body>
</html>`;
}

async function sendEmail({ to, subject, html, text, replyTo }) {
    const transporter = createTransport();
    try {
        const info = await transporter.sendMail({
            from: `"EVOGOVCON" <${process.env.EMAIL_FROM || cfg.email}>`,
            to,
            subject,
            html: html || wrap(`<p>${esc(text)}</p>`),
            text: text || subject,
            ...(replyTo ? { replyTo } : {}),
        });
        console.log(`EVOGOVCON Email sent: ${subject} → ${to}`);
        return info;
    } catch (err) {
        console.error('EVOGOVCON Email error:', err.message);
        throw err;
    }
}

async function sendWorkerWelcome({ to, name }) {
    return sendEmail({
        to, subject: "Welcome to EVOGOVCON — here's what happens next",
        html: wrap(`
          <p>Hi ${esc(name)},</p>
          <p>You're registered on <strong>EVOGOVCON</strong>. Here's your roadmap:</p>
          <ol>
            <li style="margin-bottom:8px"><strong>Check your NAICS matches</strong> — we matched your trade to federal contract codes.</li>
            <li style="margin-bottom:8px"><strong>Complete the Vendor Readiness Checklist</strong> — start with the SAM.gov Federal track.</li>
            <li style="margin-bottom:8px"><strong>Finish your profile to 100%</strong> — complete profiles appear first in searches.</li>
            <li><strong>Review your Capability Statement</strong> — prime contractors ask for this first.</li>
          </ol>
          <p><a href="${BASE_URL}/labor/dashboard" class="btn">Go to My Dashboard</a></p>
          <p style="font-size:.85rem;color:#64748B">Questions? Email <a href="mailto:${cfg.supportEmail}">${cfg.supportEmail}</a>.</p>
        `)
    });
}

async function sendBusinessWelcome({ to, companyName }) {
    return sendEmail({
        to, subject: 'Your EVOGOVCON Business profile is live',
        html: wrap(`
          <p>Hi ${esc(companyName)},</p>
          <p>Your business profile on <strong>EVOGOVCON</strong> is now live.</p>
          <ul>
            <li>Review your NAICS code matches</li>
            <li>Generate your Capability Statement</li>
            <li>Complete the Vendor Readiness Checklist</li>
          </ul>
          <p><a href="${BASE_URL}/business/dashboard" class="btn">Go to My Dashboard</a></p>
        `)
    });
}

async function sendPrimeWelcomePending({ to, companyName }) {
    return sendEmail({
        to, subject: 'Welcome to EVOGOVCON Prime — your account is pending approval',
        html: wrap(`
          <p>Hi ${esc(companyName)},</p>
          <p>Your <strong>EVOGOVCON Prime</strong> account is under review. Our team will verify your information within <strong>24 business hours</strong>.</p>
          <p>Once approved, you'll receive a confirmation email with full directory access.</p>
          <p>Questions? Contact <a href="mailto:${cfg.supportEmail}">${cfg.supportEmail}</a></p>
        `)
    });
}

async function sendPrimeApproved({ to, companyName }) {
    return sendEmail({
        to, subject: 'Your EVOGOVCON Prime account is approved',
        html: wrap(`
          <p>Hi ${esc(companyName)},</p>
          <p>Your <strong>EVOGOVCON Prime</strong> account has been approved.</p>
          <p><a href="${BASE_URL}/prime/dashboard" class="btn">Access Prime Dashboard</a></p>
        `)
    });
}

async function sendPrimeDenied({ to, companyName, reason }) {
    return sendEmail({
        to, subject: 'EVOGOVCON Prime — account application update',
        html: wrap(`
          <p>Hi ${esc(companyName)},</p>
          <p>After review, we are unable to approve your EVOGOVCON Prime account at this time.</p>
          ${reason ? `<p><strong>Reason:</strong> ${esc(reason)}</p>` : ''}
          <p>Contact <a href="mailto:${cfg.supportEmail}">${cfg.supportEmail}</a> with questions.</p>
        `)
    });
}

async function sendAdminNewPrime({ to, companyName }) {
    return sendEmail({
        to, subject: `New Prime Registration: ${companyName}`,
        html: wrap(`
          <p>A new prime contractor registered and requires approval: <strong>${esc(companyName)}</strong></p>
          <p><a href="${BASE_URL}/admin/dashboard" class="btn">Review in Admin Dashboard</a></p>
        `)
    });
}

async function sendConnectionRequest({ to, recipientName, primeCompany, message, dashboardUrl }) {
    return sendEmail({
        to, subject: `New Connection Request from ${primeCompany}`,
        html: wrap(`
          <p>Hi ${esc(recipientName)},</p>
          <p><strong>${esc(primeCompany)}</strong> sent you a connection request on EVOGOVCON.</p>
          ${message ? `<blockquote style="border-left:3px solid #06B6D4;padding-left:12px;margin:16px 0;color:#334155">${esc(message)}</blockquote>` : ''}
          <p><a href="${dashboardUrl || BASE_URL}" class="btn">View Request</a></p>
        `)
    });
}

async function sendConnectionAccepted({ to, recipientName }) {
    return sendEmail({
        to, subject: `${recipientName} accepted your connection request`,
        html: wrap(`
          <p><strong>${esc(recipientName)}</strong> accepted your connection request.</p>
          <p><a href="${BASE_URL}/prime/dashboard" class="btn">Go to Prime Dashboard</a></p>
        `)
    });
}

async function sendChecklistMilestone({ to, name, track, pct }) {
    const label = { federal: 'Federal (SAM.gov)', state: 'State Contracting', subcontractor: 'Subcontractor Ready' }[track] || track;
    return sendEmail({
        to, subject: `You're ${pct}% complete on your ${label} checklist`,
        html: wrap(`
          <p>Hi ${esc(name)},</p>
          <p>You hit <strong>${pct}% complete</strong> on your <strong>${label}</strong> vendor readiness track.</p>
          ${pct === 100 ? '<p>Your track is <strong>complete</strong>. Prime contractors can now see your full vendor readiness status.</p>' :
            '<p>Keep going — a complete checklist increases your visibility to prime contractors.</p>'}
          <p><a href="${BASE_URL}/labor/dashboard" class="btn">Continue Checklist</a></p>
        `)
    });
}

async function sendPasswordReset({ to, resetUrl }) {
    return sendEmail({
        to, subject: 'Reset your EVOGOVCON password',
        html: wrap(`
          <p>You requested a password reset for your EVOGOVCON account.</p>
          <p>Click below to set a new password. This link expires in <strong>1 hour</strong>.</p>
          <p><a href="${resetUrl}" class="btn">Reset Password</a></p>
          <p style="font-size:.85rem;color:#64748B">If you didn't request this, ignore this email.</p>
          <p style="font-size:.85rem;color:#64748B">Link: ${resetUrl}</p>
        `)
    });
}

// A list email (new-match alerts, saved-search digests). All text is escaped.
async function sendDigest({ to, subject, greeting, intro, sections, cta, footnote }) {
    const html = wrap(`
          <p>${esc(greeting)}</p>
          <p>${esc(intro)}</p>
          ${sections.map(section => `
            <p style="margin:20px 0 6px"><strong>${esc(section.title)}</strong></p>
            <ul style="padding-left:18px;margin:0 0 12px">
              ${section.items.map(item => `<li style="margin-bottom:6px"><a href="${esc(item.url)}" style="color:#0369A1">${esc(item.name)}</a>${item.detail ? ` — <span style="color:#64748B">${esc(item.detail)}</span>` : ''}</li>`).join('')}
            </ul>`).join('')}
          ${cta ? `<p><a href="${esc(cta.href)}" class="btn">${esc(cta.label)}</a></p>` : ''}
          ${footnote ? `<p style="font-size:.85rem;color:#64748B">${esc(footnote)}</p>` : ''}
        `);
    const text = [greeting, intro, ...sections.flatMap(section => [section.title, ...section.items.map(item => `- ${item.name}${item.detail ? ` (${item.detail})` : ''}: ${item.url}`)]), cta ? `${cta.label}: ${cta.href}` : '', footnote || ''].filter(Boolean).join('\n');
    return sendEmail({ to, subject, html, text });
}

async function sendTeamInvite({ to, companyName, inviterName, joinUrl, days }) {
    return sendEmail({
        to, subject: `${companyName} invited you to their EVOGOVCON team`,
        html: wrap(`
          <p>Hi,</p>
          <p>${esc(inviterName)} invited you to join <strong>${esc(companyName)}</strong> on EVOGOVCON, where prime contractors find and invite small businesses and skilled labor for their bids.</p>
          <p>You'll sign in with this email address and your own password, and work in the company's Prime dashboard.</p>
          <p><a href="${esc(joinUrl)}" class="btn">Accept invitation</a></p>
          <p style="font-size:.85rem;color:#64748B">This link expires in ${days} days. If you weren't expecting it, you can ignore this email.</p>
        `),
        text: `${inviterName} invited you to join ${companyName} on EVOGOVCON. Accept within ${days} days: ${joinUrl}`,
    });
}

module.exports = {
    esc,
    sendEmail,
    sendDigest,
    sendTeamInvite,
    sendWorkerWelcome,
    sendBusinessWelcome,
    sendPrimeWelcomePending,
    sendPrimeApproved,
    sendPrimeDenied,
    sendAdminNewPrime,
    sendConnectionRequest,
    sendConnectionAccepted,
    sendChecklistMilestone,
    sendPasswordReset,
};
