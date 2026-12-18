'use strict';
// Tables behind the Pro and Enterprise features.
module.exports = async db => {
    await db.execute('ALTER TABLE primes ADD COLUMN IF NOT EXISTS match_alerts TINYINT NOT NULL DEFAULT 1').catch(() => {});
    // A posting is "baselined" the first time the alert job sees it: the
    // matches it already had are recorded without an email, so alerts only
    // cover members who match later.
    await db.execute(`CREATE TABLE IF NOT EXISTS match_alert_postings (
        opportunity_id VARCHAR(100) PRIMARY KEY,
        baselined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await db.execute(`CREATE TABLE IF NOT EXISTS match_alerts_sent (
        opportunity_id VARCHAR(100) NOT NULL,
        member_type VARCHAR(20) NOT NULL,
        member_id INT NOT NULL,
        emailed TINYINT NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (opportunity_id, member_type, member_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await db.execute(`CREATE TABLE IF NOT EXISTS saved_searches (
        id INT AUTO_INCREMENT PRIMARY KEY,
        prime_id INT NOT NULL,
        name VARCHAR(120) NOT NULL,
        kind ENUM('businesses','workers') NOT NULL,
        filters TEXT NOT NULL,
        weekly_email TINYINT NOT NULL DEFAULT 1,
        last_sent_at DATETIME NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY saved_prime (prime_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
};
