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
    // Enterprise team seats: teammates sign in with their own email and
    // password and act for the prime company.
    await db.execute(`CREATE TABLE IF NOT EXISTS prime_seats (
        id INT AUTO_INCREMENT PRIMARY KEY,
        prime_id INT NOT NULL,
        email VARCHAR(255) NOT NULL,
        name VARCHAR(255) NULL,
        password_hash VARCHAR(255) NULL,
        status ENUM('invited','active','removed') NOT NULL DEFAULT 'invited',
        invite_token_hash CHAR(64) NULL,
        invite_expires_at DATETIME NULL,
        invited_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        joined_at DATETIME NULL,
        removed_at DATETIME NULL,
        UNIQUE KEY seat_email (email),
        UNIQUE KEY seat_invite (invite_token_hash),
        KEY seat_prime (prime_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    // Which teammate acted, where it matters for the outreach report.
    await db.execute('ALTER TABLE saved_searches ADD COLUMN IF NOT EXISTS seat_id INT NULL').catch(() => {});
    await db.execute('ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_seat_id INT NULL').catch(() => {});
    await db.execute('ALTER TABLE role_connections ADD COLUMN IF NOT EXISTS requester_seat_id INT NULL').catch(() => {});
    await db.execute('ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS created_by_seat_id INT NULL').catch(() => {});
    await db.execute("ALTER TABLE password_reset_tokens MODIFY user_type ENUM('worker','business','prime','admin','prime_seat') NOT NULL").catch(() => {});
};
