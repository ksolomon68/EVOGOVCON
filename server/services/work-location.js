'use strict';
const states = { AL:'Alabama',AK:'Alaska',AZ:'Arizona',AR:'Arkansas',CA:'California',CO:'Colorado',CT:'Connecticut',DE:'Delaware',FL:'Florida',GA:'Georgia',HI:'Hawaii',ID:'Idaho',IL:'Illinois',IN:'Indiana',IA:'Iowa',KS:'Kansas',KY:'Kentucky',LA:'Louisiana',ME:'Maine',MD:'Maryland',MA:'Massachusetts',MI:'Michigan',MN:'Minnesota',MS:'Mississippi',MO:'Missouri',MT:'Montana',NE:'Nebraska',NV:'Nevada',NH:'New Hampshire',NJ:'New Jersey',NM:'New Mexico',NY:'New York',NC:'North Carolina',ND:'North Dakota',OH:'Ohio',OK:'Oklahoma',OR:'Oregon',PA:'Pennsylvania',RI:'Rhode Island',SC:'South Carolina',SD:'South Dakota',TN:'Tennessee',TX:'Texas',UT:'Utah',VT:'Vermont',VA:'Virginia',WA:'Washington',WV:'West Virginia',WI:'Wisconsin',WY:'Wyoming',DC:'District of Columbia' };
const valid = code => typeof code === 'string' && Object.hasOwn(states, code);
function workStates({district, district_name}) {
    const key = String(district || '').trim().toUpperCase();
    if (key === 'DFW') return ['TX'];
    if (key === 'US') return ['US'];
    const codes = key.split(',');
    if (codes.every(valid)) return codes;
    // Old free-text locations: only trust a complete state or a trailing state.
    const label = String(district_name || '').trim().toUpperCase();
    const suffix = label.replace(/,?\s+\d{5}(?:-\d{4})?$/, '').split(',').pop().trim();
    if (valid(suffix)) return [suffix];
    const code = label.match(/(?:^|[ ,])([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/)?.[1];
    if (valid(code)) return [code];
    const full = Object.keys(states).find(k => states[k].toUpperCase() === suffix);
    return full ? [full] : [];
}
function inState(row, state) {
    const codes = workStates(row);
    return !state || codes.includes('US') || codes.includes(state);
}
module.exports = { states, workStates, inState, valid };
