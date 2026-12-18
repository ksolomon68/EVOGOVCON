'use strict';
// Adds the Pro and Enterprise tools to plan descriptions already saved in the
// CMS and FAQ tables. Only text that still matches the previous default is
// replaced, so an administrator's own edits are kept.
const { migrate } = require('./claims-copy-migration');
module.exports = async db => {
    await migrate(db, { marker: 'plan-features-copy-v1', pairs: require('./data/plan-copy.json'), faqs: require('./data/plan-faq.json') });
    await migrate(db, { marker: 'team-seats-copy-v1', pairs: require('./data/team-copy.json'), faqs: require('./data/team-faq.json') });
};
