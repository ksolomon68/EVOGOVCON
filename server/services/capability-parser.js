'use strict';

const zlib = require('zlib');
const matching = require('./naics-matching');

const MAX_INFLATED_BYTES = 16 * 1024 * 1024;

const US_STATES = new Set([
    'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA',
    'KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ',
    'NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT',
    'VA','WA','WV','WI','WY','DC'
]);

const STATE_NAME_TO_CODE = {
    'alabama': 'AL', 'alaska': 'AK', 'arizona': 'AZ', 'arkansas': 'AR', 'california': 'CA',
    'colorado': 'CO', 'connecticut': 'CT', 'delaware': 'DE', 'florida': 'FL', 'georgia': 'GA',
    'hawaii': 'HI', 'idaho': 'ID', 'illinois': 'IL', 'indiana': 'IN', 'iowa': 'IA',
    'kansas': 'KS', 'kentucky': 'KY', 'louisiana': 'LA', 'maine': 'ME', 'maryland': 'MD',
    'massachusetts': 'MA', 'michigan': 'MI', 'minnesota': 'MN', 'mississippi': 'MS', 'missouri': 'MO',
    'montana': 'MT', 'nebraska': 'NE', 'nevada': 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
    'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', 'ohio': 'OH',
    'oklahoma': 'OK', 'oregon': 'OR', 'pennsylvania': 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
    'south dakota': 'SD', 'tennessee': 'TN', 'texas': 'TX', 'utah': 'UT', 'vermont': 'VT',
    'virginia': 'VA', 'washington': 'WA', 'west virginia': 'WV', 'wisconsin': 'WI', 'wyoming': 'WY',
    'district of columbia': 'DC'
};

const NAICS_SECTORS = new Set([
    '11','21','22','23','31','32','33','42','44','45','48','49',
    '51','52','53','54','55','56','61','62','71','72','81','92'
]);

const FULL_STATE_REGEX = new RegExp(
    `([A-Z][A-Za-z .'-]{1,42}),\\s*(${Object.keys(STATE_NAME_TO_CODE).join('|')})(?:\\s+(\\d{5}(?:-\\d{4})?))?\\b`,
    'i'
);

const WIN_ANSI_EXTRAS = {
    0x80: '€', 0x82: '‚', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡',
    0x89: '‰', 0x8b: '‹', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”',
    0x95: '•', 0x96: '–', 0x97: '—', 0x99: '™', 0x9b: '›'
};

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

// Placeholder answers such as "None yet" are not certifications.
const CERT_PLACEHOLDERS = new Set(['none', 'none yet', 'n/a', 'na']);
function cleanCertifications(val) {
    const list = Array.isArray(val) ? val : (val ? (typeof val === 'string' && val.trim().startsWith('[') ? safeArray(val) : [val]) : []);
    const seen = new Set();
    const out = [];
    for (const item of list) {
        const v = String(item || '').trim().toLowerCase();
        if (!v || CERT_PLACEHOLDERS.has(v) || seen.has(v)) continue;
        seen.add(v);
        out.push(v);
    }
    return out;
}

// ── Profile Completion Calculators ────────────────────────────────────────────

function evaluateBusinessCompletion(b = {}, hasCapabilityDoc = false) {
    const certs = cleanCertifications(b.certifications);
    const naics = matching.codes(b.naics_codes);
    const hasCap = Boolean(hasCapabilityDoc || b.capability_statement_generated_at);
    const items = [
        { key: 'company_name', label: 'Company name', done: Boolean(b.company_name && String(b.company_name).trim()) },
        { key: 'contact_name', label: 'Primary contact', done: Boolean(b.contact_name && String(b.contact_name).trim()) },
        { key: 'email', label: 'Email address', done: Boolean(b.email && String(b.email).trim()) },
        { key: 'phone', label: 'Phone number', done: Boolean(b.phone && String(b.phone).trim() && String(b.phone).trim() !== '0') },
        { key: 'business_type', label: 'Business entity type', done: Boolean(b.business_type && String(b.business_type).trim()) },
        { key: 'certifications', label: 'Certifications', done: certs.length > 0 },
        { key: 'sam_registered', label: 'SAM.gov status', done: Boolean(b.sam_registered && String(b.sam_registered).trim()) },
        { key: 'naics_codes', label: 'NAICS codes', done: naics.length > 0 },
        { key: 'service_description', label: 'Core capabilities description', done: Boolean(b.service_description && String(b.service_description).trim()) },
        { key: 'city', label: 'City', done: Boolean(b.city && String(b.city).trim()) },
        { key: 'state', label: 'State', done: Boolean(b.state && String(b.state).trim()) },
        { key: 'zip', label: 'ZIP code', done: Boolean(b.zip && String(b.zip).trim()) },
        { key: 'service_radius', label: 'Service radius', done: Boolean(b.service_radius && String(b.service_radius).trim()) },
        { key: 'capability_statement', label: 'Capability Statement PDF', done: hasCap }
    ];
    const completed = items.filter(i => i.done).length;
    const pct = Math.round((completed / items.length) * 100);
    return {
        pct,
        completed,
        total: items.length,
        missing: items.filter(i => !i.done).map(i => i.label),
        items
    };
}

function evaluateWorkerCompletion(w = {}, hasCapabilityDoc = false) {
    const skills = safeArray(w.skills);
    const certs = safeArray(w.certifications);
    const hasResume = Boolean(hasCapabilityDoc || (w.resume_path && String(w.resume_path).trim()));
    const items = [
        { key: 'full_name', label: 'Full name', done: Boolean(w.full_name && String(w.full_name).trim()) },
        { key: 'email', label: 'Email address', done: Boolean(w.email && String(w.email).trim()) },
        { key: 'phone', label: 'Phone number', done: Boolean(w.phone && String(w.phone).trim() && String(w.phone).trim() !== '0') },
        { key: 'trade_category', label: 'Trade classification', done: Boolean(w.trade_category && String(w.trade_category).trim()) },
        { key: 'skills', label: 'Skills', done: skills.length > 0 },
        { key: 'certifications', label: 'Certifications', done: certs.length > 0 },
        { key: 'years_experience', label: 'Years of experience', done: w.years_experience !== null && w.years_experience !== undefined && Number(w.years_experience) > 0 },
        { key: 'sam_registered', label: 'SAM.gov status', done: Boolean(w.sam_registered && String(w.sam_registered).trim()) },
        { key: 'business_entity', label: 'Business entity', done: Boolean(w.business_entity && w.business_entity !== 'none') },
        { key: 'city', label: 'City', done: Boolean(w.city && String(w.city).trim()) },
        { key: 'state', label: 'State', done: Boolean(w.state && String(w.state).trim()) },
        { key: 'zip', label: 'ZIP code', done: Boolean(w.zip && String(w.zip).trim()) },
        { key: 'travel_willingness', label: 'Travel availability', done: Boolean(w.travel_willingness && String(w.travel_willingness).trim()) },
        { key: 'resume', label: 'Resume PDF', done: hasResume }
    ];
    const completed = items.filter(i => i.done).length;
    const pct = Math.round((completed / items.length) * 100);
    return {
        pct,
        completed,
        total: items.length,
        missing: items.filter(i => !i.done).map(i => i.label),
        items
    };
}

function evaluatePrimeCompletion(p = {}, hasCapabilityDoc = false) {
    const naics = matching.codes(p.naics_codes);
    const items = [
        { key: 'company_name', label: 'Company name', done: Boolean(p.company_name && String(p.company_name).trim()) },
        { key: 'contact_name', label: 'Primary contact', done: Boolean(p.contact_name && String(p.contact_name).trim()) },
        { key: 'phone', label: 'Phone number', done: Boolean(p.phone && String(p.phone).trim() && String(p.phone).trim() !== '0') },
        { key: 'sam_uei', label: 'SAM.gov UEI', done: Boolean(p.sam_uei && String(p.sam_uei).trim() && String(p.sam_uei).trim() !== 'TEST') },
        { key: 'contract_vehicles', label: 'Contract vehicles', done: Boolean(p.contract_vehicles && String(p.contract_vehicles).trim()) },
        { key: 'naics_codes', label: 'NAICS codes', done: naics.length > 0 },
        { key: 'city', label: 'City', done: Boolean(p.city && String(p.city).trim()) },
        { key: 'state', label: 'State', done: Boolean(p.state && String(p.state).trim()) },
        { key: 'zip', label: 'ZIP code', done: Boolean(p.zip && String(p.zip).trim()) },
        { key: 'capability_statement', label: 'Capability Statement PDF', done: Boolean(hasCapabilityDoc) }
    ];
    const completed = items.filter(i => i.done).length;
    const pct = Math.round((completed / items.length) * 100);
    return {
        pct,
        completed,
        total: items.length,
        missing: items.filter(i => !i.done).map(i => i.label),
        items
    };
}

async function refreshProfileCompletion(db, userType, userId) {
    const [docs] = await db.execute(
        'SELECT id FROM capability_documents WHERE owner_type = ? AND owner_id = ? LIMIT 1',
        [userType, userId]
    );
    const hasDoc = docs.length > 0;

    if (userType === 'business') {
        const [rows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [userId]);
        if (!rows.length) return { pct: 0, missing: [], completed: 0, total: 14 };
        const summary = evaluateBusinessCompletion(rows[0], hasDoc);
        await db.execute('UPDATE businesses SET profile_pct = ? WHERE id = ?', [summary.pct, userId]);
        return summary;
    }
    if (userType === 'worker') {
        const [rows] = await db.execute('SELECT * FROM workers WHERE id = ?', [userId]);
        if (!rows.length) return { pct: 0, missing: [], completed: 0, total: 14 };
        const summary = evaluateWorkerCompletion(rows[0], hasDoc);
        await db.execute('UPDATE workers SET profile_pct = ? WHERE id = ?', [summary.pct, userId]);
        return summary;
    }
    if (userType === 'prime') {
        const [rows] = await db.execute('SELECT * FROM primes WHERE id = ?', [userId]);
        if (!rows.length) return { pct: 0, missing: [], completed: 0, total: 10 };
        return evaluatePrimeCompletion(rows[0], hasDoc);
    }
    return { pct: 100, missing: [], completed: 1, total: 1 };
}

