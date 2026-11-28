'use strict';
const crypto = require('crypto');
const path = require('path');
const fileStorage = require('./file-storage');
const policy = require('./role-policy');

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = {
    '.pdf':  { mimes: ['application/pdf', 'application/x-pdf'], canonical: 'application/pdf' },
    '.png':  { mimes: ['image/png'], canonical: 'image/png' },
    '.jpg':  { mimes: ['image/jpeg', 'image/pjpeg'], canonical: 'image/jpeg' },
    '.jpeg': { mimes: ['image/jpeg', 'image/pjpeg'], canonical: 'image/jpeg' },
    '.doc':  { mimes: ['application/msword'], canonical: 'application/msword' },
    '.docx': { mimes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'], canonical: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    '.xls':  { mimes: ['application/vnd.ms-excel'], canonical: 'application/vnd.ms-excel' },
    '.xlsx': { mimes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], canonical: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    '.csv':  { mimes: ['text/csv', 'application/csv', 'text/plain'], canonical: 'text/csv' },
    '.txt':  { mimes: ['text/plain'], canonical: 'text/plain' }
};

function validateFile(file) {
    if (!file || !Buffer.isBuffer(file.buffer)) {
        return { error: 'Upload a valid document.' };
    }
    if (file.size <= 0 || file.size > MAX_BYTES) {
        return { error: 'Document must be 10 MB or smaller.' };
    }
    const ext = path.extname(file.originalname || '').toLowerCase();
    const spec = ALLOWED[ext];
    if (!spec || !spec.mimes.includes(file.mimetype)) {
        return { error: 'Supported document types: PDF, Word (.doc/.docx), Excel (.xls/.xlsx), CSV, TXT, PNG, JPG.' };
    }
    if (ext === '.pdf') {
        if (!file.buffer.subarray(0, 5).equals(Buffer.from('%PDF-')) || !file.buffer.subarray(-2048).includes(Buffer.from('%%EOF'))) {
            return { error: 'Upload a valid PDF document.' };
        }
    } else if (ext === '.png') {
        if (!file.buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) {
            return { error: 'Upload a valid PNG image.' };
        }
    } else if (ext === '.jpg' || ext === '.jpeg') {
        if (!file.buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
            return { error: 'Upload a valid JPEG image.' };
        }
    }
    const safeName = path.basename(file.originalname || `document${ext}`).replace(/[^\w.\- ]+/g, '_').slice(0, 255) || `document${ext}`;
    return { ext, mime: spec.canonical, safeName };
}

async function saveSharedDocument(db, { senderType, senderId, receiverType, receiverId, opportunityId = null, messageId = null, file }) {
    const check = validateFile(file);
    if (check.error) {
        const err = new Error(check.error);
        err.status = 400;
        throw err;
    }
    const id = crypto.randomUUID();
    const storageName = `${id}${check.ext}`;
    await fileStorage.put('shared', storageName, file.buffer);
    try {
        await db.execute(
            `INSERT INTO shared_documents (id, sender_type, sender_id, receiver_type, receiver_id, opportunity_id, message_id, storage_name, original_name, mime_type, size_bytes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, senderType, Number(senderId), receiverType, Number(receiverId), opportunityId || null, messageId || null, storageName, check.safeName, check.mime, file.size]
        );
    } catch (err) {
        await fileStorage.remove('shared', storageName).catch(() => {});
        throw err;
    }
    return { id, original_name: check.safeName, mime_type: check.mime, size_bytes: file.size };
}

async function resolveName(db, cache, type, id) {
    if (type === 'admin') return 'EVOBRAND';
    const key = `${type}:${id}`;
    if (cache.has(key)) return cache.get(key);
    const acc = await policy.account(db, type, id);
    const name = acc ? acc.name : `${type} #${id}`;
    cache.set(key, name);
    return name;
}

async function listForUser(db, actor) {
    const [rows] = await db.execute(
        `SELECT d.*, o.title AS opportunity_title
         FROM shared_documents d
         LEFT JOIN opportunities o ON o.id = d.opportunity_id
         WHERE (d.sender_type = ? AND d.sender_id = ?)
            OR (d.receiver_type = ? AND d.receiver_id = ?)
         ORDER BY d.created_at DESC
         LIMIT 100`,
        [actor.type, actor.id, actor.type, actor.id]
    );
    const cache = new Map();
    const docs = [];
    for (const row of rows) {
        const isSender = row.sender_type === actor.type && Number(row.sender_id) === Number(actor.id);
        const sender_name = await resolveName(db, cache, row.sender_type, row.sender_id);
        const receiver_name = await resolveName(db, cache, row.receiver_type, row.receiver_id);
        docs.push({
            ...row,
            is_sender: isSender,
            sender_name,
            receiver_name,
            peer_name: isSender ? receiver_name : sender_name,
            peer_type: isSender ? row.receiver_type : row.sender_type,
            peer_id: isSender ? row.receiver_id : row.sender_id
        });
    }
    return docs;
}

async function attachmentsByMessage(db, messageIds) {
    const ids = [...new Set((messageIds || []).map(Number).filter(n => Number.isSafeInteger(n) && n > 0))];
    const byMsg = new Map();
    if (!ids.length) return byMsg;
    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await db.execute(
        `SELECT id, message_id, original_name, mime_type, size_bytes FROM shared_documents WHERE message_id IN (${placeholders}) ORDER BY created_at ASC`,
        ids
    );
    for (const row of rows) {
        if (!byMsg.has(row.message_id)) byMsg.set(row.message_id, []);
        byMsg.get(row.message_id).push(row);
    }
    return byMsg;
}

module.exports = {
    MAX_BYTES,
    validateFile,
    saveSharedDocument,
    listForUser,
    attachmentsByMessage
};
