'use strict';

function safeArray(val) {
    if (Array.isArray(val)) return val;
    if (typeof val === 'string' && val.trim()) {
        try {
            const parsed = JSON.parse(val);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    return [];
}

const SAM_PREP_STEPS = [
    {
        step: 1,
        title: 'Gather Required Business Info First',
        detail: 'Before starting on SAM.gov, have your legal business name & address (exactly as registered with the IRS), EIN/TIN, business start date, and business bank routing & account numbers ready for EFT.'
    },
    {
        step: 2,
        title: 'Create a Login.gov Account & Request Your UEI',
        detail: 'Sign in at SAM.gov using Login.gov (free). Request your 12-character Unique Entity Identifier (UEI) — this replaced DUNS and is required for all federal contracts and many subcontracts.'
    },
    {
        step: 3,
        title: 'Select NAICS Codes & Complete Core Data',
        detail: 'Enter your primary and secondary NAICS codes, business size standard, and physical address. SAM.gov will validate your entity and assign a CAGE Code.'
    },
    {
        step: 4,
        title: 'Complete Representations & Certifications',
        detail: 'Answer socioeconomic status, ownership, and federal compliance questions. Review and submit — activation typically takes 7–14 business days and is 100% free.'
    }
];

const CAPABILITY_SECTIONS = [
    { title: '1. Core Competencies', detail: '3–5 concise bullet points describing the exact trades, services, or deliverables your business provides.' },
    { title: '2. Past Performance', detail: '2–4 recent projects with client name, scope, dollar value, and completion year to prove reliability.' },
    { title: '3. Differentiators', detail: 'What sets you apart — safety record (EMR), bonding capacity, local presence, specialized equipment, or rapid mobilization.' },
    { title: '4. Company Data', detail: 'SAM.gov UEI, CAGE Code, primary NAICS codes, socioeconomic certifications (HUB, 8(a), WOSB, SDVOSB), and bonding/insurance limits.' },
    { title: '5. Point of Contact', detail: 'Direct decision-maker name, phone, email, website, and office location.' }
];

const CERTIFICATION_GUIDES = [
    { code: 'HUB (TX)', name: 'Texas HUB Certification', url: 'https://comptroller.texas.gov/purchasing/vendor/hub/', summary: 'Texas Comptroller Historically Underutilized Business designation for minority-, woman-, and service-disabled veteran-owned firms bidding across Texas agencies.' },
    { code: 'SB / DVBE (CA)', name: 'California SB & DVBE (Cal eProcure)', url: 'https://caleprocure.ca.gov/pages/sbdvbe-index.aspx', summary: 'California DGS Small Business (5% bid preference) and Disabled Veteran Business Enterprise certifications for Caltrans and state agencies.' },
    { code: 'MWBE / SDVOB (NY)', name: 'New York State MWBE & SDVOB', url: 'https://esd.ny.gov/doing-business-ny/mwbe', summary: 'Empire State Development MWBE and OGS Service-Disabled Veteran-Owned Business programs supporting NYS 30% MWBE and 6% SDVOB participation goals.' },
    { code: 'SBE / MWBE (NJ)', name: 'New Jersey SBE, MWBE & VOB (NJSTART)', url: 'https://www.njstart.gov/', summary: 'New Jersey Division of Revenue & Enterprise Services Small, Minority, Women, and Veteran Business registrations for NJ state and authority contracts.' },
    { code: 'MBE / VBE (FL)', name: 'Florida Certified Business Enterprise (OSD)', url: 'https://www.dms.myflorida.com/agency_administration/office_of_supplier_diversity_osd', summary: 'Florida Office of Supplier Diversity certification for woman-, veteran-, and minority-owned small businesses registered in MyFloridaMarketPlace.' },
    { code: '8(a)', name: 'SBA 8(a) Business Development', url: 'https://www.sba.gov/federal-contracting/contracting-assistance-programs/8a-business-development-program', summary: '9-year federal program for socially and economically disadvantaged small businesses, including sole-source eligibility.' },
    { code: 'HUBZone', name: 'SBA HUBZone', url: 'https://www.sba.gov/federal-contracting/contracting-assistance-programs/hubzone-program', summary: 'For businesses located in Historically Underutilized Business Zones with at least 35% HUBZone-resident employees.' },
    { code: 'WOSB', name: 'Women-Owned Small Business (WOSB)', url: 'https://www.sba.gov/federal-contracting/contracting-assistance-programs/women-owned-small-business-federal-contract-program', summary: 'Federal set-aside program for businesses at least 51% owned and controlled by women.' },
    { code: 'SDVOSB', name: 'Service-Disabled Veteran-Owned (SDVOSB)', url: 'https://veterans.certify.sba.gov/', summary: 'SBA VetCert program for businesses owned and controlled by service-disabled veterans.' }
];

const SUBCONTRACTOR_DOCS = [
    { name: 'IRS Form W-9', purpose: 'Required by every prime contractor before issuing a subcontract or vendor payment.' },
    { name: 'Certificate of Insurance (COI)', purpose: 'Proof of General Liability, Workers Comp, and Commercial Auto coverage.' },
    { name: 'Surety Bonding Letter', purpose: 'Shows your single-project and aggregate bonding capacity for larger public works.' },
    { name: 'Safety & Trade Licenses', purpose: 'OSHA 10/30, state trade licenses, and EMR history.' }
];

function evaluateReadiness(business = {}, hasUploadedCapDoc = false, checklistByTrack = {}) {
    const certs = safeArray(business.certifications);
    const naics = safeArray(business.naics_codes);

    const hasProfile = Boolean(
        business.company_name &&
        business.contact_name &&
        business.phone &&
        business.city &&
        business.state &&
        business.service_description
    );
    const hasNaics = naics.length > 0;
    const samStatus = business.sam_registered || 'no';
    const hasUei = Boolean(business.sam_uei && String(business.sam_uei).trim().length >= 6);
    const samReady = samStatus === 'yes' && hasUei;
    const samPartial = samStatus === 'yes' || hasUei || samStatus === 'needs_help';
    const hasCapStatement = Boolean(hasUploadedCapDoc || business.capability_statement_generated_at);
    const hasCerts = certs.length > 0;

    const fedCount = Array.isArray(checklistByTrack.federal) ? checklistByTrack.federal.length : Object.keys(checklistByTrack.federal || {}).length;
    const stateCount = Array.isArray(checklistByTrack.state) ? checklistByTrack.state.length : Object.keys(checklistByTrack.state || {}).length;
    const subCount = Array.isArray(checklistByTrack.subcontractor) ? checklistByTrack.subcontractor.length : Object.keys(checklistByTrack.subcontractor || {}).length;
    const checklistTotal = fedCount + stateCount + subCount;
    const checklistReady = checklistTotal >= 12;
    const checklistPartial = checklistTotal >= 4;

    const pillars = [
        {
            key: 'profile',
            title: 'Business Profile & Trade Overview',
            weight: 20,
            earned: hasProfile ? 20 : 8,
            status: hasProfile ? 'ready' : 'in_progress',
            summary: hasProfile
                ? 'Company details, location, and service description are complete.'
                : 'Add your business type, service description, and full contact details.',
            actionLabel: hasProfile ? 'View Profile' : 'Complete Profile',
            actionHref: '/business/profile/edit'
        },
        {
            key: 'naics',
            title: 'NAICS Codes & Match Targeting',
            weight: 15,
            earned: hasNaics ? 15 : 0,
            status: hasNaics ? 'ready' : 'action_needed',
            summary: hasNaics
                ? `${naics.length} NAICS code${naics.length === 1 ? '' : 's'} active for automatic opportunity matching.`
                : 'Select at least one NAICS code so prime contractors and opportunities can match you.',
            actionLabel: hasNaics ? 'Manage NAICS' : 'Add NAICS Codes',
            actionHref: '/business/profile/edit#naics'
        },
        {
            key: 'sam',
            title: 'SAM.gov & UEI Registration',
            weight: 25,
            earned: samReady ? 25 : (samPartial ? 10 : 0),
            status: samReady ? 'ready' : (samPartial ? 'in_progress' : 'action_needed'),
            summary: samReady
                ? `Registered on SAM.gov (UEI: ${business.sam_uei}).`
                : (samStatus === 'yes'
                    ? 'Marked as SAM.gov registered — add your 12-character UEI below to verify.'
                    : 'Register for free on SAM.gov to receive your UEI and bid on federal contracts.'),
            actionLabel: samReady ? 'Update SAM.gov Info' : 'Prepare SAM.gov',
            actionHref: '#sam-prep'
        },
        {
            key: 'capability',
            title: 'Capability Statement',
            weight: 20,
            earned: hasCapStatement ? 20 : 0,
            status: hasCapStatement ? 'ready' : 'action_needed',
            summary: hasCapStatement
                ? (hasUploadedCapDoc ? 'Custom PDF capability statement uploaded and linked to your profile.' : 'One-page capability statement generated and ready to share.')
                : 'Generate a one-page capability statement or upload your own PDF for prime contractors.',
            actionLabel: hasCapStatement ? 'View / Update Statement' : 'Build Capability Statement',
            actionHref: '#capability-prep'
        },
        {
            key: 'certifications',
            title: 'Set-Aside & HUB Certifications',
            weight: 10,
            earned: hasCerts ? 10 : 0,
            status: hasCerts ? 'ready' : 'action_needed',
            summary: hasCerts
                ? `Listed certifications: ${certs.join(', ')}.`
                : 'Add any Small Business, HUB, 8(a), WOSB, HUBZone, or SDVOSB certifications you hold or plan to pursue.',
            actionLabel: hasCerts ? 'Update Certifications' : 'Review Certifications',
            actionHref: '#certifications-prep'
        },
        {
            key: 'compliance',
            title: 'Compliance & Subcontractor Packet',
            weight: 10,
            earned: checklistReady ? 10 : (checklistPartial ? 5 : 0),
            status: checklistReady ? 'ready' : (checklistPartial ? 'in_progress' : 'action_needed'),
            summary: `${checklistTotal} readiness checklist milestone${checklistTotal === 1 ? '' : 's'} completed across Federal, State, and Subcontractor tracks.`,
            actionLabel: 'Open Full Checklist',
            actionHref: '/business/checklist'
        }
    ];

    const score = Math.min(100, pillars.reduce((sum, p) => sum + p.earned, 0));
    const level = score >= 85 ? 'Contract Ready' : (score >= 55 ? 'Almost Ready' : 'Getting Started');
    const nextSteps = pillars.filter(p => p.status !== 'ready').slice(0, 3);

    return {
        score,
        level,
        pillars,
        nextSteps,
        hasUploadedCapDoc,
        hasGeneratedCap: Boolean(business.capability_statement_generated_at),
        samReady,
        checklistTotal
    };
}

module.exports = {
    SAM_PREP_STEPS,
    CAPABILITY_SECTIONS,
    CERTIFICATION_GUIDES,
    SUBCONTRACTOR_DOCS,
    evaluateReadiness
};