// ── Pure Node.js PDF Text Extractor ───────────────────────────────────────────

function decodeAsciiHex(buf) {
    const hex = buf.toString('latin1').replace(/\s+/g, '').replace(/>.*$/, '');
    const padded = hex.length % 2 === 1 ? hex + '0' : hex;
    return Buffer.from(padded, 'hex');
}

function decodeAscii85(buf) {
    const str = buf.toString('latin1');
    const out = [];
    let tuple = [];
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === '~' && str[i + 1] === '>') break;
        if (/\s/.test(ch)) continue;
        if (ch === 'z' && tuple.length === 0) {
            out.push(0, 0, 0, 0);
            continue;
        }
        const code = ch.charCodeAt(0);
        if (code < 33 || code > 117) continue;
        tuple.push(code - 33);
        if (tuple.length === 5) {
            let val = 0;
            for (const d of tuple) val = val * 85 + d;
            out.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
            tuple = [];
        }
    }
    if (tuple.length > 1) {
        const n = tuple.length;
        while (tuple.length < 5) tuple.push(84);
        let val = 0;
        for (const d of tuple) val = val * 85 + d;
        const bytes = [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
        for (let j = 0; j < n - 1; j++) out.push(bytes[j]);
    }
    return Buffer.from(out);
}

function inflateSafe(buf) {
    const trimmed = (buf.length >= 2 && buf[buf.length - 2] === 0x0d && buf[buf.length - 1] === 0x0a)
        ? buf.subarray(0, buf.length - 2)
        : (buf.length >= 1 && (buf[buf.length - 1] === 0x0a || buf[buf.length - 1] === 0x0d))
            ? buf.subarray(0, buf.length - 1)
            : buf;
    const opts = { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_INFLATED_BYTES };
    for (const candidate of [trimmed, buf]) {
        try { return zlib.inflateSync(candidate, opts); } catch {}
        try { return zlib.inflateRawSync(candidate, opts); } catch {}
    }
    return null;
}

function decodeStreamBytes(dictStr, rawBytes) {
    const filterMatch = dictStr.match(/\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/);
    if (!filterMatch) return rawBytes;
    const filters = [...filterMatch[1].matchAll(/\/([A-Za-z0-9]+)/g)].map(m => m[1]);
    let data = rawBytes;
    for (const f of filters) {
        if (f === 'ASCIIHexDecode' || f === 'AHx') {
            data = decodeAsciiHex(data);
        } else if (f === 'ASCII85Decode' || f === 'A85') {
            data = decodeAscii85(data);
        } else if (f === 'FlateDecode' || f === 'Fl') {
            const inflated = inflateSafe(data);
            if (!inflated) return null;
            data = inflated;
        } else {
            // Unsupported binary filter (e.g., DCTDecode image stream)
            return null;
        }
    }
    return data;
}

function hexToUnicodeString(hexStr) {
    const clean = hexStr.replace(/\s+/g, '');
    if (!clean) return '';
    if (clean.length <= 4) {
        const cp = parseInt(clean, 16);
        return Number.isNaN(cp) ? '' : String.fromCodePoint(cp);
    }
    let out = '';
    for (let i = 0; i + 3 < clean.length; i += 4) {
        const code = parseInt(clean.slice(i, i + 4), 16);
        if (!Number.isNaN(code)) out += String.fromCharCode(code);
    }
    return out;
}

function parseToUnicodeCMap(cmapText) {
    const map = new Map();
    const keyLengths = new Set();

    for (const block of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
        const pairs = [...block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)];
        for (const p of pairs) {
            const srcHex = p[1].toUpperCase();
            const code = parseInt(srcHex, 16);
            const byteLen = Math.max(1, Math.ceil(srcHex.length / 2));
            keyLengths.add(byteLen);
            map.set(`${byteLen}:${code}`, hexToUnicodeString(p[2]));
        }
    }

    for (const block of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
        const lines = block[1];
        const rangeRegex = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g;
        for (const m of lines.matchAll(rangeRegex)) {
            const startHex = m[1].toUpperCase();
            const start = parseInt(startHex, 16);
            const end = parseInt(m[2], 16);
            const byteLen = Math.max(1, Math.ceil(startHex.length / 2));
            keyLengths.add(byteLen);
            if (end < start || end - start > 4096) continue;

            if (m[3]) {
                let targetBase = parseInt(m[3], 16);
                for (let c = start; c <= end; c++, targetBase++) {
                    map.set(`${byteLen}:${c}`, String.fromCodePoint(targetBase));
                }
            } else if (m[4]) {
                const items = [...m[4].matchAll(/<([0-9A-Fa-f]+)>/g)].map(x => hexToUnicodeString(x[1]));
                for (let c = start, idx = 0; c <= end && idx < items.length; c++, idx++) {
                    map.set(`${byteLen}:${c}`, items[idx]);
                }
            }
        }
    }

    if (!map.size) return null;
    const preferTwoByte = keyLengths.has(2) && !keyLengths.has(1);
    return { map, preferTwoByte, keyLengths };
}

function decodeWinAnsiBytes(bytes) {
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        let out = '';
        for (let i = 2; i + 1 < bytes.length; i += 2) {
            out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
        }
        return out;
    }
    // Check 2-byte big-endian ASCII (0x00 'A' 0x00 'B' ...)
    if (bytes.length >= 4 && bytes.length % 2 === 0) {
        let zeroHigh = 0;
        const pairs = bytes.length / 2;
        for (let i = 0; i < bytes.length; i += 2) {
            if (bytes[i] === 0x00 && bytes[i + 1] >= 0x09 && bytes[i + 1] <= 0x7e) zeroHigh++;
        }
        if (zeroHigh / pairs >= 0.8) {
            let out = '';
            for (let i = 0; i < bytes.length; i += 2) {
                const code = (bytes[i] << 8) | bytes[i + 1];
                if (code > 0) out += String.fromCharCode(code);
            }
            return out;
        }
    }
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b === 0x00) continue;
        if (WIN_ANSI_EXTRAS[b]) out += WIN_ANSI_EXTRAS[b];
        else out += String.fromCharCode(b);
    }
    return out;
}

function decodeBytesWithCMap(bytes, cmap) {
    if (!cmap) return decodeWinAnsiBytes(bytes);
    if (cmap.preferTwoByte && bytes.length >= 2 && bytes.length % 2 === 0) {
        let out = '';
        let hits = 0;
        for (let i = 0; i + 1 < bytes.length; i += 2) {
            const code = (bytes[i] << 8) | bytes[i + 1];
            const mapped = cmap.map.get(`2:${code}`);
            if (mapped !== undefined) {
                out += mapped;
                hits++;
            } else if (code >= 0x20 && code <= 0x7e) {
                out += String.fromCharCode(code);
            }
        }
        if (hits > 0) return out;
    }
    let out = '';
    let i = 0;
    while (i < bytes.length) {
        if (cmap.keyLengths.has(2) && i + 1 < bytes.length) {
            const code2 = (bytes[i] << 8) | bytes[i + 1];
            const mapped2 = cmap.map.get(`2:${code2}`);
            if (mapped2 !== undefined) {
                out += mapped2;
                i += 2;
                continue;
            }
        }
        const b = bytes[i];
        const mapped1 = cmap.map.get(`1:${b}`);
        if (mapped1 !== undefined) {
            out += mapped1;
        } else if (WIN_ANSI_EXTRAS[b]) {
            out += WIN_ANSI_EXTRAS[b];
        } else if (b >= 0x09) {
            out += String.fromCharCode(b);
        }
        i++;
    }
    return out;
}

function parseLiteralPdfBytes(str, startIdx) {
    // str[startIdx] === '('
    const bytes = [];
    let depth = 0;
    let i = startIdx + 1;
    while (i < str.length) {
        const ch = str[i];
        if (ch === '\\') {
            i++;
            if (i >= str.length) break;
            const next = str[i];
            if (next === 'n') { bytes.push(0x0a); i++; }
            else if (next === 'r') { bytes.push(0x0d); i++; }
            else if (next === 't') { bytes.push(0x09); i++; }
            else if (next === 'b') { bytes.push(0x08); i++; }
            else if (next === 'f') { bytes.push(0x0c); i++; }
            else if (next === '\r') {
                if (str[i + 1] === '\n') i += 2;
                else i++;
            } else if (next === '\n') {
                i++;
            } else if (next >= '0' && next <= '7') {
                let oct = next;
                if (str[i + 1] >= '0' && str[i + 1] <= '7') { oct += str[++i]; }
                if (str[i + 1] >= '0' && str[i + 1] <= '7') { oct += str[++i]; }
                bytes.push(parseInt(oct, 8) & 0xff);
                i++;
            } else {
                bytes.push(next.charCodeAt(0) & 0xff);
                i++;
            }
        } else if (ch === '(') {
            depth++;
            bytes.push(0x28);
            i++;
        } else if (ch === ')') {
            if (depth === 0) {
                i++;
                break;
            }
            depth--;
            bytes.push(0x29);
            i++;
        } else {
            bytes.push(ch.charCodeAt(0) & 0xff);
            i++;
        }
    }
    return { bytes: Buffer.from(bytes), nextIdx: i };
}

