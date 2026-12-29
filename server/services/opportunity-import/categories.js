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

// Infer category and primary 6-digit NAICS codes from state/local solicitation text,
// DOT work descriptions, or contractor license classifications (e.g. Caltrans C-10, C-8, C-12).
const TEXT_RULES = [
    [/\b(?:fiber\s*optic|broadband|dark\s*fiber|telecom(?:munications)?|osp\s+conduit)\b/i, 'fiber-broadband', 'Fiber & Broadband', ['237130']],
    [/\b(?:C-10\b|electrical|substation|switchgear|generator|transformer|traffic\s+signal|signalization|highway\s+lighting|street\s+lighting|high\s+voltage|medium\s+voltage)\b/i, 'electrical', 'Electrical & Power Systems', ['238210']],
    [/\b(?:C-8\b|C-12\b|resurfacing|roadway|highway|paving|asphalt|\bHMA\b|cold\s+plane|bridge\s+(?:replacement|rehab|repair)|concrete|sidewalk|curb|culvert|guardrail|\bMBGR\b|\bADA\s+facilities)\b/i, 'concrete-cement', 'Concrete, Civil & Bridge', ['237310']],
    [/\b(?:cell\s+site|wireless\s+tower|antenna|microwave\s+link|radio\s+tower|\bDAS\b)\b/i, 'cell-site-tech', 'Cell Site & Tower Tech', ['517311']],
    [/\b(?:freight|heavy\s+haul|trucking|drayage|hauling\s+services)\b/i, 'cdl-trucking', 'CDL Freight & Heavy Haul', ['484110']],
    [/\b(?:C-51\b|structural\s+steel|welding|metal\s+fabrication|ironwork)\b/i, 'welding-fabrication', 'Structural Welding & Fabrication', ['332312']],
    [/\b(?:directional\s+boring|\bHDD\b|excavation|earthwork|trenching|grading|demolition|dredging|detention\s+basin|stormwater\s+basin)\b/i, 'heavy-civil-equipment', 'Heavy Civil & Directional Boring', ['238910']],
    [/\b(?:C-20\b|C-36\b|\bHVAC\b|plumbing|boiler|chiller|mechanical\s+piping|water\s+main|sewer\s+main|sanitary\s+sewer)\b/i, 'plumbing-hvac', 'Commercial Mechanical & HVAC', ['238220']],
    [/\b(?:structured\s+cabling|low[- ]voltage|cat\s*6|cybersecurity|software|cloud|network\s+infrastructure|\bERP\b|IT\s+(?:services|consulting))\b/i, 'structured-cabling', 'Structured Cabling & Low-Voltage', ['541512']],
    [/\b(?:environmental|remediation|abatement|asbestos|lead\s+paint|hazardous\s+waste|\bNEPA\b|wetland)\b/i, 'environmental', 'Environmental Services & NEPA', ['541620']],
    [/\b(?:C-39\b|roof\s+(?:repair|replacement|restoration)|roofing)\b/i, 'general', 'Roofing & Building Envelope', ['238160']],
    [/\b(?:drainage|water\s+treatment|wastewater|pump\s+station)\b/i, 'heavy-civil-equipment', 'Heavy Civil & Utility Infrastructure', ['237110']],
    [/\b(?:building\s+renovation|general\s+construction|facility\s+construction|courthouse|school\s+construction)\b/i, 'general', 'Commercial & Institutional Construction', ['236220']]
];

function classifyText(text, fallbackName = 'State & Local Solicitation') {
    const sample = String(text || '');
    for (const [re, category, category_name, naics] of TEXT_RULES) {
        if (re.test(sample)) return { category, category_name, naics };
    }
    return { category: 'general', category_name: fallbackName, naics: [] };
}

module.exports = { categorize, classifyText };
