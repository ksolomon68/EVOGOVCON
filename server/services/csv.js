'use strict';
// RFC 4180 CSV. Cells that a spreadsheet would run as a formula are prefixed
// with an apostrophe, since exported values come from member-entered text.
function cell(value) {
    if (value === null || value === undefined) return '';
    let text = Array.isArray(value) ? value.join('; ') : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
function toCsv(headers, rows) {
    return [headers, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
function send(res, filename, headers, rows) {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.type('text/csv; charset=utf-8').attachment(filename).send('\ufeff' + toCsv(headers, rows));
}
module.exports = { cell, toCsv, send };
