'use strict';

// Dallas–Fort Worth–Arlington metro (11 counties) and the ZIP prefixes that
// cover it. Override counties with IMPORT_COUNTIES="Dallas,Tarrant,...".
const COUNTIES = (process.env.IMPORT_COUNTIES || 'Collin,Dallas,Denton,Ellis,Hunt,Kaufman,Rockwall,Johnson,Parker,Tarrant,Wise')
    .split(',').map(s => s.trim()).filter(Boolean);

const ZIP_PREFIXES = ['750', '751', '752', '753', '754', '760', '761', '762'];

const CITIES = new Set([
    'dallas', 'fort worth', 'arlington', 'plano', 'irving', 'garland', 'grand prairie', 'mckinney', 'frisco',
    'mesquite', 'denton', 'carrollton', 'richardson', 'lewisville', 'allen', 'flower mound', 'north richland hills',
    'mansfield', 'rowlett', 'euless', 'grapevine', 'bedford', 'desoto', 'cedar hill', 'wylie', 'keller',
    'coppell', 'rockwall', 'haltom city', 'burleson', 'the colony', 'little elm', 'prosper', 'southlake',
    'duncanville', 'lancaster', 'farmers branch', 'waxahachie', 'cleburne', 'weatherford', 'forney',
    'midlothian', 'terrell', 'greenville', 'decatur', 'addison', 'hurst', 'colleyville', 'saginaw',
    'benbrook', 'watauga', 'balch springs', 'sachse', 'murphy', 'anna', 'celina', 'princeton',
    'joint base naval air station fort worth', 'naval air station fort worth jrb', 'dfw airport', 'grand prairie'
]);

function inDfw({ zip, city, state }) {
    if (state && !/^(TX|TEXAS)$/i.test(String(state).trim())) return false;
    const z = String(zip || '').trim();
    if (/^\d{5}/.test(z)) return ZIP_PREFIXES.includes(z.slice(0, 3));
    return CITIES.has(String(city || '').trim().toLowerCase());
}

module.exports = { COUNTIES, ZIP_PREFIXES, inDfw };
