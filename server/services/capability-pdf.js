'use strict';

const PDFDocument = require('pdfkit');
const { cleanCertifications } = require('./capability-parser');
const matching = require('./naics-matching');

const RADIUS_LABELS = {
    local: 'Local (within 50 miles)',
    regional: 'Regional (statewide)',
    statewide: 'Regional (statewide)',
    national: 'National'
};

/**
 * Generates a formatted 1-page Capability Statement PDF buffer for a business profile.
 * Uses real selectable PDF text so downstream parsers and prime contractors can search/copy all fields.
 */
function generateBusinessCapabilityPdf(business = {}, naicsDescriptions = {}) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'LETTER', margin: 46 });
        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        const companyName = String(business.company_name || 'Business Profile').trim();
        const entityRaw = String(business.business_type || business.entity_type || '').trim();
        const entityLabel = entityRaw ? entityRaw.replace(/_/g, ' ').toUpperCase() : '';
        const years = Number(business.years_in_business) > 0 ? `${Number(business.years_in_business)} Years in Business` : '';
        const subtitle = [entityLabel, years].filter(Boolean).join(' • ');

        // Header
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(20).text(companyName, { continued: false });
        if (subtitle) {
            doc.moveDown(0.15).fillColor('#475569').font('Helvetica').fontSize(10).text(subtitle);
        }
        doc.moveDown(0.2).fillColor('#0891B2').font('Helvetica-Bold').fontSize(9).text('CAPABILITY STATEMENT  |  EVOGOVCON');

        const ruleY = doc.y + 6;
        doc.moveTo(46, ruleY).lineTo(566, ruleY).lineWidth(2).strokeColor('#06B6D4').stroke();
        doc.y = ruleY + 12;

        // Contact & Registration Data Box
        const boxTop = doc.y;
        doc.save();
        doc.rect(46, boxTop, 520, 74).fill('#F8FAFC');
        doc.moveTo(46, boxTop).lineTo(46, boxTop + 74).lineWidth(3).strokeColor('#06B6D4').stroke();
        doc.restore();

        const locParts = [business.city, business.state].filter(Boolean).join(', ');
        const locationText = locParts ? `${locParts}${business.zip ? ' ' + business.zip : ''}` : '—';
        const samStatus = business.sam_registered === 'yes'
            ? 'Active'
            : (business.sam_registered === 'needs_help' || business.sam_registered === 'pending' ? 'In Progress' : 'Not Registered');

        const drawCell = (x, y, label, val) => {
            doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(7.5).text(label.toUpperCase(), x, y, { width: 162 });
            doc.fillColor('#0F172A').font('Helvetica').fontSize(9.5).text(String(val || '—'), x, y + 10, { width: 162, ellipsis: true });
        };

        drawCell(58, boxTop + 10, 'Primary Contact', business.contact_name || '—');
        drawCell(228, boxTop + 10, 'Phone', business.phone || '—');
        drawCell(398, boxTop + 10, 'Email', business.email || '—');

        drawCell(58, boxTop + 42, 'Location', locationText);
        drawCell(228, boxTop + 42, 'SAM.gov UEI', business.sam_uei || 'Pending Registration');
        drawCell(398, boxTop + 42, 'SAM.gov Status', samStatus);

        doc.y = boxTop + 88;

        const sectionHeader = (title) => {
            doc.fillColor('#0891B2').font('Helvetica-Bold').fontSize(10).text(title.toUpperCase());
            const y = doc.y + 2;
            doc.moveTo(46, y).lineTo(566, y).lineWidth(0.75).strokeColor('#E2E8F0').stroke();
            doc.y = y + 7;
        };

        // Core Capabilities
        sectionHeader('Core Capabilities');
        const coreDesc = String(business.service_description || '').trim() || 'Government contracting and commercial subcontracting services.';
        doc.fillColor('#1E293B').font('Helvetica').fontSize(10).text(coreDesc.slice(0, 1200), { lineGap: 2 });
        doc.moveDown(0.8);

        // Service Area
        const areaLabel = String(business.service_area || RADIUS_LABELS[business.service_radius] || '').trim();
        if (areaLabel) {
            sectionHeader('Service Area');
            doc.fillColor('#1E293B').font('Helvetica').fontSize(10).text(areaLabel);
            doc.moveDown(0.8);
        }

        // Certifications
        sectionHeader('Certifications & Designations');
        const certs = cleanCertifications(business.certifications);
        if (certs.length) {
            doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(certs.map(c => c.toUpperCase()).join('  •  '));
        } else {
            doc.fillColor('#64748B').font('Helvetica').fontSize(9.5).text('No certifications listed on file.');
        }
        doc.moveDown(0.8);

        // NAICS Codes
        sectionHeader('NAICS Codes');
        const naicsList = matching.codes(business.naics_codes);
        if (naicsList.length) {
            for (const code of naicsList.slice(0, 14)) {
                const desc = naicsDescriptions[String(code)] || '';
                doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5).text(String(code), 46, doc.y, { continued: Boolean(desc) });
                if (desc) {
                    doc.fillColor('#334155').font('Helvetica').fontSize(9.5).text(`  —  ${desc}`);
                }
                doc.moveDown(0.2);
            }
        } else {
            doc.fillColor('#64748B').font('Helvetica').fontSize(9.5).text('No NAICS codes listed on file.');
        }

        // Footer
        const footerY = 720;
        if (doc.y < footerY - 12) {
            doc.moveTo(46, footerY).lineTo(566, footerY).lineWidth(1).strokeColor('#06B6D4').stroke();
            const dateStr = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
            doc.fillColor('#64748B').font('Helvetica').fontSize(8)
                .text(`EVOGOVCON — Connect the Contract. Build the Future.  |  Generated ${dateStr}`, 46, footerY + 6, { width: 520, align: 'between' });
        }

        doc.end();
    });
}

module.exports = { generateBusinessCapabilityPdf };
