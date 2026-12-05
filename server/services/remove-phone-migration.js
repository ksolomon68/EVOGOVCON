'use strict';

// One-time, idempotent removal of the public phone number (and switch of the
// public contact email to info@evobrand.net) in CMS content
// that was already copied into the cms_content table. The content/*.json
// files carry the same change for environments that haven't seeded yet.

const PHONE = '214-531-4427';

module.exports = async db => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [marker] = await connection.execute("INSERT IGNORE INTO app_migrations (name) VALUES ('remove-public-phone-v1')");
        if (marker.affectedRows) {
            const [rows] = await connection.execute("SELECT content_key, data FROM cms_content WHERE content_key IN ('global.json','pages/contact.json') AND deleted = FALSE FOR UPDATE");
            for (const row of rows) {
                const value = JSON.parse(row.data);
                if (row.content_key === 'global.json' && value.site) {
                    delete value.site.contactPhone;
                    delete value.site.contactPhoneHours;
                }
                let json = JSON.stringify(value);
                // Contact page copy: drop the phone and hours lines.
                json = json
                    .replace(/Operations Line: 214-531-4427\\n(Hours:[^"\\]*\\n)?/g, 'Or use the contact form on this page.\\n')
                    .split(PHONE).join('');
                if (json !== row.data) {
                    await connection.execute('UPDATE cms_content SET data = ? WHERE content_key = ?', [json, row.content_key]);
                }
            }
        }
        // Public contact email now matches where the contact form is sent.
        const [emailMarker] = await connection.execute("INSERT IGNORE INTO app_migrations (name) VALUES ('public-contact-email-v1')");
        if (emailMarker.affectedRows) {
            const [rows] = await connection.execute("SELECT content_key, data FROM cms_content WHERE content_key IN ('global.json','pages/contact.json') AND deleted = FALSE FOR UPDATE");
            for (const row of rows) {
                const json = row.data.split('info@evoconnect.evobrand.net').join('info@evobrand.net');
                if (json !== row.data) await connection.execute('UPDATE cms_content SET data = ? WHERE content_key = ?', [json, row.content_key]);
            }
        }
        // Technical-support email also moves to info@evobrand.net.
        const [supportMarker] = await connection.execute("INSERT IGNORE INTO app_migrations (name) VALUES ('public-support-email-v1')");
        if (supportMarker.affectedRows) {
            const [rows] = await connection.execute("SELECT content_key, data FROM cms_content WHERE deleted = FALSE AND data LIKE '%support@evoconnect.evobrand.net%' FOR UPDATE");
            for (const row of rows) {
                await connection.execute('UPDATE cms_content SET data = ? WHERE content_key = ?', [row.data.split('support@evoconnect.evobrand.net').join('info@evobrand.net'), row.content_key]);
            }
        }
        await connection.commit();
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
};
