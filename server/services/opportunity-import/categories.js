'use strict';

// Map a NAICS code onto the site's existing opportunity categories.
const RULES = [
    [/^(237130|517311|517111|517112)/, 'fiber-broadband', 'Fiber & Broadband'],
    [/^238210/, 'electrical', 'Electrical & Power Systems'],
    [/^(2373|238110|238120|238190|2379)/, 'concrete-cement', 'Concrete, Civil & Bridge'],
    [/^(517|334220)/, 'cell-site-tech', 'Cell Site & Tower Tech'],
    [/^(4841|4842)/, 'cdl-trucking', 'CDL Freight & Heavy Haul'],
    [/^(3323|238120)/, 'welding-fabrication', 'Structural Welding & Fabrication'],
    [/^(238910|2371)/, 'heavy-civil-equipment', 'Heavy Civil & Directional Boring'],
    [/^238220/, 'plumbing-hvac', 'Commercial Mechanical & HVAC'],
    [/^(541512|541513|541519|238290)/, 'structured-cabling', 'Structured Cabling & Low-Voltage'],
    [/^(5416|562|5417)/, 'environmental', 'Environmental Services & NEPA']
];

function categorize(naics, fallbackName = 'General Solicitation') {
    const code = String(naics || '');
    for (const [re, category, category_name] of RULES) if (re.test(code)) return { category, category_name };
    return { category: 'general', category_name: fallbackName };
}

module.exports = { categorize };