function parseHexPdfBytes(str, startIdx) {
    // str[startIdx] === '<' (and not '<<')
    let hex = '';
    let i = startIdx + 1;
    while (i < str.length && str[i] !== '>') {
        const ch = str[i];
        if ((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')) {
            hex += ch;
        }
        i++;
    }
    if (str[i] === '>') i++;
    if (hex.length % 2 === 1) hex += '0';
    return { bytes: Buffer.from(hex, 'hex'), nextIdx: i };
}

function decodeUtf16BeBytes(bytes, offset = 0) {
    let str = '';
    for (let i = offset; i + 1 < bytes.length; i += 2) {
        const code = (bytes[i] << 8) | bytes[i + 1];
        if (code !== 0) str += String.fromCharCode(code);
    }
    return str;
}

function parsePdfDictBlock(str, startIdx) {
    // str[startIdx..startIdx+1] === '<<'
    let i = startIdx + 2;
    let depth = 1;
    const len = str.length;
    while (i < len && depth > 0) {
        const ch = str[i];
        if (ch === '%') {
            while (i < len && str[i] !== '\n' && str[i] !== '\r') i++;
        } else if (ch === '(') {
            i = parseLiteralPdfBytes(str, i).nextIdx;
        } else if (ch === '<' && str[i + 1] === '<') {
            depth++;
            i += 2;
        } else if (ch === '>' && str[i + 1] === '>') {
            depth--;
            i += 2;
        } else if (ch === '<') {
            i = parseHexPdfBytes(str, i).nextIdx;
        } else {
            i++;
        }
    }
    return { raw: str.slice(startIdx + 2, Math.max(startIdx + 2, i - 2)), nextIdx: i };
}

function extractActualTextFromDict(dictBody) {
    const idx = dictBody.indexOf('/ActualText');
    if (idx === -1) return null;
    let i = idx + 11;
    while (i < dictBody.length && dictBody[i] <= ' ') i++;
    let bytes = null;
    if (dictBody[i] === '(') {
        bytes = parseLiteralPdfBytes(dictBody, i).bytes;
    } else if (dictBody[i] === '<' && dictBody[i + 1] !== '<') {
        bytes = parseHexPdfBytes(dictBody, i).bytes;
    }
    if (!bytes || !bytes.length) return null;
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        return decodeUtf16BeBytes(bytes, 2);
    }
    return decodeBytesWithCMap(bytes, null);
}

function skipInlineImage(str, afterBiIdx) {
    const len = str.length;
    let i = afterBiIdx;
    let dataStart = -1;
    while (i < len) {
        if (str[i] === '(') {
            i = parseLiteralPdfBytes(str, i).nextIdx;
            continue;
        }
        if (
            str[i] === 'I' &&
            str[i + 1] === 'D' &&
            (i === afterBiIdx || str[i - 1] <= ' ' || '/>]'.includes(str[i - 1])) &&
            (i + 2 >= len || str[i + 2] <= ' ')
        ) {
            dataStart = Math.min(len, i + 3);
            break;
        }
        i++;
    }
    if (dataStart === -1) return len;
    let j = dataStart;
    while (j < len) {
        if (
            str[j] === 'E' &&
            str[j + 1] === 'I' &&
            (j === 0 || str[j - 1] <= ' ') &&
            (j + 2 >= len || str[j + 2] <= ' ' || '/<([]%'.includes(str[j + 2]))
        ) {
            return j + 2;
        }
        j++;
    }
    return len;
}

function extractTextFromContentStream(contentStr, fontCMaps, fallbackCMap, globalFontMap = null) {
    let out = '';
    let currentFont = null;
    let currentFontSize = 10;
    let tmScale = 1;
    let lastX = null;
    let lastEndX = null;
    let lastY = null;
    const operands = [];
    const markedStack = [];

    const appendBreak = () => {
        if (out && !out.endsWith('\n')) out += '\n';
    };
    const appendSpace = () => {
        if (out && !/[\s\n]$/.test(out)) out += ' ';
    };
    const emitText = (txt) => {
        if (!txt) return;
        out += txt;
        const effSize = Math.max(4, currentFontSize * tmScale);
        if (lastEndX !== null) {
            lastEndX += txt.length * effSize * 0.44;
        }
        for (let m = markedStack.length - 1; m >= 0; m--) {
            markedStack[m].emitted = true;
        }
    };
    const decodeOperandBytes = (bytes, cmap) => {
        if (!cmap && bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
            return decodeUtf16BeBytes(bytes, 2);
        }
        return decodeBytesWithCMap(bytes, cmap);
    };
    const activeCMap = () => {
        if (currentFont && fontCMaps && fontCMaps.has(currentFont)) {
            return fontCMaps.get(currentFont);
        }
        if (currentFont && globalFontMap && globalFontMap.has(currentFont)) {
            return globalFontMap.get(currentFont);
        }
        return fallbackCMap || null;
    };

    let i = 0;
    const len = contentStr.length;

    while (i < len) {
        const outerStart = i;
        const ch = contentStr[i];
        if (ch <= ' ') { i++; continue; }
        if (ch === '%') {
            while (i < len && contentStr[i] !== '\n' && contentStr[i] !== '\r') i++;
            continue;
        }
        if (ch === '(') {
            const parsed = parseLiteralPdfBytes(contentStr, i);
            operands.push({ type: 'bytes', value: parsed.bytes });
            i = parsed.nextIdx > outerStart ? parsed.nextIdx : outerStart + 1;
            continue;
        }
        if (ch === '<' && contentStr[i + 1] === '<') {
            const dictParsed = parsePdfDictBlock(contentStr, i);
            const actualText = extractActualTextFromDict(dictParsed.raw);
            operands.push({ type: 'dict', actualText });
            i = dictParsed.nextIdx > outerStart ? dictParsed.nextIdx : outerStart + 2;
            continue;
        }
        if (ch === '>' && contentStr[i + 1] === '>') {
            i += 2;
            continue;
        }
        if (ch === '<') {
            const parsed = parseHexPdfBytes(contentStr, i);
            operands.push({ type: 'bytes', value: parsed.bytes });
            i = parsed.nextIdx > outerStart ? parsed.nextIdx : outerStart + 1;
            continue;
        }
        if (ch === '[') {
            const arr = [];
            let depth = 1;
            i++;
            while (i < len && depth > 0) {
                const innerStart = i;
                const c = contentStr[i];
                if (c <= ' ') { i++; continue; }
                if (c === '%') {
                    while (i < len && contentStr[i] !== '\n' && contentStr[i] !== '\r') i++;
                    continue;
                }
                if (c === '[') {
                    depth++;
                    i++;
                } else if (c === ']') {
                    depth--;
                    i++;
                } else if (c === '(') {
                    const p = parseLiteralPdfBytes(contentStr, i);
                    if (depth === 1) arr.push({ type: 'bytes', value: p.bytes });
                    i = p.nextIdx;
                } else if (c === '<' && contentStr[i + 1] === '<') {
                    const dp = parsePdfDictBlock(contentStr, i);
                    i = dp.nextIdx;
                } else if (c === '>' && contentStr[i + 1] === '>') {
                    i += 2;
                } else if (c === '<') {
                    const p = parseHexPdfBytes(contentStr, i);
                    if (depth === 1) arr.push({ type: 'bytes', value: p.bytes });
                    i = p.nextIdx;
                } else if (c === '/') {
                    i++;
                    let name = '';
                    while (i < len && contentStr[i] > ' ' && !'()<>[]/%'.includes(contentStr[i])) {
                        name += contentStr[i++];
                    }
                    if (depth === 1) arr.push({ type: 'name', value: name });
                } else if ('()>'.includes(c)) {
                    i++;
                } else {
                    let tok = '';
                    while (i < len && contentStr[i] > ' ' && !'()<>[]/%'.includes(contentStr[i])) {
                        tok += contentStr[i++];
                    }
                    if (depth === 1 && tok) {
                        const num = Number(tok);
                        if (!Number.isNaN(num)) arr.push({ type: 'num', value: num });
                    }
                }
                if (i <= innerStart) i = innerStart + 1;
            }
            operands.push({ type: 'array', value: arr });
            continue;
        }
        if (ch === ']' || ch === ')' || ch === '>') {
            i++;
            continue;
        }
        if (ch === '/') {
            let name = '';
            i++;
            while (i < len && contentStr[i] > ' ' && !'()<>[]/%'.includes(contentStr[i])) {
                name += contentStr[i++];
            }
            operands.push({ type: 'name', value: name });
            continue;
        }

        let token = '';
        while (i < len && contentStr[i] > ' ' && !'()<>[]/%'.includes(contentStr[i])) {
            token += contentStr[i++];
        }
        if (!token) {
            i = outerStart + 1;
            continue;
        }

        const num = Number(token);
        if (!Number.isNaN(num) && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
            operands.push({ type: 'num', value: num });
            continue;
        }

        if (token === 'BI') {
            operands.length = 0;
            i = skipInlineImage(contentStr, i);
            if (i <= outerStart) i = outerStart + 2;
            continue;
        }

        // Operator handling
        const cmap = activeCMap();
        if (token === 'Tf') {
            for (let k = operands.length - 1; k >= 0; k--) {
                if (operands[k].type === 'num' && operands[k].value !== 0) {
                    currentFontSize = Math.abs(operands[k].value);
                    break;
                }
            }
            for (let k = operands.length - 1; k >= 0; k--) {
                if (operands[k].type === 'name') {
                    currentFont = operands[k].value;
                    break;
                }
            }
        } else if (token === 'BDC' || token === 'BMC') {
            let actualText = null;
            for (let k = operands.length - 1; k >= 0; k--) {
                if (operands[k].type === 'dict' && operands[k].actualText) {
                    actualText = operands[k].actualText;
                    break;
                }
            }
            markedStack.push({ actualText, emitted: false });
        } else if (token === 'EMC') {
            const top = markedStack.pop();
            if (top && top.actualText && !top.emitted) {
                emitText(top.actualText);
            }
        } else if (token === 'BT') {
            lastX = null;
            lastEndX = null;
            lastY = null;
            tmScale = 1;
        } else if (token === 'ET' || token === 'T*') {
            appendBreak();
            lastX = null;
            lastEndX = null;
            lastY = null;
        } else if (token === 'Td' || token === 'TD') {
            const ty = operands.length >= 1 && operands[operands.length - 1].type === 'num' ? operands[operands.length - 1].value : 0;
            const tx = operands.length >= 2 && operands[operands.length - 2].type === 'num' ? operands[operands.length - 2].value : 0;
            if (Math.abs(ty) > 0.2) {
                appendBreak();
                lastX = null;
                lastEndX = null;
                if (lastY !== null) lastY += ty * tmScale;
            } else if (tx < -8) {
                appendBreak();
                lastX = null;
                lastEndX = null;
            } else if (tx > 0.22) {
                appendSpace();
            }
        } else if (token === 'Tm') {
            if (operands.length >= 6) {
                const a = operands[operands.length - 6].type === 'num' ? operands[operands.length - 6].value : 1;
                const d = operands[operands.length - 3].type === 'num' ? operands[operands.length - 3].value : 1;
                const e = operands[operands.length - 2].type === 'num' ? operands[operands.length - 2].value : null;
                const f = operands[operands.length - 1].type === 'num' ? operands[operands.length - 1].value : null;
                const scale = Math.max(Math.abs(a) || 0, Math.abs(d) || 0) || 1;
                const effSize = Math.max(4, currentFontSize * scale);
                if (f !== null) {
                    if (lastY !== null && Math.abs(f - lastY) > Math.max(2.5, effSize * 0.35)) {
                        appendBreak();
                    } else if (lastY !== null && e !== null) {
                        if (lastX !== null && e < lastX - Math.max(15, effSize * 1.5)) {
                            appendBreak();
                        } else if (lastEndX !== null) {
                            if (e - lastEndX > Math.max(1.8, effSize * 0.18)) appendSpace();
                        } else {
                            appendSpace();
                        }
                    }
                    lastY = f;
                }
                if (e !== null) {
                    lastX = e;
                    lastEndX = e;
                }
                tmScale = scale;
            }
        } else if (token === 'Tj') {
            const last = operands[operands.length - 1];
            if (last && last.type === 'bytes') {
                emitText(decodeOperandBytes(last.value, cmap));
            }
        } else if (token === "'" || token === '"') {
            appendBreak();
            const last = operands[operands.length - 1];
            if (last && last.type === 'bytes') {
                emitText(decodeOperandBytes(last.value, cmap));
            }
        } else if (token === 'TJ') {
            const last = operands[operands.length - 1];
            if (last && last.type === 'array') {
                for (const item of last.value) {
                    if (item.type === 'bytes') {
                        emitText(decodeOperandBytes(item.value, cmap));
                    } else if (item.type === 'num' && item.value <= -80) {
                        appendSpace();
                    }
                }
            }
        }
        operands.length = 0;
        if (i <= outerStart) i = outerStart + 1;
    }

    return out;
}

