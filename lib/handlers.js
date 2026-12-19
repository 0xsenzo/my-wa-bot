const config = require('../config');
const {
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
} = require('./helpers');
const { buildWebpSticker } = require('./sticker');
const extras = require('./extras');
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');

const execFileAsync = promisify(execFile);

const COPYRIGHT_LINE = '© ELEROTZ_studio';

const antiLinkGroups = loadAntiLinkGroups();
const welcomeGroups = loadWelcomeGroups();

const messageStore = new Map();
const MAX_STORED_MESSAGES = 500;

function storeMessage(msg) {
    if (!msg?.key?.id || !msg?.message) return;
    const keyId = msg.key.id;
    if (messageStore.has(keyId)) {
        messageStore.delete(keyId);
    }
    messageStore.set(keyId, msg);
    if (messageStore.size > MAX_STORED_MESSAGES) {
        const oldestKey = messageStore.keys().next().value;
        messageStore.delete(oldestKey);
    }
}

async function reactMsg(sock, m, emoji) {
    try {
        if (!m?.key) return;
        await sock.sendMessage(m.key.remoteJid, {
            react: { text: emoji, key: m.key }
        });
    } catch (_) {}
}

function decodeHtmlEntities(str) {
    return (str || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

function isHttpUrl(str) {
    try {
        const u = new URL((str || '').trim());
        return u.protocol === 'http:' || u.protocol === 'https:';
    } catch (_) {
        return false;
    }
}

function extractFirstUrl(str) {
    const cleaned = (str || '').replace(/\]\(/g, ' ');
    const match = cleaned.match(/https?:\/\/[^\s<>)"'\]]+/i);
    return match ? match[0].replace(/[.,;!?)\]]+$/, '') : '';
}

function getQuotedContext(m) {
    const unwrapped = unwrapMessage(m);
    return (
        unwrapped?.extendedTextMessage?.contextInfo ||
        unwrapped?.imageMessage?.contextInfo ||
        unwrapped?.videoMessage?.contextInfo ||
        unwrapped?.documentMessage?.contextInfo ||
        unwrapped?.audioMessage?.contextInfo ||
        null
    );
}

function getRepliedText(m) {
    const qMsg = getQuotedContext(m)?.quotedMessage;
    if (!qMsg) return '';
    return (
        qMsg.conversation ||
        qMsg.extendedTextMessage?.text ||
        qMsg.imageMessage?.caption ||
        qMsg.videoMessage?.caption ||
        qMsg.documentMessage?.caption ||
        ''
    );
}

function extractEditedMessage(unwrapped) {
    const p = unwrapped?.protocolMessage;
    if (!p || p.type !== 14) return null;
    const targetId = p.key?.id;
    const edited = p.editedMessage;
    if (!targetId || !edited) return null;
    const newText =
        edited.conversation ||
        edited.extendedTextMessage?.text ||
        edited.imageMessage?.caption ||
        edited.videoMessage?.caption ||
        '';
    return { targetId, newText };
}

function buildSocialSearchLinks(query) {
    const q = encodeURIComponent(query);
    return [
        { title: 'YouTube', emoji: '▶️', url: `https://www.youtube.com/results?search_query=${q}` },
        { title: 'TikTok', emoji: '🎵', url: `https://www.tiktok.com/search?q=${q}` },
        { title: 'Instagram', emoji: '📸', url: `https://www.instagram.com/explore/search/keyword/?q=${q}` },
        { title: 'Reddit', emoji: '👽', url: `https://www.reddit.com/search/?q=${q}` },
        { title: 'X (Twitter)', emoji: '🐦', url: `https://x.com/search?q=${q}` },
        { title: 'Google', emoji: '🌐', url: `https://www.google.com/search?q=${q}` }
    ];
}

async function searchWeb(rawInput) {
    const trimmed = (rawInput || '').trim();
    const parts = trimmed.split(/\s+/);
    const firstWord = (parts[0] || '').toLowerCase();

    const platformAliases = {
        yt: 'YouTube',
        youtube: 'YouTube',
        tt: 'TikTok',
        tiktok: 'TikTok',
        ig: 'Instagram',
        insta: 'Instagram',
        instagram: 'Instagram',
        rd: 'Reddit',
        reddit: 'Reddit',
        x: 'X (Twitter)',
        twitter: 'X (Twitter)'
    };

    let targetPlatform = null;
    let query = trimmed;

    if (platformAliases[firstWord] && parts.length > 1) {
        targetPlatform = platformAliases[firstWord];
        query = parts.slice(1).join(' ');
    }

    const socialLinks = buildSocialSearchLinks(query);
    const webItems = [];

    try {
        const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=2`;
        const res = await fetch(wikiUrl, { headers: { 'User-Agent': 'ELEROTZ-WA-Bot/1.0' } });
        if (res.ok) {
            const data = await res.json();
            for (const r of data?.query?.search || []) {
                webItems.push({
                    title: decodeHtmlEntities(r.title),
                    snippet: decodeHtmlEntities((r.snippet || '').replace(/<[^>]+>/g, '')),
                    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`
                });
            }
        }
    } catch (_) {}

    try {
        const ddgUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
        const res = await fetch(ddgUrl, { headers: { 'User-Agent': 'ELEROTZ-WA-Bot/1.0' } });
        if (res.ok) {
            const data = await res.json();
            if (data.AbstractText) {
                webItems.unshift({
                    title: decodeHtmlEntities(data.Heading || query),
                    snippet: decodeHtmlEntities(data.AbstractText),
                    url: data.AbstractURL || ''
                });
            }
        }
    } catch (_) {}

    if (webItems.length < 2) {
        try {
            const ddgQuery = targetPlatform ? `${query} site:${targetPlatform.split(' ')[0].toLowerCase()}.com` : query;
            const htmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(ddgQuery)}`;
            const res = await fetch(htmlUrl, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
            });
            if (res.ok) {
                const html = await res.text();
                const linkMatches = [...html.matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
                const snippetMatches = [...html.matchAll(/<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)];
                for (let i = 0; i < Math.min(linkMatches.length, 3); i++) {
                    const rawHref = linkMatches[i][1];
                    const title = decodeHtmlEntities(linkMatches[i][2].replace(/<[^>]+>/g, '').trim());
                    const snippet = snippetMatches[i]
                        ? decodeHtmlEntities(snippetMatches[i][1].replace(/<[^>]+>/g, '').trim())
                        : '';
                    let cleanUrl = rawHref;
                    try {
                        const parsed = new URL(rawHref.startsWith('//') ? `https:${rawHref}` : rawHref);
                        const uddg = parsed.searchParams.get('uddg');
                        if (uddg) cleanUrl = decodeURIComponent(uddg);
                    } catch (_) {}
                    if (title) webItems.push({ title, snippet, url: cleanUrl });
                }
            }
        } catch (_) {}
    }

    const filteredSocial = targetPlatform
        ? socialLinks.filter(s => s.title === targetPlatform)
        : socialLinks;

    return { query, targetPlatform, socialLinks: filteredSocial, webItems: webItems.slice(0, 3) };
}

async function searchMediaItems(type, query) {
    const cleanQ = (query || '').trim();
    if (!cleanQ) return [];

    if (type === 'photo') {
        const items = [];
        try {
            const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(cleanQ)}&gsrlimit=4&prop=imageinfo&iiprop=url&format=json`;
            const res = await fetch(commonsUrl, { headers: { 'User-Agent': 'ELEROTZ-WA-Bot/1.0' } });
            if (res.ok) {
                const data = await res.json();
                for (const p of Object.values(data?.query?.pages || {})) {
                    const imgUrl = p?.imageinfo?.[0]?.url || '';
                    const cleanTitle = (p?.title || '').replace(/^File:/i, '').trim();
                    if (cleanTitle && isHttpUrl(imgUrl) && /\.(jpg|jpeg|png|webp)$/i.test(imgUrl)) {
                        items.push({ title: cleanTitle, url: imgUrl });
                    }
                }
            }
        } catch (_) {}
        return items.slice(0, 4);
    }

    const searchPrefix = type === 'audio' ? `ytsearch4:${cleanQ} audio` : `ytsearch4:${cleanQ}`;
    const { stdout } = await execFileAsync(
        'yt-dlp',
        ['--dump-json', '--no-playlist', '--skip-download', searchPrefix],
        { maxBuffer: 10 * 1024 * 1024 }
    );

    return stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => {
            try {
                const info = JSON.parse(line);
                return {
                    title: info.title || 'Untitled',
                    duration: info.duration_string || '',
                    url: info.webpage_url || info.original_url || ''
                };
            } catch (_) {
                return null;
            }
        })
        .filter(item => item && isHttpUrl(item.url));
}

