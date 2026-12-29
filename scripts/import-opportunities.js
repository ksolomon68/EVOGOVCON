'use strict';
// Run the regional opportunity import (TX, CA, NY, NJ, FL) once: node scripts/import-opportunities.js
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { initDatabase, getDb } = require('../server/database');
(async () => {
    await initDatabase();
    const results = await require('../server/services/opportunity-import').runAll(getDb());
    process.exitCode = results.every(r => r.ok) ? 0 : 1;
    setTimeout(() => process.exit(process.exitCode), 500);
})().catch(err => { console.error(err); process.exit(1); });