// Images, embedded font programs, metadata and similar streams never hold page
// text. Decompressing them is what made large, design-heavy PDFs use hundreds
// of megabytes of memory (and time out on the host), so they are never opened.
const NON_TEXT_STREAM = /\/Subtype\s*\/(?:Image|XML|Type1C|CIDFontType0C|OpenType)\b|\/Type\s*\/(?:XRef|Metadata|EmbeddedFile)\b|\/Length[123]\s|\/(?:Width|BitsPerComponent|ImageMask|DecodeParms\s*<<[^>]*\/Predictor)\b/;
function mayHoldText(dict) {
    return !NON_TEXT_STREAM.test(dict);
}

function extractPdfText(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 16) return '';
    const raw = buffer.toString('latin1');
    if (!raw.startsWith('%PDF-')) return '';

    // 1. Parse indirect objects (dict/body + optional decoded stream)
    const objects = new Map();
    const objRegex = /(\d+)\s+(\d+)\s+obj\b/g;
    let match;
    while ((match = objRegex.exec(raw)) !== null) {
        const objNum = Number(match[1]);
        const bodyStart = match.index + match[0].length;
        const endObjIdx = raw.indexOf('endobj', bodyStart);
        if (endObjIdx === -1) break;

        const slice = raw.slice(bodyStart, endObjIdx);
        const streamMatch = /stream(?:\r\n|\n)/.exec(slice);
        if (streamMatch) {
            const dictStr = slice.slice(0, streamMatch.index);
            const dataStart = bodyStart + streamMatch.index + streamMatch[0].length;
            const endStreamRel = slice.lastIndexOf('endstream');
            if (endStreamRel > streamMatch.index) {
                const dataEnd = bodyStart + endStreamRel;
                const streamBytes = buffer.subarray(dataStart, dataEnd);
                objects.set(objNum, { dict: dictStr, streamBytes, decoded: undefined });
            } else {
                objects.set(objNum, { dict: slice, streamBytes: null, decoded: null });
            }
        } else {
            objects.set(objNum, { dict: slice, streamBytes: null, decoded: null });
        }
        objRegex.lastIndex = endObjIdx + 6;
    }

    const getDecoded = (objNum) => {
        const obj = objects.get(objNum);
        if (!obj || !obj.streamBytes || !mayHoldText(obj.dict)) return null;
        if (obj.decoded === undefined) {
            obj.decoded = decodeStreamBytes(obj.dict, obj.streamBytes);
        }
        return obj.decoded;
    };

    // Unpack PDF 1.5+ /ObjStm compressed object streams
    for (const [, obj] of [...objects.entries()]) {
        if (!/\/Type\s*\/ObjStm\b/.test(obj.dict)) continue;
        const nMatch = obj.dict.match(/\/N\s+(\d+)/);
        const firstMatch = obj.dict.match(/\/First\s+(\d+)/);
        if (!nMatch || !firstMatch) continue;
        const n = Number(nMatch[1]);
        const first = Number(firstMatch[1]);
        const data = obj.streamBytes ? decodeStreamBytes(obj.dict, obj.streamBytes) : null;
        if (!data || first >= data.length) continue;
        const text = data.toString('latin1');
        const headerTokens = text.slice(0, first).trim().split(/\s+/).map(Number);
        const body = text.slice(first);
        for (let idx = 0; idx < n && idx * 2 + 1 < headerTokens.length; idx++) {
            const subObjNum = headerTokens[idx * 2];
            const offset = headerTokens[idx * 2 + 1];
            const nextOffset = (idx + 1 < n && (idx + 1) * 2 + 1 < headerTokens.length)
                ? headerTokens[(idx + 1) * 2 + 1]
                : body.length;
            if (!objects.has(subObjNum) && offset >= 0 && nextOffset >= offset) {
                objects.set(subObjNum, { dict: body.slice(offset, nextOffset), streamBytes: null, decoded: null });
            }
        }
    }

    // 2. Build /ToUnicode CMap tables for fonts
    const cmapsByObj = new Map();
    const toUnicodeRefs = new Set();
    for (const [, obj] of objects) {
        for (const m of obj.dict.matchAll(/\/ToUnicode\s+(\d+)\s+\d+\s+R/g)) toUnicodeRefs.add(Number(m[1]));
    }
    for (const num of toUnicodeRefs) {
        const decoded = getDecoded(num);
        if (!decoded) continue;
        const str = decoded.toString('latin1');
        if (str.includes('beginbfchar') || str.includes('beginbfrange')) {
            const cmap = parseToUnicodeCMap(str);
            if (cmap) cmapsByObj.set(num, cmap);
        }
    }

    const fontObjToCMap = new Map();
    for (const [num, obj] of objects) {
        const tu = obj.dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
        if (tu && cmapsByObj.has(Number(tu[1]))) {
            fontObjToCMap.set(num, cmapsByObj.get(Number(tu[1])));
        }
    }

    const extractDictValueBlock = (sourceStr, keyName) => {
        const rx = new RegExp(`\\/${keyName}\\b\\s*`);
        const m = rx.exec(sourceStr);
        if (!m) return '';
        const afterIdx = m.index + m[0].length;
        const refMatch = /^(\d+)\s+\d+\s+R\b/.exec(sourceStr.slice(afterIdx));
        if (refMatch) {
            const refObj = objects.get(Number(refMatch[1]));
            return refObj ? refObj.dict : '';
        }
        if (sourceStr.slice(afterIdx, afterIdx + 2) === '<<') {
            return parsePdfDictBlock(sourceStr, afterIdx).raw;
        }
        return '';
    };

    const resolveResourcesBlock = (dictStr) => {
        const resBlock = extractDictValueBlock(dictStr, 'Resources');
        return resBlock ? `${resBlock}\n${dictStr}` : dictStr;
    };

    const resolveFontDict = (dictStr) => {
        const localMap = new Map();
        const scope = resolveResourcesBlock(dictStr);
        const fontBlock = extractDictValueBlock(scope, 'Font');
        if (fontBlock) {
            for (const fm of fontBlock.matchAll(/\/([A-Za-z0-9_.+-]+)\s+(\d+)\s+\d+\s+R\b/g)) {
                const fontObjNum = Number(fm[2]);
                if (fontObjToCMap.has(fontObjNum)) {
                    localMap.set(fm[1], fontObjToCMap.get(fontObjNum));
                } else if (objects.has(fontObjNum)) {
                    localMap.set(fm[1], null);
                }
            }
        }
        return localMap;
    };

    const resolveXObjectRefs = (dictStr) => {
        const refs = [];
        const scope = resolveResourcesBlock(dictStr);
        const xobjBlock = extractDictValueBlock(scope, 'XObject');
        if (xobjBlock) {
            for (const xm of xobjBlock.matchAll(/\/([A-Za-z0-9_.+-]+)\s+(\d+)\s+\d+\s+R\b/g)) {
                refs.push(Number(xm[2]));
            }
        }
        return refs;
    };

    const globalFontMap = new Map();
    for (const [, obj] of objects) {
        for (const [k, v] of resolveFontDict(obj.dict)) {
            if (v && !globalFontMap.has(k)) globalFontMap.set(k, v);
        }
    }
    const singleFallbackCMap = cmapsByObj.size === 1 ? [...cmapsByObj.values()][0] : null;

    const isBinaryNonTextStream = (dictStr) => (
        /\/Subtype\s*\/(?:Image|XML)\b/.test(dictStr) ||
        /\/Type\s*\/(?:XRef|ObjStm|Metadata|Font|FontDescriptor)\b/.test(dictStr) ||
        /\/Length[123]\b/.test(dictStr) ||
        /\/BitsPerComponent\b/.test(dictStr)
    );

    // 3. Collect content streams from /Type /Page objects (and their Form XObjects) in order
    const usedStreams = new Set();
    const chunks = [];

    const extractFormXObjects = (ownerDict, inheritedFonts, depth = 0) => {
        if (depth > 6) return;
        for (const xNum of resolveXObjectRefs(ownerDict)) {
            if (usedStreams.has(xNum)) continue;
            const xObj = objects.get(xNum);
            if (!xObj || !/\/Subtype\s*\/Form\b/.test(xObj.dict)) continue;
            usedStreams.add(xNum);
            const formFonts = new Map([...inheritedFonts, ...resolveFontDict(xObj.dict)]);
            const decoded = getDecoded(xNum);
            if (decoded) {
                const extracted = extractTextFromContentStream(
                    decoded.toString('latin1'),
                    formFonts,
                    singleFallbackCMap,
                    globalFontMap
                );
                if (extracted.trim()) chunks.push(extracted);
            }
            extractFormXObjects(xObj.dict, formFonts, depth + 1);
        }
    };

    for (const [, obj] of objects) {
        if (!/\/Type\s*\/Page\b/.test(obj.dict)) continue;
        const pageFonts = new Map([...globalFontMap, ...resolveFontDict(obj.dict)]);
        const contentObjNums = [];

        const arrMatch = obj.dict.match(/\/Contents\s*\[([^\]]+)\]/);
        if (arrMatch) {
            for (const rm of arrMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)) {
                contentObjNums.push(Number(rm[1]));
            }
        } else {
            const singleMatch = obj.dict.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
            if (singleMatch) contentObjNums.push(Number(singleMatch[1]));
        }

        for (const cNum of contentObjNums) {
            usedStreams.add(cNum);
            const decoded = getDecoded(cNum);
            if (!decoded) continue;
            const streamStr = decoded.toString('latin1');
            const extracted = extractTextFromContentStream(streamStr, pageFonts, singleFallbackCMap, globalFontMap);
            if (extracted.trim()) chunks.push(extracted);
            objects.get(cNum).decoded = undefined;
        }
        extractFormXObjects(obj.dict, pageFonts, 0);
    }

    // 4. Fallback: scan any remaining genuine content/Form streams (excluding images, fonts, XRefs, XML)
    for (const [num, obj] of objects) {
        if (usedStreams.has(num) || cmapsByObj.has(num)) continue;
        if (isBinaryNonTextStream(obj.dict)) continue;
        const decoded = getDecoded(num);
        if (!decoded) continue;
        objects.get(num).decoded = undefined;
        const streamStr = decoded.toString('latin1');
        if ((/\bBT\b/.test(streamStr) && /\bT[jJ]\b/.test(streamStr)) || /\/ActualText\b/.test(streamStr)) {
            const streamFonts = new Map([...globalFontMap, ...resolveFontDict(obj.dict)]);
            const extracted = extractTextFromContentStream(streamStr, streamFonts, singleFallbackCMap, globalFontMap);
            if (extracted.trim()) chunks.push(extracted);
        }
    }

    return chunks
        .join('\n')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