async function downloadFromUrl(url, mode = 'video') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elerotz-dl-'));
    try {
        if (mode === 'photo') {
            const headers = {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
            };
            const res = await fetch(url, { headers, redirect: 'follow' });
            if (!res.ok) throw new Error('Image fetch failed');

            const contentType = (res.headers.get('content-type') || '').toLowerCase();
            let imageUrl = url;

            if (!contentType.startsWith('image/')) {
                const html = await res.text();
                const ogMatch =
                    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
                    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
                    html.match(/https:\/\/i\.pinimg\.com\/[^\s"'<>\\]+/i);

                if (!ogMatch || !(ogMatch[1] || ogMatch[0])) {
                    throw new Error('URL does not point to a direct image');
                }
                imageUrl = decodeHtmlEntities(ogMatch[1] || ogMatch[0]);
            }

            const imgRes = await fetch(imageUrl, { headers, redirect: 'follow' });
            if (!imgRes.ok) throw new Error('Resolved image fetch failed');
            const imgType = (imgRes.headers.get('content-type') || '').toLowerCase();
            if (!imgType.startsWith('image/')) {
                throw new Error('URL does not point to a direct image');
            }

            const buffer = Buffer.from(await imgRes.arrayBuffer());
            return { type: 'image', buffer };
        }

        const outTemplate = path.join(tmpDir, 'media.%(ext)s');
        const commonArgs = ['--no-playlist', '--no-warnings', '-o', outTemplate];

        if (mode === 'audio') {
            try {
                await execFileAsync('yt-dlp', ['-x', '--audio-format', 'mp3', ...commonArgs, url], {
                    maxBuffer: 20 * 1024 * 1024,
                    timeout: 180000
                });
            } catch (_) {
                await execFileAsync('yt-dlp', ['-f', 'bestaudio[ext=m4a]/bestaudio/best', ...commonArgs, url], {
                    maxBuffer: 20 * 1024 * 1024,
                    timeout: 180000
                });
            }
        } else {
            try {
                await execFileAsync(
                    'yt-dlp',
                    [
                        '-f',
                        'best[height<=720][ext=mp4]/best[ext=mp4]/bestvideo[height<=720]+bestaudio/best',
                        '--merge-output-format',
                        'mp4',
                        ...commonArgs,
                        url
                    ],
                    { maxBuffer: 20 * 1024 * 1024, timeout: 180000 }
                );
            } catch (_) {
                await execFileAsync('yt-dlp', ['-f', 'best', ...commonArgs, url], {
                    maxBuffer: 20 * 1024 * 1024,
                    timeout: 180000
                });
            }
        }

        const files = fs.readdirSync(tmpDir);
        if (!files.length) throw new Error('No output file generated');

        const filePath = path.join(tmpDir, files[0]);
        const buffer = fs.readFileSync(filePath);
        return { type: mode === 'audio' ? 'audio' : 'video', buffer, fileName: files[0] };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

async function fetchGoogleTranslate(text, targetLang = 'en') {
    const cleanLang = (targetLang || 'en').toLowerCase();
    try {
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(cleanLang)}&dt=t&q=${encodeURIComponent(text)}`;
        const res = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0' }
        });
        if (res.ok) {
            const data = await res.json();
            const translated = (data?.[0] || []).map(part => part?.[0] || '').join('').trim();
            if (translated) return translated;
        }
    } catch (_) {}

    const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=autodetect|${encodeURIComponent(cleanLang)}`;
    const mmRes = await fetch(mmUrl, { headers: { 'User-Agent': 'ELEROTZ-WA-Bot/1.0' } });
    if (!mmRes.ok) throw new Error(`Translate failed (${mmRes.status})`);
    const mmData = await mmRes.json();
    const mmText = (mmData?.responseData?.translatedText || '').trim();
    if (!mmText) throw new Error('Empty translation');
    return mmText;
}

async function fetchGoogleTtsBuffer(text, lang = 'en') {
    const cleanLang = (lang || 'en').toLowerCase().split('-')[0];
    const chunks = (text || '').match(/.{1,180}(\s|$)/g) || [text];
    const parts = [];
    for (const rawChunk of chunks.slice(0, 3)) {
        const q = encodeURIComponent(rawChunk.trim());
        if (!q) continue;
        const endpoints = [
            `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(cleanLang)}&client=tw-ob&q=${q}`,
            `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(cleanLang)}&client=gtx&q=${q}`,
            `https://api.streamelements.com/kappa/v2/speech?voice=Brian&text=${q}`
        ];
        let chunkBuf = null;
        for (const url of endpoints) {
            try {
                const res = await fetch(url, {
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
                        'Referer': 'https://translate.google.com/'
                    }
                });
                if (!res.ok) continue;
                const ct = (res.headers.get('content-type') || '').toLowerCase();
                const buf = Buffer.from(await res.arrayBuffer());
                const looksLikeMp3 =
                    buf.length > 1500 &&
                    (ct.includes('audio') || buf[0] === 0xff || buf.slice(0, 3).toString() === 'ID3');
                if (looksLikeMp3) {
                    chunkBuf = buf;
                    break;
                }
            } catch (_) {}
        }
        if (chunkBuf) parts.push(chunkBuf);
    }
    if (!parts.length) throw new Error('TTS returned invalid or blocked audio');
    return Buffer.concat(parts);
}

async function generateCloudflareImage(prompt) {
    const accountId = process.env.CF_ACCOUNT_ID;
    const token = process.env.CF_API_TOKEN;
    if (!accountId || !token) return null;

    const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/stabilityai/stable-diffusion-xl-base-1.0`;
    const res = await fetch(url, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ prompt })
    });
    if (!res.ok) throw new Error(`Cloudflare AI HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
}

async function handleViewOnceReport(sock, m, unwrapped, settings) {
    const vo = extras.extractViewOnce(unwrapped);
    if (!vo) return false;

    const chatJid = m.key.remoteJid;
    const isGroup = chatJid.endsWith('@g.us');
    if (isGroup && !settings.oneViewGroup) return false;
    if (!isGroup && !settings.oneViewPrivate) return false;

    const sender = isGroup ? (m.key.participant || chatJid) : chatJid;
    const target = isGroup ? chatJid : (config.OWNER_NUMBER || chatJid);
    const caption = `👁️ *ONE-VIEW DETECTED* (${isGroup ? 'Group' : 'Private'})\n👤 @${sender.split('@')[0]}\n${settings.uiFooter} ✨`;

    try {
        const buf = await mediaToBuffer(vo.media, vo.type);
        if (vo.type === 'image') {
            await sock.sendMessage(target, { image: buf, caption, mentions: [sender] });
        } else if (vo.type === 'video') {
            await sock.sendMessage(target, { video: buf, caption, mentions: [sender] });
        } else if (vo.type === 'audio') {
            await sock.sendMessage(target, { text: caption, mentions: [sender] });
            await sock.sendMessage(target, { audio: buf, mimetype: vo.media.mimetype || 'audio/mp4', ptt: false });
        }
        return true;
    } catch (err) {
        console.error('👁️ View-Once Error:', err);
        return false;
    }
}

async function handleEditReport(sock, m, unwrapped, settings) {
    const ed = extractEditedMessage(unwrapped);
    if (!ed || !settings.antiEdit) return false;

    const chatJid = m.key.remoteJid;
    const isGroup = chatJid.endsWith('@g.us');
    const sender = isGroup ? (m.key.participant || chatJid) : chatJid;
    const cached = messageStore.get(ed.targetId);
    const oldText = cached ? getMessageText(cached) : '(Cached text not found)';
    const history = extras.recordEditHistory(ed.targetId, chatJid, sender, oldText, ed.newText);
    const latest = history[history.length - 1];
    const target = isGroup ? chatJid : (config.OWNER_NUMBER || chatJid);

    await sock.sendMessage(target, {
        text: `✏️ *MESSAGE EDITED*\n👤 @${sender.split('@')[0]}\n🛑 *Before:* ${latest.before}\n✅ *After:* ${latest.after}\n${settings.uiFooter} ✨`,
        mentions: [sender]
    });
    return true;
}

async function handleDeleteReport(sock, m) {
    const settings = extras.getSettings();
    if (!settings.antiDelete) return;

    const unwrapped = unwrapMessage(m);
    const protocolMsg = unwrapped?.protocolMessage;
    if (!protocolMsg || protocolMsg.type !== 0) return;

    const deletedKey = protocolMsg.key;
    if (!deletedKey?.id) return;

    const cached = messageStore.get(deletedKey.id);
    const chatJid = m.key.remoteJid;
    const isGroup = chatJid.endsWith('@g.us');
    const deleterJid = isGroup
        ? (m.key.participant || deletedKey.participant || chatJid)
        : (deletedKey.participant || chatJid);
    const deleterName = m.pushName || cached?.pushName || deleterJid.split('@')[0];
    const deleterNum = deleterJid.split('@')[0];
    const reportTarget = isGroup ? chatJid : (config.OWNER_NUMBER || chatJid);

    const deletedText = cached ? getMessageText(cached) : '';
    const deletedMedia = cached ? extractMediaMessage(cached) : null;

    let bodyPart = '';
    if (deletedText) bodyPart = `📝 *Deleted Message:*\n${deletedText}`;
    else if (deletedMedia) bodyPart = `📎 *Deleted Media:* ${deletedMedia.type.toUpperCase()}`;
    else bodyPart = '⚠️ *Message content store එකේ තිබුණේ නෑ.*';

    const reportText = `╭━━━〔 *🕵️‍♂️ ANTI-DELETE REPORT* 〕━━━╮
┃ 👤 *Name:* ${deleterName}
┃ 📱 *Number:* @${deleterNum}
┃ 📍 *Chat:* ${isGroup ? 'Group 👥' : 'Private 💬'}
┃ 🕒 *Time:* ${new Date().toLocaleTimeString('en-LK')}
┃ ${bodyPart}
┃ ${settings.uiFooter} ✨
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`;

    try {
        if (deletedMedia) {
            const buf = await mediaToBuffer(deletedMedia.media, deletedMedia.type);
            if (deletedMedia.type === 'image') {
                await sock.sendMessage(reportTarget, { image: buf, caption: reportText, mentions: [deleterJid] });
                return;
            }
            if (deletedMedia.type === 'video') {
                await sock.sendMessage(reportTarget, { video: buf, caption: reportText, mentions: [deleterJid] });
                return;
            }
            if (deletedMedia.type === 'audio') {
                await sock.sendMessage(reportTarget, { text: reportText, mentions: [deleterJid] });
                await sock.sendMessage(reportTarget, { audio: buf, mimetype: deletedMedia.media.mimetype || 'audio/mp4', ptt: false });
                return;
            }
            if (deletedMedia.type === 'document') {
                await sock.sendMessage(reportTarget, { text: reportText, mentions: [deleterJid] });
                await sock.sendMessage(reportTarget, {
                    document: buf,
                    mimetype: deletedMedia.media.mimetype || 'application/octet-stream',
                    fileName: deletedMedia.media.fileName || 'deleted_file'
                });
                return;
            }
            if (deletedMedia.type === 'sticker') {
                await sock.sendMessage(reportTarget, { text: reportText, mentions: [deleterJid] });
                await sock.sendMessage(reportTarget, { sticker: buf });
                return;
            }
        }
        await sock.sendMessage(reportTarget, { text: reportText, mentions: [deleterJid] });
    } catch (err) {
        console.error('🕵️‍♂️ Delete Report Error:', err);
    }
}

async function handleGroupParticipantsUpdate(sock, event) {
    const { id, participants, action } = event;
    if (!id || !participants?.length || !welcomeGroups[id]) return;
    if (action !== 'add' && action !== 'remove') return;

    const settings = extras.getSettings();
    try {
        const metadata = await sock.groupMetadata(id);
        const groupName = metadata.subject || 'Group';
        const memberCount = metadata.participants.length;

        let groupPpUrl = null;
        try {
            groupPpUrl = await sock.profilePictureUrl(id, 'image');
        } catch (_) {}

        for (const userJid of participants) {
            const num = userJid.split('@')[0];
            const txt = action === 'add'
                ? `🎉 Welcome *@${num}* to *${groupName}*! (${memberCount} members)\n${settings.uiFooter} ✨`
                : `👋 Goodbye *@${num}* from *${groupName}*! (${memberCount} left)\n${settings.uiFooter} ✨`;

            if (groupPpUrl) {
                await sock.sendMessage(id, { image: { url: groupPpUrl }, caption: txt, mentions: [userJid] });
            } else {
                await sock.sendMessage(id, { text: txt, mentions: [userJid] });
            }
        }
    } catch (err) {
        console.error('👋 Welcome/Goodbye Error:', err);
    }
}

function handleReceiptUpdate(updates) {
    for (const u of updates || []) {
        const ids = u?.key?.id ? [u.key.id] : (u?.messageIds || []);
        const reader = u?.participant || u?.key?.remoteJid || '';
        for (const id of ids) extras.recordReadReceipt(id, reader);
    }
}

async function handleIncomingMessage(sock, m) {
    const unwrapped = unwrapMessage(m);
    if (!unwrapped || m?.key?.fromMe) return;

    const settings = extras.getSettings();

    if (await handleEditReport(sock, m, unwrapped, settings)) return;
    if (unwrapped.protocolMessage?.type === 0) {
        await handleDeleteReport(sock, m);
        return;
    }

    storeMessage(m);
    await handleViewOnceReport(sock, m, unwrapped, settings);

    const startTime = Date.now();
    const from = m.key.remoteJid;
    const isGroup = from.endsWith('@g.us');
    const sender = isGroup ? m.key.participant : from;
    const senderNum = (sender || '').split(':')[0].split('@')[0];
    const ownerNum = (config.OWNER_NUMBER || '').split(':')[0].split('@')[0];
    const isOwner = sender === config.OWNER_NUMBER || (ownerNum && senderNum === ownerNum);
    const body = (getMessageText(m) || '').trim();

    extras.appendChatHistory(from, { id: m.key.id, sender, text: body });

    if (settings.antiSpam && !isOwner && extras.checkAntiSpam(from, sender)) {
        await sock.sendMessage(from, {
            text: `🚫 *ANTI-SPAM!* @${sender.split('@')[0]} slow down!\n${settings.uiFooter} ✨`,
            mentions: [sender]
        });
        return;
    }

    let groupMetadata = null;
    let isSenderAdmin = false;
    let isBotAdmin = false;
    const adminSet = new Set();

    if (isGroup) {
        try {
            groupMetadata = await sock.groupMetadata(from);
            const botNum = (sock.user?.id || '').split(':')[0].split('@')[0];
            const botLidNum = (sock.user?.lid || '').split(':')[0].split('@')[0];

            const adminNums = new Set();
            for (const p of groupMetadata.participants || []) {
                if (p.admin === 'admin' || p.admin === 'superadmin') {
                    adminSet.add(p.id);
                    if (p.jid) adminSet.add(p.jid);
                    if (p.lid) adminSet.add(p.lid);
                    adminNums.add((p.id || '').split(':')[0].split('@')[0]);
                    if (p.jid) adminNums.add((p.jid || '').split(':')[0].split('@')[0]);
                    if (p.lid) adminNums.add((p.lid || '').split(':')[0].split('@')[0]);
                }
            }

            isSenderAdmin = adminSet.has(sender) || adminNums.has(senderNum);
            isBotAdmin = adminNums.has(botNum) || (botLidNum && adminNums.has(botLidNum));
        } catch (metaErr) {
            console.error('⚠️ Group metadata error:', metaErr);
        }
    }

    const hasAnyLink =
        containsLink(body) ||
        /(?:https?:\/\/|www\.|chat\.whatsapp\.com\/|t\.me\/|discord\.gg\/)/i.test(body);

    const isAntiLinkEnabled = Boolean(antiLinkGroups[from]);
    if (isGroup && isAntiLinkEnabled && hasAnyLink && !isSenderAdmin && !isOwner) {
        await sock.sendMessage(from, { delete: m.key }).catch(() => {});
        if (isBotAdmin && m.key?.participant) {
            await sock.groupParticipantsUpdate(from, [m.key.participant], 'remove').catch(() => {});
        }
        return;
    }

    const activePrefix = config.PREFIX || '.';
    const isCommand = body.startsWith(activePrefix) || body.startsWith('.');

    if (!isCommand) {
        if (settings.autoTranslate && body && !isOwner) {
            let tr = '';
            try {
                tr = await extras.translateText(body, settings.lang);
            } catch (_) {}
            if (!tr || tr.toLowerCase() === body.toLowerCase()) {
                try {
                    tr = await fetchGoogleTranslate(body, settings.lang);
                } catch (_) {}
            }
            if (tr && tr.toLowerCase() !== body.toLowerCase()) {
                await sock.sendMessage(from, { text: `🌐 *Auto (${settings.lang}):* ${tr}` }, { quoted: m });
            }
        }
        return;
    }

    const usedPrefix = body.startsWith(activePrefix) ? activePrefix : '.';
    const args = body.slice(usedPrefix.length).trim().split(/\s+/);
    const command = (args.shift() || '').toLowerCase();
    const fullArgs = args.join(' ');
    const p = usedPrefix;
    const ctx = getQuotedContext(m);
    const quotedId = ctx?.stanzaId || '';

    try {
        await reactMsg(sock, m, '🤖');
        await sock.readMessages([m.key]).catch(() => {});
        await sock.sendPresenceUpdate('composing', from).catch(() => {});

        switch (command) {
            case 'ping':
            case 'speed': {
                const latency = Date.now() - startTime;
                await sock.sendMessage(from, { text: `🏓 *Pong!* ${latency} ms\n${settings.uiFooter} ✨` }, { quoted: m });
                break;
            }

            case 'menu':
            case 'help': {
                const s = extras.getSettings();
                const uptimeSec = Math.floor(process.uptime());
                const mins = Math.floor(uptimeSec / 60);
                const secs = uptimeSec % 60;
                const title = s.uiTitle || 'ELEROTZ MEGA BOT';
                const footer = s.uiFooter || config.BRAND_FOOTER || 'ELEROTZ';

                const menuText = `╭━━━〔 *✨ ${title} ✨* 〕━━━╮
┃
┃ 👋 *ආයුබෝවන්!* 🎉
┃ 🔹 *Prefix:* ${p}
┃ 🔹 *Uptime:* ${mins}m ${secs}s ⏳
┃ 🔹 *Lang:* ${s.lang} | *AutoTR:* ${s.autoTranslate ? 'ON' : 'OFF'}
┃ 🔹 *Anti-Delete:* ${s.antiDelete ? 'Active 🕵️‍♂️' : 'OFF'}
┃ 🔹 *OneView G/P:* ${s.oneViewGroup ? 'ON' : 'OFF'}/${s.oneViewPrivate ? 'ON' : 'OFF'}
┃
┃ 📌 *GENERAL & SEARCH:*
┃  ➤ *${p}menu* - මෙනුව බලන්න 📋
┃  ➤ *${p}ping* - Speed check ⚡
┃  ➤ *${p}search <text>* - Search කරන්න 🔍
┃  ➤ *${p}vsearch <text>* - Video search 🎬
┃  ➤ *${p}asearch <text>* - Audio search 🎵
┃  ➤ *${p}psearch <text>* - Photo search 📸
┃  ➤ *${p}owner* - අයිතිකරුගේ විස්තර 👑
┃  ➤ *${p}info* - User & Chat info 🪪
┃  ➤ *${p}say <text>* - Message යවන්න 🗣️
┃
┃ 🎨 *MEDIA & STICKER:*
┃  ➤ *${p}dl <url/reply>* - Media download 📥
┃  ➤ *${p}sticker* - Sticker හදන්න 🎨
┃  ➤ *${p}mysticker* - Saved sticker යවන්න 🎨
┃  ➤ *${p}dp [@user/reply]* - Profile DP 🖼️
┃  ➤ *${p}hq* - High-quality photo 📄
┃  ➤ *${p}tts <text>* - Voice note 🎙️
┃  ➤ *${p}imagine <prompt>* - AI image 🖼️
┃
┃ ⚡ *TOOLS & EXTRAS:*
┃  ➤ *${p}toggle <key> <on|off>* - Features 🎛️
┃  ➤ *${p}lang <code>* - Language 🌐
┃  ➤ *${p}tr <text>* - Translate 🌐
┃  ➤ *${p}history [n]* - Chat history 📚
┃  ➤ *${p}edits* - Edit history ✏️
┃  ➤ *${p}readtime* - Read receipt 🕒
┃  ➤ *${p}mark* / *${p}saved* - Save notes 📌
┃
┃ 🛡️ *ADMIN & GROUP:*
┃  ➤ *${p}kick <@user/reply>* 👢
┃  ➤ *${p}promote <@user/reply>* ⬆️
┃  ➤ *${p}demote <@user/reply>* ⬇️
┃  ➤ *${p}antilink <on/off>* 🚫
┃  ➤ *${p}welcome <on/off>* 👋
┃  ➤ *${p}tagall <msg>* 📢
┃  ➤ *${p}groupinfo* 👥
┃
┃ ${footer} ✨
┃ ${COPYRIGHT_LINE}
╰━━━━━━━━━━━━━━━━━━━━━━━╯`;
                await sock.sendMessage(from, { text: menuText }, { quoted: m });
                break;
            }

            case 'toggle': {
                const keyMap = {
                    oneviewg: 'oneViewGroup',
                    oneviewp: 'oneViewPrivate',
                    antidelete: 'antiDelete',
                    antiedit: 'antiEdit',
                    antispam: 'antiSpam',
                    autotrans: 'autoTranslate',
                    readafter: 'markReadAfterSend'
                };
                const k = keyMap[(args[0] || '').toLowerCase()];
                const v = (args[1] || '').toLowerCase();
                if (!k || !['on', 'off'].includes(v)) {
                    await sock.sendMessage(from, { text: `Use: *${p}toggle <${Object.keys(keyMap).join('|')}> <on|off>*` }, { quoted: m });
                    break;
                }
                const next = extras.updateSettings({ [k]: v === 'on' });
                await sock.sendMessage(from, { text: `✅ *${k}* = *${next[k] ? 'ON' : 'OFF'}*` }, { quoted: m });
                break;
            }

            case 'lang': {
                if (!args[0]) {
                    await sock.sendMessage(from, { text: `🌐 Lang: *${extras.getSettings().lang}*` }, { quoted: m });
                    break;
                }
                const next = extras.updateSettings({ lang: args[0].toLowerCase() });
                await sock.sendMessage(from, { text: `🌐 Lang set to *${next.lang}*` }, { quoted: m });
                break;
            }

            case 'tr': {
                const firstArg = (args[0] || '').toLowerCase();
                const hasLangArg = /^[a-z]{2}(-[a-z]{2})?$/i.test(firstArg) && args.length > 1;
                const targetLang = hasLangArg ? firstArg : extras.getSettings().lang;
                const textToTr = (hasLangArg ? args.slice(1).join(' ') : fullArgs) || getRepliedText(m);
                if (!textToTr) {
                    await sock.sendMessage(from, { text: `Use: *${p}tr [lang] <text>* (ex: *${p}tr en ආයුබෝවන්*)` }, { quoted: m });
                    break;
                }
                let tr = '';
                try {
                    tr = await extras.translateText(textToTr, targetLang);
                } catch (_) {}
                if (!tr || !tr.trim()) {
                    tr = await fetchGoogleTranslate(textToTr, targetLang);
                }
                await sock.sendMessage(from, { text: `🌐 (${targetLang}) ${tr}` }, { quoted: m });
                break;
            }

            case 'history': {
                const limit = Math.min(Math.max(parseInt(args[0] || '10', 10) || 10, 1), 25);
                const list = extras.getChatHistory(from, limit);
                const lines = list.map(x => `• ${x.sender.split('@')[0]}: ${x.text || '[media]'}`).join('\n') || 'Empty';
                await sock.sendMessage(from, { text: `📚 *History (${list.length})*\n${lines}` }, { quoted: m });
                break;
            }

            case 'edits': {
                if (!quotedId) {
                    await sock.sendMessage(from, { text: `Reply to an edited message with *${p}edits*` }, { quoted: m });
                    break;
                }
                const hist = extras.getEditHistory(quotedId);
                const lines = hist.map((h, i) => `${i + 1}. ${h.before} → ${h.after}`).join('\n') || 'No edits saved';
                await sock.sendMessage(from, { text: `✏️ *Edit History*\n${lines}` }, { quoted: m });
                break;
            }

            case 'readtime': {
                if (!quotedId) {
                    await sock.sendMessage(from, { text: `Reply to a message with *${p}readtime*` }, { quoted: m });
                    break;
                }
                const rec = extras.getReadReceipt(quotedId);
                await sock.sendMessage(from, {
                    text: rec
                        ? `🕒 Read by ${rec.readerJid.split('@')[0]} at ${new Date(rec.readAt).toLocaleTimeString('en-LK')}`
                        : '⚠️ No receipt yet'
                }, { quoted: m });
                break;
            }

            case 'mark': {
                const savedText = fullArgs || getRepliedText(m) || body;
                const item = extras.saveMarkedMessage(sender, { chat: from, text: savedText });
                await sock.sendMessage(from, { text: `📌 Saved *${item.id}*` }, { quoted: m });
                break;
            }

            case 'saved': {
                const list = extras.getSavedMessages(sender).slice(0, 10);
                const lines = list.map(x => `• *${x.id}*: ${x.text}`).join('\n') || 'No saved messages';
                await sock.sendMessage(from, { text: `💾 *Saved*\n${lines}` }, { quoted: m });
                break;
            }

            case 'dp': {
                const target = getTargetUser(m, args) || ctx?.participant || from;
                const url = await sock.profilePictureUrl(target, 'image').catch(() => null);
                if (!url) {
                    await sock.sendMessage(from, { text: '❌ No DP found' }, { quoted: m });
                    break;
                }
                await sock.sendMessage(from, { image: { url }, caption: `🖼️ DP: @${target.split('@')[0]}`, mentions: [target] }, { quoted: m });
                break;
            }

            case 'hq': {
                const media = extractMediaMessage(m);
                if (!media || media.type !== 'image') {
                    await sock.sendMessage(from, { text: `Reply to a photo with *${p}hq*` }, { quoted: m });
                    break;
                }
                const buf = await mediaToBuffer(media.media, 'image');
                await sock.sendMessage(from, { document: buf, mimetype: 'image/jpeg', fileName: `hq_${Date.now()}.jpg` }, { quoted: m });
                break;
            }

            case 'tts': {
                const firstArg = (args[0] || '').toLowerCase();
                const hasLangArg = /^[a-z]{2}(-[a-z]{2})?$/i.test(firstArg) && args.length > 1;
                const ttsLang = hasLangArg ? firstArg : extras.getSettings().lang;
                const txt = (hasLangArg ? args.slice(1).join(' ') : fullArgs) || getRepliedText(m);
                if (!txt) {
                    await sock.sendMessage(from, { text: `Use: *${p}tts [lang] <text>*` }, { quoted: m });
                    break;
                }
                let audioBuf = null;
                try {
                    const candidate = await extras.textToVoiceBuffer(txt, ttsLang);
                    if (Buffer.isBuffer(candidate) && candidate.length > 1500) {
                        audioBuf = candidate;
                    }
                } catch (_) {}
                if (!Buffer.isBuffer(audioBuf) || !audioBuf.length) {
                    audioBuf = await fetchGoogleTtsBuffer(txt, ttsLang);
                }
                try {
                    await sock.sendMessage(from, { audio: audioBuf, mimetype: 'audio/mpeg', ptt: true }, { quoted: m });
                } catch (_) {
                    await sock.sendMessage(from, { audio: audioBuf, mimetype: 'audio/mpeg', ptt: false }, { quoted: m });
                }
                break;
            }

            case 'imagine': {
                if (!fullArgs) break;
                const cfBuf = await generateCloudflareImage(fullArgs).catch(() => null);
                const imgBuf = cfBuf || await extras.generateImageBuffer(fullArgs, 'perchance');
                await sock.sendMessage(from, { image: imgBuf, caption: `🎨 ${fullArgs}\n${COPYRIGHT_LINE}` }, { quoted: m });
                break;
            }

            case 'vsearch':
            case 'asearch':
            case 'psearch': {
                const mediaType = command === 'asearch' ? 'audio' : command === 'psearch' ? 'photo' : 'video';
                if (!fullArgs) break;
                const found = await searchMediaItems(mediaType, fullArgs);
                const listText = found.map((item, i) => `*${i + 1}. ${item.title}*\n🔗 ${item.url}`).join('\n\n') || 'No results';
                await sock.sendMessage(from, { text: `🎬 *${mediaType.toUpperCase()}*\n\n${listText}` }, { quoted: m });
                break;
            }

            case 'search':
            case 'find': {
                if (!fullArgs) break;
                const data = await searchWeb(fullArgs);
                const social = data.socialLinks.map(s => `${s.emoji} *${s.title}:* ${s.url}`).join('\n');
                await sock.sendMessage(from, { text: `🔍 *${data.query}*\n\n${social}` }, { quoted: m });
                break;
            }

            case 'welcome': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ Group එකක විතරයි welcome දාන්න පුළුවන්! 👋` }, { quoted: m });
                    break;
                }
                if (!isSenderAdmin && !isOwner) {
                    await sock.sendMessage(from, { text: `🚫 Admin කෙනෙක්ට විතරයි welcome change කරන්න පුළුවන්!` }, { quoted: m });
                    break;
                }
                const mode = (args[0] || '').toLowerCase();
                if (mode === 'on' || mode === 'off') {
                    welcomeGroups[from] = mode === 'on';
                    saveWelcomeGroups(welcomeGroups);
                    await sock.sendMessage(from, { text: `👋 Welcome: *${mode.toUpperCase()}*` }, { quoted: m });
                } else {
                    await sock.sendMessage(from, { text: `👋 Status: *${welcomeGroups[from] ? 'ON' : 'OFF'}* — Use *${p}welcome on|off*` }, { quoted: m });
                }
                break;
            }

            case 'kick':
            case 'promote':
            case 'demote': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ Group commands විතරයි! 👥` }, { quoted: m });
                    break;
                }
                if (!isSenderAdmin && !isOwner) {
                    await sock.sendMessage(from, { text: `🚫 Admin කෙනෙක්ට විතරයි පුළුවන්!` }, { quoted: m });
                    break;
                }
                if (!isBotAdmin) {
                    await sock.sendMessage(from, { text: `⚠️ Bot ට Group Admin දීලා නෑ! Admin දීලා try කරන්න.` }, { quoted: m });
                    break;
                }
                const target = getTargetUser(m, args);
                if (!target) {
                    await sock.sendMessage(from, { text: `⚠️ User කෙනෙක්ව tag කරන්න හෝ reply කරන්න! *${p}${command} @user*` }, { quoted: m });
                    break;
                }
                if (command === 'kick' && adminSet.has(target) && !isOwner) {
                    await sock.sendMessage(from, { text: `🛡️ Group Admin කෙනෙක්ව kick කරන්න බෑ!` }, { quoted: m });
                    break;
                }
                const actionMap = {
                    kick: { action: 'remove', msg: `👢 @${target.split('@')[0]} removed!` },
                    promote: { action: 'promote', msg: `👑 @${target.split('@')[0]} promoted to Admin!` },
                    demote: { action: 'demote', msg: `⬇️ @${target.split('@')[0]} demoted!` }
                };
                await sock.groupParticipantsUpdate(from, [target], actionMap[command].action);
                await sock.sendMessage(from, { text: actionMap[command].msg, mentions: [target] }, { quoted: m });
                break;
            }

            case 'antilink': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ Group එකක විතරයි antilink දාන්න පුළුවන්! 🛡️` }, { quoted: m });
                    break;
                }
                if (!isSenderAdmin && !isOwner) {
                    await sock.sendMessage(from, { text: `🚫 Admin කෙනෙක්ට විතරයි antilink change කරන්න පුළුවන්!` }, { quoted: m });
                    break;
                }
                const mode = (args[0] || '').toLowerCase();
                if (mode === 'on' || mode === 'off') {
                    antiLinkGroups[from] = mode === 'on';
                    try {
                        saveAntiLinkGroups(antiLinkGroups);
                    } catch (saveErr) {
                        const fallbackFile = path.join(os.tmpdir(), 'elerotz-antilink.json');
                        fs.writeFileSync(fallbackFile, JSON.stringify(antiLinkGroups, null, 2));
                    }
                    await sock.sendMessage(from, { text: `🛡️ Anti-Link: *${mode.toUpperCase()}*` }, { quoted: m });
                } else {
                    await sock.sendMessage(from, { text: `🛡️ Status: *${antiLinkGroups[from] ? 'ON' : 'OFF'}* — Use *${p}antilink on|off*` }, { quoted: m });
                }
                break;
            }

            case 'sticker':
            case 's': {
                const target = extractMediaMessage(m);
                if (!target || (target.type !== 'image' && target.type !== 'video')) break;
                const rawBuffer = await mediaToBuffer(target.media, target.type);
                const webpSticker = await buildWebpSticker(rawBuffer, target.type === 'video');
                await sock.sendMessage(from, { sticker: webpSticker }, { quoted: m });
                break;
            }

            case 'mysticker': {
                const stickerDir = config.STICKERS_DIR;
                if (!fs.existsSync(stickerDir)) break;
                const files = fs.readdirSync(stickerDir).filter(f => f.toLowerCase().endsWith('.webp')).sort();
                if (!files.length) break;
                const chosen = files[Math.floor(Math.random() * files.length)];
                await sock.sendMessage(from, { sticker: fs.readFileSync(path.join(stickerDir, chosen)) }, { quoted: m });
                break;
            }

            case 'dl':
            case 'download': {
                const rawTokens = fullArgs.trim().split(/\s+/).filter(Boolean);
                const lastToken = (rawTokens[rawTokens.length - 1] || '').toLowerCase();
                let dlMode = 'video';
                if (['audio', 'mp3', 'song', 'music'].includes(lastToken)) { dlMode = 'audio'; rawTokens.pop(); }
                else if (['photo', 'pic', 'image', 'img', 'wallpaper'].includes(lastToken)) { dlMode = 'photo'; rawTokens.pop(); }
                else if (['video', 'vid', 'vedio', 'mp4'].includes(lastToken)) { dlMode = 'video'; rawTokens.pop(); }

                const targetUrl = extractFirstUrl(rawTokens.join(' ')) || extractFirstUrl(getRepliedText(m));
                if (!targetUrl || !isHttpUrl(targetUrl)) break;

                if (dlMode === 'video' && /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(targetUrl)) dlMode = 'photo';
                await sock.sendMessage(from, { text: `⏳ Downloading (${dlMode})...` }, { quoted: m });
                const downloaded = await downloadFromUrl(targetUrl, dlMode);

                if (downloaded.type === 'audio') {
                    await sock.sendMessage(from, { audio: downloaded.buffer, mimetype: 'audio/mpeg', ptt: false }, { quoted: m });
                } else if (downloaded.type === 'image') {
                    await sock.sendMessage(from, { image: downloaded.buffer, caption: '📥 Photo ✅' }, { quoted: m });
                } else {
                    await sock.sendMessage(from, { video: downloaded.buffer, mimetype: 'video/mp4', caption: '📥 Video ✅' }, { quoted: m });
                }
                break;
            }

            case 'owner': {
                await sock.sendMessage(from, { text: `👑 *Owner:* ${config.OWNER_NUMBER.replace('@s.whatsapp.net', '')}` }, { quoted: m });
                break;
            }

            case 'info': {
                await sock.sendMessage(from, { text: `🪪 *Sender:* @${sender.split('@')[0]}\n💬 *Chat:* ${from}`, mentions: [sender] }, { quoted: m });
                break;
            }

            case 'say': {
                if (!fullArgs) break;
                await sock.sendMessage(from, { text: `${fullArgs}\n\n${settings.uiFooter} ✨\n${COPYRIGHT_LINE}` });
                break;
            }

            case 'groupinfo': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ Group වලට විතරයි! 👥` }, { quoted: m });
                    break;
                }
                await sock.sendMessage(from, { text: `🛡️ *${groupMetadata.subject}* (${groupMetadata.participants.length} members)` }, { quoted: m });
                break;
            }

            case 'tagall': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ Group වලට විතරයි! 📢` }, { quoted: m });
                    break;
                }
                const ids = groupMetadata.participants.map(p => p.id);
                await sock.sendMessage(from, {
                    text: `${fullArgs || '📢'}\n${ids.map(id => `@${id.split('@')[0]}`).join(' ')}`,
                    mentions: ids
                }, { quoted: m });
                break;
            }

            default: {
                await sock.sendMessage(from, { text: `❓ Unknown command *${p}${command}*` }, { quoted: m });
                break;
            }
        }

        if (extras.getSettings().markReadAfterSend) {
            await sock.readMessages([m.key]).catch(() => {});
        }
        await sock.sendPresenceUpdate('paused', from).catch(() => {});
    } catch (err) {
        console.error('🔥 Command Error:', err);
        await sock.sendMessage(from, { text: `😵‍💫 Error: ${err?.message || err}` }, { quoted: m });
    }
}

module.exports = {
    handleIncomingMessage,
    handleGroupParticipantsUpdate,
    handleReceiptUpdate
};
