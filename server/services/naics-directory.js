'use strict';
// Loads every 6-digit code of the 2022 NAICS standard into the naics_codes
// directory once, so members outside the hand-picked trade list (for example
// sector 51, Information) can choose their codes. Codes already in the
// directory keep their curated descriptions; a code an administrator deletes
// later is not brought back, because this runs only once.
const CODES = require('./data/naics-2022.json');
const MARKER = 'naics-2022-full-directory-v1';

module.exports = async db => {
    await db.execute('CREATE TABLE IF NOT EXISTS app_migrations (name VARCHAR(100) PRIMARY KEY) ENGINE=InnoDB');
    const [claimed] = await db.execute('INSERT IGNORE INTO app_migrations (name) VALUES (?)', [MARKER]);
    if (!claimed.affectedRows) return;
    const rows = Object.entries(CODES);
    try {
        for (let i = 0; i < rows.length; i += 200) {
            const batch = rows.slice(i, i + 200);
            await db.query('INSERT IGNORE INTO naics_codes (code, description, set_aside_eligible) VALUES ?',
                [batch.map(([code, description]) => [code, description, 1])]);
        }
    } catch (err) {
        // Let the next start try again.
        await db.execute('DELETE FROM app_migrations WHERE name = ?', [MARKER]).catch(() => {});
        throw err;
    }
    console.log(`EVOGOVCON DB: Added the 2022 NAICS directory (${rows.length} codes).`);
};
module.exports.CODES = CODES;