// ── Structured Capability Statement & Resume Field Parser ─────────────────────

const SECTION_HEADINGS = /^(?:core\s+(?:competencies|capabilities)|capabilities|services(?:\s+offered)?|differentiators|past\s+performance|company\s+(?:data|overview|profile|information)|corporate\s+overview|about\s+us|naics(?:\s+codes?)?|certifications?(?:\s*(?:&|and)\s*designations?)?|socioeconomic|contact(?:\s+information)?|point\s+of\s+contact|contract\s+vehicles?|service\s+area|summary|experience|skills)\b/i;

function extractNaicsCodes(text, knownNaics = new Set()) {
    const found = new Set();

    // 1. Codes appearing in explicit NAICS lines or NAICS section blocks
    const lines = text.split('\n');
    let inNaicsBlock = false;
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/\bNAICS\b/i.test(line)) {
            inNaicsBlock = true;
        } else if (inNaicsBlock && SECTION_HEADINGS.test(line) && !/\bNAICS\b/i.test(line)) {
            inNaicsBlock = false;
        }

        if (inNaicsBlock || /\bNAICS\b/i.test(line)) {
            // Letter spacing in some PDFs splits a code ("54151 1"), so one space between digits is allowed here.
            for (const m of line.matchAll(/(?<!\d)(\d(?: ?\d){5})(?!\d)/g)) {
                const code = m[1].replace(/ /g, '');
                if (knownNaics.has(code) || NAICS_SECTORS.has(code.slice(0, 2))) {
                    found.add(code);
                }
            }
        }
    }

    // 2. Standalone 6-digit tokens anywhere in the document that match known EVOGOVCON NAICS codes
    if (knownNaics.size > 0) {
        for (const m of text.matchAll(/(?<![$\d-])\b(\d{6})\b(?![-\d])/g)) {
            const code = m[1];
            if (!knownNaics.has(code)) continue;
            const before = text.slice(Math.max(0, m.index - 20), m.index);
            if (/\b(?:zip|postal|tel|phone|fax|cage|ext|suite|ste|box)\s*[:#-]?\s*$/i.test(before)) continue;
            found.add(code);
        }
    }

    // 3. Valid-sector 6-digit NAICS codes paired with an explicit industry description ("541611 - Management Consulting")
    const sectorDescRx = /\b((?:11|21|22|23|31|32|33|42|44|45|48|49|51|52|53|54|55|56|61|62|71|72|81|92)\d{4})\s*(?:[:\-–—•|]\s*|\s{2,})[A-Z][A-Za-z ,&/()-]{4,}/g;
    for (const m of text.matchAll(sectorDescRx)) {
        const before = text.slice(Math.max(0, m.index - 20), m.index);
        if (/\b(?:zip|postal|tel|phone|fax|cage|ext|suite|ste|box)\s*[:#-]?\s*$/i.test(before)) continue;
        found.add(m[1]);
    }

    return [...found].sort();
}

function extractSamUei(text) {
    const ueiRegex = /(?:SAM(?:\.gov)?\s*)?(?:UEI|Unique\s+Entity\s+ID(?:entifier)?)(?:\s*(?:No\.?|#))?(?:\s*[:#\-–—•|]|\s){1,4}([A-Z0-9]{12})\b/gi;
    const blacklist = new Set(['REGISTRATION', 'CAPABILITIES', 'CONSTRUCTION', 'ORGANIZATION', 'INCORPORATED', 'PROFESSIONAL', 'REQUIREMENTS']);
    for (const m of text.matchAll(ueiRegex)) {
        const candidate = m[1].toUpperCase();
        if (blacklist.has(candidate)) continue;
        if (/[A-Z]/.test(candidate) && /\d/.test(candidate)) return candidate;
    }
    return null;
}

function extractSamStatus(text, hasUei) {
    if (hasUei) return 'yes';
    if (/SAM(?:\.gov)?\s*(?:Status|Registration|Registered)?\s*[:\-–]?\s*(?:Active|Registered|Yes|Current)\b/i.test(text)) {
        return 'yes';
    }
    if (/\bActive\s+(?:in|on)\s+SAM(?:\.gov)?\b/i.test(text)) {
        return 'yes';
    }
    if (/SAM(?:\.gov)?\s*(?:Status|Registration)?\s*[:\-–]?\s*(?:In\s+Progress|Pending)\b/i.test(text)) {
        return 'needs_help';
    }
    return null;
}

function extractBusinessCertifications(text) {
    const certs = new Set();
    if (/\bDBE\b|Disadvantaged\s+Business\s+Enterprise|Small\s+Disadvantaged\s+Business|\bSDB\b/i.test(text)) certs.add('dbe');
    if (/\bMWBE\b|Minority\s*(?:&|and|\/)\s*Women[- ]Owned/i.test(text)) {
        certs.add('mbe');
        certs.add('wbe');
    }
    if (/\bMBE\b|Minority[- ]Owned\s+Business|Minority\s+Business\s+Enterprise/i.test(text)) certs.add('mbe');
    if (/\b(?:WBE|WOSB|EDWOSB)\b|Women[- ]Owned\s+Small\s+Business|Women\s+Business\s+Enterprise/i.test(text)) certs.add('wbe');
    if (/\bHUBZone\b|Historically\s+Underutilized\s+Business\s+Zone/i.test(text)) certs.add('hubzone');
    const withoutHubzone = text.replace(/\bHUBZone\b/gi, '').replace(/Historically\s+Underutilized\s+Business\s+Zone/gi, '');
    if (/\bHUB\b|Historically\s+Underutilized\s+Business/i.test(withoutHubzone)) certs.add('hub');
    if (/\b(?:SDVOSB|SDVOB|DVBE)\b|Service[- ]Disabled\s+Veteran|Disabled\s+Veteran\s+Business\s+Enterprise/i.test(text)) certs.add('sdvosb');
    if (/\b8\s*\(\s*a\s*\)|\bSBA\s+8a\b/i.test(text)) certs.add('8a');
    const withoutSdvosb = text.replace(/\b(?:SDVOSB|SDVOB|DVBE)\b/gi, '').replace(/(?:Service[- ]Disabled|Disabled)\s+Veteran[- ]Owned(?:\s+Small\s+Business)?/gi, '');
    if (/\b(?:VOSB|VBE)\b|Veteran[- ]Owned\s+Small\s+Business|Veteran\s+Business\s+Enterprise/i.test(withoutSdvosb)) certs.add('vosb');
    if (/\bSBE\b|Small\s+Business\s+Enterprise/i.test(text)) certs.add('sbe');
    if (/\bAABE\b|African[- ]American\s+Business\s+Enterprise/i.test(text)) certs.add('aabe');
    return [...certs];
}

function extractWorkerCertifications(text) {
    const certs = new Set();
    if (/\bOSHA[- ]?10\b/i.test(text)) certs.add('osha_10');
    if (/\bOSHA[- ]?30\b/i.test(text)) certs.add('osha_30');
    if (/\bJourneyman\b/i.test(text)) certs.add('journeyman');
    if (/\bMaster\s+(?:Electrician|Plumber|HVAC|License)\b/i.test(text)) certs.add('master_license');
    if (/\bCDL\b|Commercial\s+Driver/i.test(text)) certs.add('cdl');
    if (/\bFirst\s+Aid\b|\bCPR\b/i.test(text)) certs.add('first_aid_cpr');
    if (/\b(?:Aerial|Scissor|Boom)\s+Lift\b/i.test(text)) certs.add('aerial_lift');
    if (/\bForklift\b/i.test(text)) certs.add('forklift');
    if (/\bConfined\s+Space\b/i.test(text)) certs.add('confined_space');
    if (/\bFiber\s+Optic\b|\bFOA\b|\bCFOT\b/i.test(text)) certs.add('fiber_optic');
    return [...certs];
}

function extractBusinessType(text) {
    if (/\b(?:L\.?L\.?C\.?|Limited\s+Liability\s+Company)\b/i.test(text)) return 'llc';
    if (/\bS[- ]?Corp(?:oration)?\b/i.test(text)) return 's_corp';
    if (/\bNon[- ]?Profit\b|501\s*\(\s*c\s*\)\s*\(\s*3\s*\)/i.test(text)) return 'nonprofit';
    if (/\bSole\s+Proprietor(?:ship)?\b/i.test(text)) return 'sole_proprietor';
    if (/\b(?:Limited\s+Partnership|General\s+Partnership|LLP)\b/i.test(text)) return 'partnership';
    if (/\b(?:C[- ]?Corp(?:oration)?|Inc\.|Incorporated|Corporation)\b/i.test(text)) return 'c_corp';
    return null;
}

function extractPhone(text) {
    const labeled = text.match(/(?:Phone|Tel(?:ephone)?|Mobile|Cell|Office|Direct)\s*[:#\-–]?\s*((?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4})\b/i);
    if (labeled) return labeled[1].trim();

    for (const m of text.matchAll(/(?:\+?1[\s.-]?)?(\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4})\b/g)) {
        const before = text.slice(Math.max(0, m.index - 12), m.index);
        if (/fax\s*[:#\-–]?\s*$/i.test(before)) continue;
        return m[1].trim();
    }
    return null;
}

function cleanExtractedCity(rawCity) {
    let city = rawCity.trim().replace(/^[,•|\-–]+/, '').trim();
    // Remove street address prefixes like "1200 Main St Suite 400" if on the same line
    const parts = city.split(/(?:[,•|]|\b(?:Suite|Ste\.?|Apt\.?|Unit|Floor|Fl\.?|Bldg\.?|St\.?|Street|Ave\.?|Avenue|Blvd\.?|Boulevard|Rd\.?|Road|Dr\.?|Drive|Pkwy|Parkway|Hwy|Highway|Ln\.?|Lane|Way)\b\.?\s*(?:#?\w+)?)/i);
    city = (parts[parts.length - 1] || city).replace(/^\d+\s+/, '').trim();
    if (city.length < 2 || city.length > 45 || /\d/.test(city)) return null;
    return city;
}

function extractLocation(text) {
    for (const line of text.split('\n')) {
        const abbrMatch = line.match(/([A-Z][A-Za-z .'-]{1,42}),\s*([A-Z]{2})(?:\s+(\d{5}(?:-\d{4})?))?\b/);
        if (abbrMatch && US_STATES.has(abbrMatch[2])) {
            const city = cleanExtractedCity(abbrMatch[1]);
            if (city) {
                return {
                    city,
                    state: abbrMatch[2],
                    zip: abbrMatch[3] ? abbrMatch[3].slice(0, 10) : null
                };
            }
        }
        const fullMatch = line.match(FULL_STATE_REGEX);
        if (fullMatch) {
            const stateCode = STATE_NAME_TO_CODE[fullMatch[2].toLowerCase()];
            const city = cleanExtractedCity(fullMatch[1]);
            if (city && stateCode) {
                return {
                    city,
                    state: stateCode,
                    zip: fullMatch[3] ? fullMatch[3].slice(0, 10) : null
                };
            }
        }
    }
    return null;
}

function extractEmail(text) {
    const m = text.match(/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,12}\b/);
    return m ? m[0].toLowerCase().slice(0, 180) : null;
}

function extractContactName(text) {
    const regex = /(?:Primary\s+Contact|Point\s+of\s+Contact|Contact\s+Person|Contact\s+Name|\bPOC\b)\s*(?:[:\-–•|]|\n)\s*([A-Z][a-zA-Z.'-]+(?:\s+[A-Z][a-zA-Z.'-]+){1,3})/i;
    const m = text.match(regex);
    if (!m) return null;
    const candidate = m[1]
        .split(/\n|,|\||•|\b(?:Phone|Tel|Email|Title|President|CEO|Owner|Principal|Director|Manager)\b/i)[0]
        .trim();
    if (candidate.length >= 4 && candidate.length <= 80 && !/@|\d/.test(candidate)) {
        return candidate;
    }
    return null;
}

function extractCompanyName(text) {
    const labeled = text.match(/(?:Company\s+Name|Legal\s+(?:Business\s+)?Name|Firm\s+Name|Business\s+Name)\s*[:\-–]\s*([^\n|•]{3,100})/i);
    if (labeled) return { name: labeled[1].trim(), labeled: true };

    const lines = text.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 8);
    for (const line of lines) {
        if (/capability\s+statement|evogovcon|curriculum\s+vitae|resume/i.test(line)) continue;
        if (/\b(?:LLC|L\.L\.C\.|Inc\.?|Corp\.?|Corporation|Company|Contracting|Construction|Enterprises|Solutions|Services|Group|Partners)\b/i.test(line) && line.length <= 90) {
            return { name: line.replace(/\s*[|•]\s*.*$/, '').trim(), labeled: false };
        }
    }
    return null;
}

// Headings compared with case, spacing and punctuation removed, so "OUR SERVICES:",
// "What We Do" and letter-spaced design headings ("C O R E  C O M P E T E N C I E S") all match.
const headingKey = line => line.toLowerCase().replace(/[^a-z&]/g, '').replace(/&/g, 'and');
const DESCRIPTION_HEADINGS = new Set([
    'corecompetencies', 'ourcorecompetencies', 'keycompetencies', 'competencies',
    'corecapabilities', 'ourcorecapabilities', 'keycapabilities', 'ourcapabilities', 'primarycapabilities',
    'capabilities', 'capabilitiessummary', 'capabilitysummary', 'capabilitiesoverview',
    'services', 'ourservices', 'servicesoffered', 'serviceofferings', 'ourserviceofferings', 'coreservices',
    'productsandservices', 'servicesandproducts', 'solutions', 'oursolutions', 'servicesandsolutions',
    'whatwedo', 'whoweare', 'aboutus', 'aboutthecompany', 'overview', 'companyoverview', 'corporateoverview',
    'businessoverview', 'companyprofile', 'companydescription', 'companysummary', 'executivesummary',
    'experiencesummary', 'professionalsummary', 'areasofexpertise', 'expertise', 'ourexpertise',
    'specialties', 'ourspecialties', 'specializations', 'scopeofservices', 'scopeofwork'
]);
const DESCRIPTION_STOPS = new Set([
    'pastperformance', 'pastperformances', 'selectpastperformance', 'naics', 'naicscodes', 'naicscode',
    'certifications', 'certification', 'certificationsanddesignations', 'designations', 'companydata',
    'corporatedata', 'companyinformation', 'companyinfo', 'businessinformation', 'contact', 'contactus',
    'contactinformation', 'contactinfo', 'pointofcontact', 'contractvehicles', 'contractvehicle',
    'socioeconomic', 'socioeconomicstatus', 'codesandcertifications', 'codes', 'servicearea', 'serviceareas',
    'clients', 'ourclients', 'keyclients', 'customers', 'partners', 'keypersonnel', 'quickfacts', 'companysnapshot',
    'governmentcodes', 'businesscodes', 'samregistration', 'references'
]);
const INLINE_DESCRIPTION_HEADING = /^(?:(?:our|key|primary)\s+)?(?:core\s+(?:competencies|capabilities)|capabilities(?:\s+summary)?|services(?:\s+offered)?|service\s+offerings|products\s+(?:and|&)\s+services|solutions|what\s+we\s+do|who\s+we\s+are|company\s+overview|corporate\s+overview|about\s+us|overview|executive\s+summary|experience\s+summary|professional\s+summary|areas\s+of\s+expertise|expertise)\s*[:\-–—|]\s*(.+)$/i;
// Data lines such as "UEI: ..." or "NAICS 513210" end a description block too.
const DESCRIPTION_DATA_LINE = /^(?:UEI|CAGE(?:\s+code)?|DUNS|NAICS|PSC|EIN|TIN|SAM(?:\.gov)?)\b/i;

function extractServiceDescription(text) {
    const lines = text.split('\n').map(l => l.trim());

    const collected = [];
    let capturing = false;
    for (const line of lines) {
        if (!line) continue;
        if (/^generated:|powered by evobrand|member profile on evogovcon/i.test(line)) continue;
        const key = headingKey(line);
        if (!capturing) {
            const inline = line.match(INLINE_DESCRIPTION_HEADING);
            if (DESCRIPTION_HEADINGS.has(key)) { capturing = true; continue; }
            if (inline && inline[1].trim().length > 3) { capturing = true; collected.push(inline[1].trim()); continue; }
            continue;
        }
        if (DESCRIPTION_STOPS.has(key) || DESCRIPTION_DATA_LINE.test(line)) break;
        if (/^differentiators?\b[:\-–]?\s*(.*)$/i.test(line) || key === 'differentiators' || key === 'whychooseus') {
            const rest = line.replace(/^differentiators?\b[:\-–]?\s*/i, '').trim();
            if (rest && key !== 'differentiators' && key !== 'whychooseus') collected.push(rest);
            continue;
        }
        // A second description heading (e.g. "Services" after "Overview") continues the same block.
        if (DESCRIPTION_HEADINGS.has(key)) continue;
        collected.push(line);
        if (collected.join(' ').length >= 750) break;
    }

    // Bullet lists read as "item; item; item".
    const combined = collected.join(' ').replace(/\s*[•▪●◦‣■□➢✓✔]\s*/g, '; ').replace(/\s+/g, ' ')
        .replace(/^[;\s]+/, '').replace(/;\s*;/g, ';').trim();
    if (combined.length >= 20 && !/^describe your company/i.test(combined)) {
        return combined.slice(0, 900);
    }
    return null;
}

function extractServiceRadius(text) {
    if (/\b(?:Nationwide|National(?:\s+Coverage|\s+Service|\s+Deployment)?|All\s+50\s+States|CONUS)\b/i.test(text)) {
        return 'national';
    }
    if (/\b(?:Statewide|Regional|Multi[- ]State|Tri[- ]State|Across\s+(?:Texas|California|New\s+York|New\s+Jersey|Florida))\b/i.test(text)) {
        return 'regional';
    }
    return null;
}

function extractContractVehicles(text) {
    const labeled = text.match(/Contract\s+Vehicles?\s*(?:[:\-–]|\n)\s*([^\n]{3,200})/i);
    if (labeled) return labeled[1].trim().slice(0, 250);

    const vehicles = [];
    const patterns = [
        [/\bGSA\s+(?:MAS|Schedule(?:\s+\d+)?|Multiple\s+Award\s+Schedule)\b/i, 'GSA MAS'],
        [/\bSEWP\s*(?:V|VI)?\b/i, 'NASA SEWP'],
        [/\bOASIS\+?\b/i, 'OASIS'],
        [/\b8\(a\)\s*STARS\s*(?:III)?\b/i, '8(a) STARS III'],
        [/\bAlliant\s*2?\b/i, 'Alliant'],
        [/\bCIO-SP[34]\b/i, 'CIO-SP'],
        [/\bVETS\s*2\b/i, 'VETS 2'],
        [/\bTXMAS\b/i, 'TXMAS'],
        [/\bTexas\s+DIR\b/i, 'Texas DIR'],
        [/\bCMAS\b/i, 'California CMAS'],
        [/\bNYS\s+OGS\b/i, 'NYS OGS'],
        [/\bNJSTART\b/i, 'NJSTART'],
        [/\bState\s+Term\s+Contract\b/i, 'State Term Contract']
    ];
    for (const [rx, label] of patterns) {
        if (rx.test(text)) vehicles.push(label);
    }
    return vehicles.length ? vehicles.join(', ') : null;
}

function extractYearsExperience(text) {
    const m = text.match(/\b(\d{1,2})\+?\s+years?\s+(?:of\s+)?(?:experience|in\s+business|industry\s+experience)\b/i);
    if (!m) return null;
    const yrs = Number(m[1]);
    return yrs > 0 && yrs <= 60 ? yrs : null;
}

function extractWorkerSkills(text) {
    const skillPatterns = [
        [/fiber\s+optic(?:\s+splicing)?/i, 'Fiber Optic Splicing'],
        [/directional\s+boring|\bHDD\b/i, 'Directional Boring (HDD)'],
        [/structured\s+cabling|cat\s*6/i, 'Structured Cabling'],
        [/substation|medium\s+voltage|high\s+voltage/i, 'Electrical & Substation'],
        [/highway\s+lighting|traffic\s+signal/i, 'Highway Lighting'],
        [/structural\s+welding|\bMIG\b|\bTIG\b/i, 'Structural Welding'],
        [/concrete(?:\s+finishing|\s+formwork)?/i, 'Concrete & Foundations'],
        [/heavy\s+equipment|excavator|crane/i, 'Heavy Equipment Operation'],
        [/\bHVAC\b|mechanical\s+piping/i, 'HVAC & Mechanical'],
        [/plumbing|pipefitting/i, 'Plumbing & Pipefitting'],
        [/network\s+engineering|cloud\s+infrastructure/i, 'Network Infrastructure'],
        [/surveying|\bGIS\b|utility\s+locating/i, 'Surveying & Utility Locating'],
        [/environmental\s+remediation|abatement/i, 'Environmental Remediation']
    ];
    const found = [];
    for (const [rx, label] of skillPatterns) {
        if (rx.test(text)) found.push(label);
    }
    return found;
}

function parseCapabilityStatement(text, options = {}) {
    if (!text || typeof text !== 'string' || !text.trim()) {
        return { hasText: false };
    }
    const knownNaics = options.knownNaics instanceof Set
        ? options.knownNaics
        : new Set(Array.isArray(options.knownNaics) ? options.knownNaics.map(String) : []);

    const sam_uei = extractSamUei(text);
    const sam_registered = extractSamStatus(text, Boolean(sam_uei));
    const location = extractLocation(text);
    const companyInfo = extractCompanyName(text);

    return {
        hasText: true,
        company_name: companyInfo?.name || null,
        company_name_labeled: Boolean(companyInfo?.labeled),
        contact_name: extractContactName(text),
        email: extractEmail(text),
        phone: extractPhone(text),
        business_type: extractBusinessType(text),
        sam_uei,
        sam_registered,
        naics_codes: extractNaicsCodes(text, knownNaics),
        business_certifications: extractBusinessCertifications(text),
        worker_certifications: extractWorkerCertifications(text),
        service_description: extractServiceDescription(text),
        service_radius: extractServiceRadius(text),
        contract_vehicles: extractContractVehicles(text),
        years_experience: extractYearsExperience(text),
        worker_skills: extractWorkerSkills(text),
        city: location?.city || null,
        state: location?.state || null,
        zip: location?.zip || null
    };
}

// ── Database Profile Auto-Population & Checklist Sync ─────────────────────────

async function loadKnownNaics(db) {
    const known = new Set();
    try {
        const [dirRows] = await db.execute('SELECT code FROM naics_codes');
        for (const r of dirRows) if (r.code) known.add(String(r.code).trim());
    } catch {}
    try {
        const [oppRows] = await db.execute("SELECT naics_codes FROM opportunities WHERE status = 'published'");
        for (const r of oppRows) {
            for (const c of matching.codes(r.naics_codes)) known.add(c);
        }
    } catch {}
    return known;
}

function mergeCaseInsensitive(existingArr, incomingArr) {
    const out = [...existingArr];
    const seen = new Set(existingArr.map(v => String(v).toLowerCase().replace(/[^a-z0-9]/g, '')));
    let added = 0;
    for (const item of incomingArr) {
        const norm = String(item).toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        out.push(item);
        added++;
    }
    return { merged: out, added };
}

function isBlankOrPlaceholder(val, placeholders = []) {
    if (val === null || val === undefined) return true;
    const s = String(val).trim();
    if (!s || s === '0' || s === '—' || s === '-') return true;
    return placeholders.some(p => s.toLowerCase() === p.toLowerCase());
}

async function populateProfileFromPdf(db, userType, userId, pdfBuffer) {
    const populatedFields = [];

    if (!['business', 'worker', 'prime'].includes(userType)) {
        const completion = await refreshProfileCompletion(db, userType, userId);
        return { populatedFields, extracted: { hasText: false }, completion };
    }

    const text = extractPdfText(pdfBuffer);
    const knownNaics = await loadKnownNaics(db);
    const extracted = parseCapabilityStatement(text, { knownNaics });

    if (userType === 'business') {
        const [rows] = await db.execute('SELECT * FROM businesses WHERE id = ?', [userId]);
        if (rows.length && extracted.hasText) {
            const b = rows[0];
            const updates = {};

            // Fill only blank or placeholder fields. A PDF parse is a best guess, so it
            // must never replace details the member typed in themselves.
            if (extracted.company_name && isBlankOrPlaceholder(b.company_name, ['Your Company Name'])) {
                updates.company_name = extracted.company_name.slice(0, 255);
                populatedFields.push('Company name');
            }
            if (extracted.contact_name && isBlankOrPlaceholder(b.contact_name)) {
                updates.contact_name = extracted.contact_name.slice(0, 255);
                populatedFields.push('Primary contact');
            }
            if (extracted.phone && isBlankOrPlaceholder(b.phone)) {
                updates.phone = extracted.phone.slice(0, 50);
                populatedFields.push('Phone');
            }
            if (extracted.business_type && isBlankOrPlaceholder(b.business_type)) {
                updates.business_type = extracted.business_type;
                populatedFields.push('Business type');
            }
            if (extracted.sam_uei && isBlankOrPlaceholder(b.sam_uei, ['TEST'])) {
                updates.sam_uei = extracted.sam_uei.slice(0, 50);
                populatedFields.push(`SAM.gov UEI (${extracted.sam_uei})`);
            }
            if (extracted.sam_registered === 'yes' && b.sam_registered !== 'yes') {
                updates.sam_registered = 'yes';
                populatedFields.push('SAM.gov status');
            } else if (extracted.sam_registered === 'needs_help' && (!b.sam_registered || b.sam_registered === 'no')) {
                updates.sam_registered = 'needs_help';
            }

            if (extracted.business_certifications.length) {
                const existingCerts = safeArray(b.certifications);
                const { merged, added } = mergeCaseInsensitive(existingCerts, extracted.business_certifications);
                if (added > 0) {
                    updates.certifications = JSON.stringify(merged);
                    populatedFields.push(`Certifications (${extracted.business_certifications.map(c => c.toUpperCase()).join(', ')})`);
                }
            }

            if (extracted.naics_codes.length) {
                const existingNaics = matching.codes(b.naics_codes);
                const mergedNaics = matching.codes([...existingNaics, ...extracted.naics_codes]);
                if (mergedNaics.length > existingNaics.length) {
                    updates.naics_codes = JSON.stringify(mergedNaics);
                    populatedFields.push(`NAICS codes (${extracted.naics_codes.join(', ')})`);
                }
            }

            if (extracted.service_description && isBlankOrPlaceholder(b.service_description)) {
                updates.service_description = extracted.service_description;
                populatedFields.push('Core capabilities');
            }

            if (extracted.city && isBlankOrPlaceholder(b.city)) updates.city = extracted.city.slice(0, 100);
            if (extracted.state && isBlankOrPlaceholder(b.state)) updates.state = extracted.state.slice(0, 2);
            if (extracted.zip && isBlankOrPlaceholder(b.zip)) updates.zip = extracted.zip.slice(0, 20);
            if (updates.city || updates.state || updates.zip) {
                populatedFields.push('Location');
            }

            if (extracted.service_radius && (!b.service_radius || b.service_radius === 'local') && extracted.service_radius !== 'local') {
                updates.service_radius = extracted.service_radius;
                populatedFields.push('Service radius');
            }

            if (Object.keys(updates).length) {
                const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
                await db.execute(
                    `UPDATE businesses SET ${setClauses} WHERE id = ?`,
                    [...Object.values(updates), userId]
                );
            }
        }

        // Mark capability-statement checklist milestones automatically
        try {
            const [[afterBiz]] = await db.execute('SELECT naics_codes, sam_uei FROM businesses WHERE id = ?', [userId]);
            const checklistPairs = [
                ['federal', 'capability-statement'],
                ['subcontractor', 'cap_statement']
            ];
            if (afterBiz && matching.codes(afterBiz.naics_codes).length) {
                checklistPairs.push(['federal', 'naics-identify']);
            }
            if (afterBiz && afterBiz.sam_uei && String(afterBiz.sam_uei).trim().length >= 6) {
                checklistPairs.push(['federal', 'uei-number']);
            }
            for (const [track, key] of checklistPairs) {
                await db.execute(
                    `INSERT INTO checklist_progress (user_type, user_id, track, item_key, completed)
                     VALUES ('business', ?, ?, ?, 1)
                     ON DUPLICATE KEY UPDATE completed = 1`,
                    [userId, track, key]
                );
            }
        } catch {}
    } else if (userType === 'worker') {
        const [rows] = await db.execute('SELECT * FROM workers WHERE id = ?', [userId]);
        if (rows.length && extracted.hasText) {
            const w = rows[0];
            const updates = {};

            if (extracted.phone && isBlankOrPlaceholder(w.phone)) {
                updates.phone = extracted.phone.slice(0, 50);
                populatedFields.push('Phone');
            }
            if (extracted.business_type && (!w.business_entity || w.business_entity === 'none')) {
                updates.business_entity = extracted.business_type;
                populatedFields.push('Business entity');
            }
            if (extracted.sam_registered === 'yes' && w.sam_registered !== 'yes') {
                updates.sam_registered = 'yes';
                populatedFields.push('SAM.gov status');
            }
            if (extracted.years_experience && (!w.years_experience || Number(w.years_experience) === 0)) {
                updates.years_experience = extracted.years_experience;
                populatedFields.push('Years of experience');
            }
            if (extracted.worker_skills.length) {
                const existingSkills = safeArray(w.skills);
                const { merged, added } = mergeCaseInsensitive(existingSkills, extracted.worker_skills);
                if (added > 0) {
                    updates.skills = JSON.stringify(merged);
                    populatedFields.push('Skills');
                }
            }
            if (extracted.worker_certifications.length) {
                const existingCerts = safeArray(w.certifications);
                const { merged, added } = mergeCaseInsensitive(existingCerts, extracted.worker_certifications);
                if (added > 0) {
                    updates.certifications = JSON.stringify(merged);
                    populatedFields.push('Certifications');
                }
            }
            if (extracted.service_description && isBlankOrPlaceholder(w.experience_summary)) {
                updates.experience_summary = extracted.service_description;
                populatedFields.push('Experience summary');
            }
            if (extracted.city && isBlankOrPlaceholder(w.city)) updates.city = extracted.city.slice(0, 100);
            if (extracted.state && isBlankOrPlaceholder(w.state)) updates.state = extracted.state.slice(0, 2);
            if (extracted.zip && isBlankOrPlaceholder(w.zip)) updates.zip = extracted.zip.slice(0, 20);
            if (updates.city || updates.state || updates.zip) populatedFields.push('Location');

            if (extracted.service_radius && (!w.travel_willingness || w.travel_willingness === 'local' || w.travel_willingness === 'local_only')) {
                updates.travel_willingness = extracted.service_radius;
                populatedFields.push('Travel availability');
            }

            if (Object.keys(updates).length) {
                const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
                await db.execute(
                    `UPDATE workers SET ${setClauses} WHERE id = ?`,
                    [...Object.values(updates), userId]
                );
            }

            // Sync extracted NAICS codes that exist in naics_codes (foreign-key safe)
            if (extracted.naics_codes.length) {
                const [validRows] = await db.execute(
                    `SELECT code FROM naics_codes WHERE code IN (${extracted.naics_codes.map(() => '?').join(',')})`,
                    extracted.naics_codes
                );
                const validCodes = validRows.map(r => String(r.code));
                if (validCodes.length) {
                    const [beforeRows] = await db.execute('SELECT naics_code FROM worker_matches WHERE worker_id = ?', [userId]);
                    const beforeSet = new Set(beforeRows.map(r => String(r.naics_code)));
                    let addedCodes = [];
                    for (const code of validCodes) {
                        if (!beforeSet.has(code)) {
                            await db.execute('INSERT IGNORE INTO worker_matches (worker_id, naics_code) VALUES (?, ?)', [userId, code]);
                            addedCodes.push(code);
                        }
                    }
                    if (addedCodes.length) {
                        populatedFields.push(`NAICS codes (${addedCodes.join(', ')})`);
                    }
                }
            }
        }
    } else if (userType === 'prime') {
        const [rows] = await db.execute('SELECT * FROM primes WHERE id = ?', [userId]);
        if (rows.length && extracted.hasText) {
            const p = rows[0];
            const updates = {};

            if (extracted.contact_name && isBlankOrPlaceholder(p.contact_name)) {
                updates.contact_name = extracted.contact_name.slice(0, 255);
                populatedFields.push('Primary contact');
            }
            if (extracted.phone && isBlankOrPlaceholder(p.phone)) {
                updates.phone = extracted.phone.slice(0, 50);
                populatedFields.push('Phone');
            }
            if (extracted.sam_uei && isBlankOrPlaceholder(p.sam_uei, ['TEST'])) {
                updates.sam_uei = extracted.sam_uei.slice(0, 50);
                populatedFields.push(`SAM.gov UEI (${extracted.sam_uei})`);
            }
            if (extracted.contract_vehicles && isBlankOrPlaceholder(p.contract_vehicles)) {
                updates.contract_vehicles = extracted.contract_vehicles.slice(0, 500);
                populatedFields.push('Contract vehicles');
            }
            if (extracted.naics_codes.length) {
                const existingNaics = matching.codes(p.naics_codes);
                const mergedNaics = matching.codes([...existingNaics, ...extracted.naics_codes]);
                if (mergedNaics.length > existingNaics.length) {
                    updates.naics_codes = JSON.stringify(mergedNaics);
                    populatedFields.push(`NAICS codes (${extracted.naics_codes.join(', ')})`);
                }
            }
            if (extracted.city && isBlankOrPlaceholder(p.city)) updates.city = extracted.city.slice(0, 100);
            if (extracted.state && isBlankOrPlaceholder(p.state)) updates.state = extracted.state.slice(0, 2);
            if (extracted.zip && isBlankOrPlaceholder(p.zip)) updates.zip = extracted.zip.slice(0, 20);
            if (updates.city || updates.state || updates.zip) populatedFields.push('Location');

            if (Object.keys(updates).length) {
                const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
                await db.execute(
                    `UPDATE primes SET ${setClauses} WHERE id = ?`,
                    [...Object.values(updates), userId]
                );
            }
        }
    }

    const completion = await refreshProfileCompletion(db, userType, userId);
    return { populatedFields, extracted, completion };
}

module.exports = {
    extractPdfText,
    parseCapabilityStatement,
    evaluateBusinessCompletion,
    evaluateWorkerCompletion,
    evaluatePrimeCompletion,
    refreshProfileCompletion,
    populateProfileFromPdf,
    loadKnownNaics,
    cleanCertifications
};
