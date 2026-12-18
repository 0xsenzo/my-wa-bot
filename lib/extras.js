const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');
const config = require('../config');

const execFileAsync = promisify(execFile);

const DATA_DIR = config.DATA_DIR || path.join(process.cwd(), 'data');
const CUST = config.CUST_ID || 'default';

const SETTINGS_FILE = path.join(DATA_DIR, `${CUST}_settings.json`);
const HISTORY_FILE = path.join(DATA_DIR, `${CUST}_history.json`);
const EDITS_FILE = path.join(DATA_DIR, `${CUST}_edits.json`);
const SAVED_FILE = path.join(DATA_DIR, `${CUST}_saved.json`);

const DEFAULT_SETTINGS = {
    lang: 'si',
    autoTranslate: false,
    uiTitle: 'ELEROTZ ULTRA',
    uiFooter: config.BRAND_FOOTER || 'Powered by ELEROTZ',
    oneViewGroup: true,
    oneViewPrivate: true,
    antiDelete: true,
    antiEdit: true,
    antiSpam: true,
    readReceiptLog: true,
    markReadAfterSend: false
};

const spamBuckets = new Map();
const readReceipts = new Map();

function readJson(file, fallback) {
    try {
        if (!fs.existsSync(file)) return fallback;
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
        return fallback;
    }
}

function writeJson(file, data) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function getSettings() {
    return { ...DEFAULT_SETTINGS, ...readJson(SETTINGS_FILE, {}) };
}

function updateSettings(patch) {
    const next = { ...getSettings(), ...patch };
    writeJson(SETTINGS_FILE, next);
    return next;
}

function appendChatHistory(chatJid, entry) {
    const store = readJson(HISTORY_FILE, {});
    const list = store[chatJid] || [];
    list.push({ ...entry, ts: Date.now() });
    store[chatJid] = list.slice(-100);
    writeJson(HISTORY_FILE, store);
}

function getChatHistory(chatJid, limit = 15) {
    const store = readJson(HISTORY_FILE, {});
    return (store[chatJid] || []).slice(-limit);
}

function recordEditHistory(msgId, chatJid, sender, oldText, newText) {
    const store = readJson(EDITS_FILE, {});
    const list = store[msgId] || [];
    list.push({
        chatJid,
        sender,
        before: list.length ? list[list.length - 1].after : oldText,
        after: newText,
        ts: Date.now()
    });
    store[msgId] = list.slice(-20);
    writeJson(EDITS_FILE, store);
    return store[msgId];
}

function getEditHistory(msgId) {
    const store = readJson(EDITS_FILE, {});
    return store[msgId] || [];
}

function saveMarkedMessage(userJid, item) {
    const store = readJson(SAVED_FILE, {});
    const list = store[userJid] || [];
    list.unshift({ ...item, id: `S${Date.now().toString(36).toUpperCase()}`, ts: Date.now() });
    store[userJid] = list.slice(-50);
    writeJson(SAVED_FILE, store);
    return store[userJid][0];
}

function getSavedMessages(userJid) {
    const store = readJson(SAVED_FILE, {});
    return store[userJid] || [];
}

function extractViewOnce(msg) {
    const v1 = msg?.viewOnceMessage?.message;
    const v2 = msg?.viewOnceMessageV2?.message;
    const v2Ext = msg?.viewOnceMessageV2Extension?.message;
    const inner = v1 || v2 || v2Ext;
    if (!inner) return null;
    if (inner.imageMessage) return { type: 'image', media: inner.imageMessage };
    if (inner.videoMessage) return { type: 'video', media: inner.videoMessage };
    if (inner.audioMessage) return { type: 'audio', media: inner.audioMessage };
    return null;
}

function checkAntiSpam(chatJid, senderJid, maxMsgs = 6, windowMs = 6000) {
    const key = `${chatJid}:${senderJid}`;
    const now = Date.now();
    const arr = (spamBuckets.get(key) || []).filter(t => now - t < windowMs);
    arr.push(now);
    spamBuckets.set(key, arr);
    return arr.length > maxMsgs;
}

function recordReadReceipt(msgId, readerJid) {
    readReceipts.set(msgId, { readerJid, readAt: Date.now() });
}

function getReadReceipt(msgId) {
    return readReceipts.get(msgId) || null;
}

async function translateText(text, targetLang = 'en') {
    if (!text) return '';
    try {
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;
        const res = await fetch(url);
        if (!res.ok) return text;
        const data = await res.json();
        return (data?.[0] || []).map(part => part?.[0] || '').join('') || text;
    } catch (_) {
        return text;
    }
}

async function textToVoiceBuffer(text, lang = 'en') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elerotz-tts-'));
    const outFile = path.join(tmpDir, 'tts.mp3');
    try {
        const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(text.slice(0, 200))}&tl=${encodeURIComponent(lang)}&client=tw-ob`;
        const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (res.ok) return Buffer.from(await res.arrayBuffer());
        await execFileAsync('espeak-ng', ['-w', outFile, text], { timeout: 15000 });
        return fs.readFileSync(outFile);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

async function generateImageBuffer(prompt, engine = 'auto') {
    const clean = prompt.trim();
    if (engine === 'perchance' && process.env.ENABLE_PERCHANCE === 'true') {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elerotz-pc-'));
        const outPath = path.join(tmpDir, 'out.png');
        try {
            await execFileAsync(
                'python3',
                ['-c', `import asyncio; from perchance import PerchanceGenerator; asyncio.run(PerchanceGenerator().generate(${JSON.stringify(clean)}, output_path=${JSON.stringify(outPath)}))`],
                { timeout: 120000 }
            );
            if (fs.existsSync(outPath)) return fs.readFileSync(outPath);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    }

    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(clean)}?nologo=true`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('Image generation failed');
    return Buffer.from(await res.arrayBuffer());
}

module.exports = {
    getSettings,
    updateSettings,
    appendChatHistory,
    getChatHistory,
    recordEditHistory,
    getEditHistory,
    saveMarkedMessage,
    getSavedMessages,
    extractViewOnce,
    checkAntiSpam,
    recordReadReceipt,
    getReadReceipt,
    translateText,
    textToVoiceBuffer,
    generateImageBuffer
};
