'use strict';

// Core EVOGOVCON regional footprint: All of Texas, California, New York,
// New Jersey, and Florida. Override with IMPORT_STATES="TX,CA,NY,NJ,FL".
const DEFAULT_STATES = ['TX', 'CA', 'NY', 'NJ', 'FL'];

const STATE_NAMES = {
    TX: 'Texas',
    CA: 'California',
    NY: 'New York',
    NJ: 'New Jersey',
    FL: 'Florida'
};

const NAME_TO_CODE = Object.fromEntries(
    Object.entries(STATE_NAMES).map(([code, name]) => [name.toLowerCase(), code])
);

const STATE_PORTALS = {
    TX: {
        name: 'Texas',
        certLabel: 'Texas HUB',
        portalName: 'Texas SmartBuy / ESBD',
        agencyLabel: 'Texas Comptroller',
        certUrl: 'https://comptroller.texas.gov/purchasing/vendor/hub/'
    },
    CA: {
        name: 'California',
        certLabel: 'California SB / DVBE',
        portalName: 'Cal eProcure',
        agencyLabel: 'CA Dept. of General Services (DGS)',
        certUrl: 'https://caleprocure.ca.gov/pages/sbdvbe-index.aspx'
    },
    NY: {
        name: 'New York',
        certLabel: 'NYS MWBE / SDVOB',
        portalName: 'NYS Contract Reporter',
        agencyLabel: 'Empire State Development / OGS',
        certUrl: 'https://esd.ny.gov/doing-business-ny/mwbe'
    },
    NJ: {
        name: 'New Jersey',
        certLabel: 'NJ SBE / MWBE / VOB',
        portalName: 'NJSTART Vendor Portal',
        agencyLabel: 'NJ Selective Assistance Vendor Info (SAVI)',
        certUrl: 'https://www.njstart.gov/'
    },
    FL: {
        name: 'Florida',
        certLabel: 'Florida MBE / WBE / VBE',
        portalName: 'MyFloridaMarketPlace (MFMP)',
        agencyLabel: 'FL Office of Supplier Diversity (OSD)',
        certUrl: 'https://www.dms.myflorida.com/agency_administration/office_of_supplier_diversity_osd'
    }
};

function normalizeStateCode(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const upper = raw.toUpperCase();
    if (/^[A-Z]{2}$/.test(upper)) return upper;
    return NAME_TO_CODE[raw.toLowerCase()] || '';
}

function getImportStates(override) {
    const source = Array.isArray(override)
        ? override
        : String(override || process.env.IMPORT_STATES || DEFAULT_STATES.join(',')).split(',');
    const codes = [...new Set(source.map(normalizeStateCode).filter(Boolean))];
    return codes.length ? codes : [...DEFAULT_STATES];
}

function inCoveredState({ state }, allowedStates = DEFAULT_STATES) {
    const allowed = new Set(allowedStates.map(s => String(s).toUpperCase()));
    const code = normalizeStateCode(state);
    return Boolean(code && allowed.has(code));
}

module.exports = {
    DEFAULT_STATES,
    STATE_NAMES,
    STATE_PORTALS,
    normalizeStateCode,
    getImportStates,
    inCoveredState
};
