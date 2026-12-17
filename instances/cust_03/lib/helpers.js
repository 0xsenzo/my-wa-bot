const fs = require('fs');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const config = require('../config');

function ensureDirs() {
    if (!fs.existsSync(config.TEMP_DIR)) {
        fs.mkdirSync(config.TEMP_DIR, { recursive: true });
    }
}

function loadJsonFile(filePath) {
    try {
        if (!fs.existsSync(filePath)) return {};
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (_) {
        return {};
    }
}

function saveJsonFile(filePath, data) {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
}

function loadAntiLinkGroups() {
    return loadJsonFile(config.ANTILINK_FILE);
}

function saveAntiLinkGroups(data) {
    saveJsonFile(config.ANTILINK_FILE, data);
}

function loadWelcomeGroups() {
    return loadJsonFile(config.WELCOME_FILE);
}

function saveWelcomeGroups(data) {
    saveJsonFile(config.WELCOME_FILE, data);
}

function unwrapMessage(msg) {
    let m = msg?.message;
    let guard = 0;
    while (m && guard < 6) {
        if (m.ephemeralMessage?.message) {
            m = m.ephemeralMessage.message;
        } else if (m.viewOnceMessage?.message) {
            m = m.viewOnceMessage.message;
        } else if (m.viewOnceMessageV2?.message) {
            m = m.viewOnceMessageV2.message;
        } else if (m.viewOnceMessageV2Extension?.message) {
            m = m.viewOnceMessageV2Extension.message;
        } else if (m.documentWithCaptionMessage?.message) {
            m = m.documentWithCaptionMessage.message;
        } else {
            break;
        }
        guard++;
    }
    return m || null;
}

function getMessageText(msg) {
    const m = unwrapMessage(msg);
    if (!m) return '';
    return (
        m.conversation ||
        m.extendedTextMessage?.text ||
        m.imageMessage?.caption ||
        m.videoMessage?.caption ||
        m.documentMessage?.caption ||
        ''
    ).trim();
}

function containsLink(text) {
    if (!text) return false;
    return /(https?:\/\/|www\.|chat\.whatsapp\.com\/|whatsapp\.com\/channel\/|t\.me\/|discord\.gg\/)/i.test(text);
}

function getContextInfo(m) {
    if (!m) return null;
    return (
        m.extendedTextMessage?.contextInfo ||
        m.imageMessage?.contextInfo ||
        m.videoMessage?.contextInfo ||
        m.audioMessage?.contextInfo ||
        m.documentMessage?.contextInfo ||
        m.stickerMessage?.contextInfo ||
        null
    );
}

function getTargetUser(msg, args) {
    const m = unwrapMessage(msg);
    const ctx = getContextInfo(m);

    if (ctx?.mentionedJid && ctx.mentionedJid.length > 0) {
        return ctx.mentionedJid[0];
    }

    if (ctx?.participant) {
        return ctx.participant;
    }

    if (args[0]) {
        const digits = args[0].replace(/[^0-9]/g, '');
        if (digits.length >= 9) return `${digits}@s.whatsapp.net`;
    }
    return null;
}

function extractMediaFromObj(obj) {
    if (!obj) return null;
    const unwrapped = obj.ephemeralMessage?.message || obj.viewOnceMessage?.message || obj.viewOnceMessageV2?.message || obj;

    if (unwrapped.imageMessage) return { type: 'image', media: unwrapped.imageMessage };
    if (unwrapped.videoMessage) return { type: 'video', media: unwrapped.videoMessage };
    if (unwrapped.audioMessage) return { type: 'audio', media: unwrapped.audioMessage };
    if (unwrapped.documentMessage) return { type: 'document', media: unwrapped.documentMessage };
    if (unwrapped.stickerMessage) return { type: 'sticker', media: unwrapped.stickerMessage };

    return null;
}

function extractMediaMessage(msg) {
    const m = unwrapMessage(msg);
    if (!m) return null;

    const direct = extractMediaFromObj(m);
    if (direct) return direct;

    const ctx = getContextInfo(m);
    if (ctx?.quotedMessage) {
        return extractMediaFromObj(ctx.quotedMessage);
    }

    return null;
}

async function mediaToBuffer(mediaObj, mediaType) {
    const streamType = mediaType === 'sticker' ? 'sticker' : mediaType;
    const stream = await downloadContentFromMessage(mediaObj, streamType);
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

module.exports = {
    ensureDirs,
    loadAntiLinkGroups,
    saveAntiLinkGroups,
    loadWelcomeGroups,
    saveWelcomeGroups,
    unwrapMessage,
    getMessageText,
    containsLink,
    getTargetUser,
    extractMediaMessage,
    mediaToBuffer
};