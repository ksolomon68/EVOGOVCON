'use strict';

// MySQL 8 lacks MariaDB's ADD COLUMN IF NOT EXISTS. Only pass schema constants.
module.exports = async function ensureColumn(db, table, column, definition) {
    const [rows] = await db.execute(
        'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
        [table, column]
    );
    if (rows.length) return;
    try {
        await db.execute(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
    } catch (err) {
        // Another app instance may have added it between the check and ALTER.
        if (err.code !== 'ER_DUP_FIELDNAME') throw err;
    }
};
