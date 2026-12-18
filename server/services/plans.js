'use strict';
// A prime only gets a paid plan's features once Stripe confirms an active
// subscription; a tier chosen at sign-up without payment behaves as Basic.
const PAID_TIERS = new Set(['pro', 'enterprise']);
function effectiveTier(prime) {
    return prime && prime.subscription_status === 'active' && PAID_TIERS.has(prime.subscription_tier) ? prime.subscription_tier : 'basic';
}
// Pro and Enterprise: invite all matches, CSV export, new-match email alerts
// and per-posting insights. Administrators can use every feature.
function hasPaidFeatures(type, account) {
    if (type === 'admin') return true;
    return type === 'prime' && effectiveTier(account) !== 'basic';
}
// Enterprise only: outreach report and saved searches with a weekly email.
function hasEnterprise(type, account) {
    if (type === 'admin') return true;
    return type === 'prime' && effectiveTier(account) === 'enterprise';
}
// SQL condition (on a primes alias) for an active paid subscription.
const paidSql = (alias, tiers = ['pro', 'enterprise']) =>
    `${alias}.active = 1 AND ${alias}.subscription_status = 'active' AND ${alias}.subscription_tier IN (${tiers.map(t => `'${t}'`).join(',')})`;
module.exports = { effectiveTier, hasPaidFeatures, hasEnterprise, paidSql };
