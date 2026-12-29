'use strict';

const MONTHS = {
    january: '01', february: '02', march: '03', april: '04', may: '05', june: '06',
    july: '07', august: '08', september: '09', october: '10', november: '11', december: '12',
    jan: '01', feb: '02', mar: '03', apr: '04', jun: '06',
    jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12'
};

function parseLocalDateTime(raw, defaultTime = '17:00') {
    if (!raw) return null;
    const s = String(raw).trim();
    if (!s) return null;

    // 1. ISO / SQL: YYYY-MM-DD or YYYY-MM-DD[T ]HH:MM(:SS)?
    const iso = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
    if (iso) {
        return { date: iso[1], time: iso[2] || defaultTime };
    }

    // 2. US slash: MM/DD/YYYY [H:MM [AM|PM]]
    const slash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?)?/i);
    if (slash) {
        const mm = slash[1].padStart(2, '0');
        const dd = slash[2].padStart(2, '0');
        const yyyy = slash[3];
        if (!slash[4]) return { date: `${yyyy}-${mm}-${dd}`, time: defaultTime };
        let hr = Number(slash[4]);
        const min = slash[5];
        const mer = (slash[6] || '').toUpperCase();
        if (mer === 'PM' && hr < 12) hr += 12;
        if (mer === 'AM' && hr === 12) hr = 0;
        return { date: `${yyyy}-${mm}-${dd}`, time: `${String(hr).padStart(2, '0')}:${min}` };
    }

    // 3. Long month: "January 27, 2027"
    const named = s.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/);
    if (named) {
        const mm = MONTHS[named[1].toLowerCase()];
        if (mm) {
            const dd = named[2].padStart(2, '0');
            return { date: `${named[3]}-${mm}-${dd}`, time: defaultTime };
        }
    }

    return null;
}

// Convert a wall-clock local date/time in an IANA timezone (e.g. 'America/Los_Angeles',
// 'America/New_York', 'America/Chicago') to { date: 'YYYY-MM-DD', time: 'HH:MM' } in UTC.
function localToUtc(raw, timeZone, defaultTime = '17:00') {
    const parsed = parseLocalDateTime(raw, defaultTime);
    if (!parsed) return { date: null, time: null };
    if (!parsed.time) return { date: parsed.date, time: null };

    const guess = new Date(`${parsed.date}T${parsed.time.slice(0, 5)}:00Z`);
    if (Number.isNaN(guess.getTime())) return { date: parsed.date, time: null };

    const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        }).formatToParts(guess).map(p => [p.type, p.value])
    );
    const asLocal = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    const utc = new Date(guess.getTime() + (guess.getTime() - asLocal));
    return { date: utc.toISOString().slice(0, 10), time: utc.toISOString().slice(11, 16) };
}

// Parse a timestamp that is already stored in UTC ("YYYY-MM-DD HH:MM:SS" or ISO).
function utcPartsDirect(raw) {
    const parsed = parseLocalDateTime(raw, null);
    if (!parsed) return { date: null, time: null };
    return { date: parsed.date, time: parsed.time ? parsed.time.slice(0, 5) : null };
}

const ENTITIES = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&nbsp;': ' ',
    '&ndash;': '–',
    '&mdash;': '—'
};

function stripHtml(input) {
    if (!input) return '';
    return String(input)
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\/\s*(?:p|div|li|tr|h[1-6])\s*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&(amp|lt|gt|quot|apos|nbsp|ndash|mdash|#39);/gi, m => ENTITIES[m.toLowerCase()] || ' ')
        .replace(/&#(\d+);/g, (_, code) => {
            const n = Number(code);
            return n >= 32 ? String.fromCharCode(n) : ' ';
        })
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
            const n = parseInt(hex, 16);
            return n >= 32 ? String.fromCharCode(n) : ' ';
        })
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]+/g, "'")
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n+/g, '\n')
        .trim();
}

module.exports = { parseLocalDateTime, localToUtc, utcPartsDirect, stripHtml };
