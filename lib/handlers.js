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
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');

const execFileAsync = promisify(execFile);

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

function getRepliedText(m) {
    const unwrapped = unwrapMessage(m);
    const ctx =
        unwrapped?.extendedTextMessage?.contextInfo ||
        unwrapped?.imageMessage?.contextInfo ||
        unwrapped?.videoMessage?.contextInfo ||
        unwrapped?.documentMessage?.contextInfo ||
        unwrapped?.audioMessage?.contextInfo;

    const qMsg = ctx?.quotedMessage;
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
        const res = await fetch(wikiUrl, {
            headers: { 'User-Agent': 'ELEROTZ-WA-Bot/1.0' }
        });
        if (res.ok) {
            const data = await res.json();
            const results = data?.query?.search || [];
            for (const r of results) {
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
        const res = await fetch(ddgUrl, {
            headers: { 'User-Agent': 'ELEROTZ-WA-Bot/1.0' }
        });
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
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
                }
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

                    if (title) {
                        webItems.push({ title, snippet, url: cleanUrl });
                    }
                }
            }
        } catch (_) {}
    }

    const filteredSocial = targetPlatform
        ? socialLinks.filter(s => s.title === targetPlatform)
        : socialLinks;

    return {
        query,
        targetPlatform,
        socialLinks: filteredSocial,
        webItems: webItems.slice(0, 3)
    };
}

async function searchMediaItems(type, query) {
    const cleanQ = (query || '').trim();
    if (!cleanQ) return [];

    if (type === 'photo') {
        const items = [];

        try {
            const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(cleanQ)}&gsrlimit=4&prop=imageinfo&iiprop=url&format=json`;
            const res = await fetch(commonsUrl, {
                headers: { 'User-Agent': 'ELEROTZ-WA-Bot/1.0' }
            });
            if (res.ok) {
                const data = await res.json();
                const pages = Object.values(data?.query?.pages || {});
                for (const p of pages) {
                    const imgUrl = p?.imageinfo?.[0]?.url || '';
                    const cleanTitle = (p?.title || '').replace(/^File:/i, '').trim();
                    if (cleanTitle && isHttpUrl(imgUrl) && /\.(jpg|jpeg|png|webp)$/i.test(imgUrl)) {
                        items.push({ title: cleanTitle, url: imgUrl });
                    }
                }
            }
        } catch (_) {}

        if (items.length) return items.slice(0, 4);

        try {
            const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`${cleanQ} wallpaper OR photo OR image`)}`;
            const res = await fetch(ddgUrl, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
            });
            if (res.ok) {
                const html = await res.text();
                const linkMatches = [...html.matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
                for (const m of linkMatches.slice(0, 4)) {
                    let url = m[1];
                    try {
                        const parsed = new URL(url.startsWith('//') ? `https:${url}` : url);
                        const uddg = parsed.searchParams.get('uddg');
                        if (uddg) url = decodeURIComponent(uddg);
                    } catch (_) {}
                    const title = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, '').trim());
                    if (title && isHttpUrl(url)) {
                        items.push({ title, url });
                    }
                }
            }
        } catch (_) {}

        return items;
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
                await execFileAsync(
                    'yt-dlp',
                    ['-x', '--audio-format', 'mp3', ...commonArgs, url],
                    { maxBuffer: 20 * 1024 * 1024, timeout: 180000 }
                );
            } catch (_) {
                await execFileAsync(
                    'yt-dlp',
                    ['-f', 'bestaudio[ext=m4a]/bestaudio/best', ...commonArgs, url],
                    { maxBuffer: 20 * 1024 * 1024, timeout: 180000 }
                );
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
                await execFileAsync(
                    'yt-dlp',
                    ['-f', 'best', ...commonArgs, url],
                    { maxBuffer: 20 * 1024 * 1024, timeout: 180000 }
                );
            }
        }

        const files = fs.readdirSync(tmpDir);
        if (!files.length) throw new Error('No output file generated');

        const filePath = path.join(tmpDir, files[0]);
        const buffer = fs.readFileSync(filePath);
        return {
            type: mode === 'audio' ? 'audio' : 'video',
            buffer,
            fileName: files[0]
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

async function handleDeleteReport(sock, m) {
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
    const reportTarget = isGroup ? chatJid : config.OWNER_NUMBER;

    const deletedText = cached ? getMessageText(cached) : '';
    const deletedMedia = cached ? extractMediaMessage(cached) : null;

    let bodyPart = '';
    if (deletedText) {
        bodyPart = `📝 *Deleted Message:*\n${deletedText}`;
    } else if (deletedMedia) {
        bodyPart = `📎 *Deleted Media:* ${deletedMedia.type.toUpperCase()}`;
    } else {
        bodyPart = '⚠️ *Message content store එකේ තිබුණේ නෑ (Bot connect වෙන්න කලින් එවපු එකක් වෙන්න ඇති).*';
    }

    const reportText = `╭━━━〔 *🕵️‍♂️ ANTI-DELETE REPORT* 〕━━━╮
┃
┃ 👤 *Name:* ${deleterName}
┃ 📱 *Number:* @${deleterNum}
┃ 📍 *Chat:* ${isGroup ? 'Group 👥' : 'Private 💬'}
┃ 🕒 *Time:* ${new Date().toLocaleTimeString('en-LK')}
┃
┃ ${bodyPart}
┃
┃ ${config.BRAND_FOOTER} ✨
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯`;

    try {
        if (deletedMedia) {
            const buf = await mediaToBuffer(deletedMedia.media, deletedMedia.type);
            if (deletedMedia.type === 'image') {
                await sock.sendMessage(reportTarget, {
                    image: buf,
                    caption: reportText,
                    mentions: [deleterJid]
                });
                return;
            }
            if (deletedMedia.type === 'video') {
                await sock.sendMessage(reportTarget, {
                    video: buf,
                    caption: reportText,
                    mentions: [deleterJid]
                });
                return;
            }
            if (deletedMedia.type === 'audio') {
                await sock.sendMessage(reportTarget, { text: reportText, mentions: [deleterJid] });
                await sock.sendMessage(reportTarget, {
                    audio: buf,
                    mimetype: deletedMedia.media.mimetype || 'audio/mp4',
                    ptt: false
                });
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

        await sock.sendMessage(reportTarget, {
            text: reportText,
            mentions: [deleterJid]
        });
    } catch (err) {
        console.error('🕵️‍♂️ Delete Report Error:', err);
    }
}

async function handleGroupParticipantsUpdate(sock, event) {
    const { id, participants, action } = event;
    if (!id || !participants?.length || !welcomeGroups[id]) return;

    if (action !== 'add' && action !== 'remove') return;

    try {
        const metadata = await sock.groupMetadata(id);
        const groupName = metadata.subject || 'Group';
        const memberCount = metadata.participants.length;

        let groupPpUrl = null;
        try {
            groupPpUrl = await sock.profilePictureUrl(id, 'image');
        } catch (_) {
            groupPpUrl = null;
        }

        for (const userJid of participants) {
            const num = userJid.split('@')[0];

            if (action === 'add') {
                const welcomeText = `╭━━━〔 *🎉 WELCOME මචං!* 〕━━━╮
┃
┃ 👋 ආයුබෝවන් *@${num}*! ✨
┃ 📌 *Group:* ${groupName}
┃ 👥 *Members:* ${memberCount}
┃
┃ 😎 Rules පිළිපැදලා vibe එකේ ඉමු! 🔥
┃ ${config.BRAND_FOOTER} ✨
╰━━━━━━━━━━━━━━━━━━━━━━╯`;

                if (groupPpUrl) {
                    await sock.sendMessage(id, {
                        image: { url: groupPpUrl },
                        caption: welcomeText,
                        mentions: [userJid]
                    });
                } else {
                    await sock.sendMessage(id, {
                        text: welcomeText,
                        mentions: [userJid]
                    });
                }
            } else if (action === 'remove') {
                const goodbyeText = `╭━━━〔 *👋 GOODBYE මචං!* 〕━━━╮
┃
┃ 😔 *@${num}* group එකෙන් ගියා! 💨
┃ 📌 *Group:* ${groupName}
┃ 👥 *Remaining Members:* ${memberCount}
┃
┃ 🙌 ආයෙත් set වෙමු! Take care! ✨
┃ ${config.BRAND_FOOTER} ✨
╰━━━━━━━━━━━━━━━━━━━━━━╯`;

                if (groupPpUrl) {
                    await sock.sendMessage(id, {
                        image: { url: groupPpUrl },
                        caption: goodbyeText,
                        mentions: [userJid]
                    });
                } else {
                    await sock.sendMessage(id, {
                        text: goodbyeText,
                        mentions: [userJid]
                    });
                }
            }
        }
    } catch (err) {
        console.error('👋 Welcome/Goodbye Error:', err);
    }
}

async function handleIncomingMessage(sock, m) {
    const unwrapped = unwrapMessage(m);
    if (!unwrapped || m?.key?.fromMe) return;

    if (unwrapped.protocolMessage) {
        await handleDeleteReport(sock, m);
        return;
    }

    storeMessage(m);

    const startTime = Date.now();
    const from = m.key.remoteJid;
    const isGroup = from.endsWith('@g.us');
    const sender = isGroup ? m.key.participant : from;
    const isOwner = sender === config.OWNER_NUMBER;
    const body = (getMessageText(m) || '').trim();
    console.log('📩 [MSG]', { from, sender, body, prefix: config.PREFIX, isGroup });

    let groupMetadata = null;
    let isSenderAdmin = false;
    let isBotAdmin = false;
    let adminSet = new Set();

    if (isGroup) {
        try {
            groupMetadata = await sock.groupMetadata(from);
            const botJid = sock.user?.id?.split(':')[0] + '@s.whatsapp.net';
            const admins = groupMetadata.participants
                .filter(p => p.admin === 'admin' || p.admin === 'superadmin')
                .map(p => p.id);
            adminSet = new Set(admins);
            isSenderAdmin = adminSet.has(sender);
            isBotAdmin = adminSet.has(botJid);
        } catch (metaErr) {
            console.error('⚠️ Group metadata error:', metaErr);
        }
    }

    if (isGroup && antiLinkGroups[from] && containsLink(body) && !isSenderAdmin && !isOwner) {
        await sock.sendMessage(from, { delete: m.key });
        await sock.sendMessage(
            from,
            {
                text: `🚫 *ANTI-LINK ALERT!* @${sender.split('@')[0]} මචං group එකේ links දාන්න තහනම්! ⚠️\n${config.BRAND_FOOTER} ✨`,
                mentions: [sender]
            }
        );
        if (isBotAdmin) {
            await sock.groupParticipantsUpdate(from, [sender], 'remove');
        }
        return;
    }

    const lowerBody = body.toLowerCase();
    const activePrefix = config.PREFIX || '.';
    const isCommand = body.startsWith(activePrefix) || body.startsWith('.');

    if (!isCommand) {
        if (/^(hi|hello|hey|hii|ayubowan|ආයුබෝවන්|machan|mchn|bro|sis)\b/i.test(lowerBody)) {
            await reactMsg(sock, m, '👋');
        } else if (/(price|rate|buy|order|service|help|support|මිල|ගාණ)/i.test(lowerBody)) {
            await reactMsg(sock, m, '✨');
        } else if (/(thanks|thank you|thx|ela|patta|supiri|sira|එළ|පට්ට)/i.test(lowerBody)) {
            await reactMsg(sock, m, '🔥');
        }
        return;
    }

    const usedPrefix = body.startsWith(activePrefix) ? activePrefix : '.';
    const args = body.slice(usedPrefix.length).trim().split(/\s+/);
    const command = (args.shift() || '').toLowerCase();
    const fullArgs = args.join(' ');
    const p = activePrefix;

    const emojiMap = {
        menu: '📋',
        help: '📋',
        ping: '⚡',
        speed: '⚡',
        search: '🔍',
        find: '🔍',
        vsearch: '🎬',
        asearch: '🎵',
        psearch: '📸',
        dl: '📥',
        download: '📥',
        sticker: '🎨',
        mysticker: '🎨',
        s: '🎨',
        owner: '👑',
        info: '🪪',
        say: '🗣️',
        kick: '👢',
        promote: '⬆️',
        demote: '⬇️',
        antilink: '🛡️',
        welcome: '👋',
        tagall: '📢',
        groupinfo: '👥'
    };

    try {
        const cmdEmoji = emojiMap[command] || '🤖';
        await reactMsg(sock, m, cmdEmoji);
        await sock.readMessages([m.key]).catch(() => {});
        await sock.sendPresenceUpdate('composing', from).catch(() => {});

        switch (command) {
            case 'ping':
            case 'speed': {
                const latency = Date.now() - startTime;
                await reactMsg(sock, m, '⚡');
                await sock.sendMessage(
                    from,
                    {
                        text: `🏓 *Pong!* ⚡\n⏱️ *Speed:* ${latency} ms\n🟢 *Status:* Active 24/7\n${config.BRAND_FOOTER} ✨`
                    },
                    { quoted: m }
                );
                break;
            }

            case 'menu':
            case 'help': {
                const uptimeSec = Math.floor(process.uptime());
                const mins = Math.floor(uptimeSec / 60);
                const secs = uptimeSec % 60;

                await reactMsg(sock, m, '📋');

                const menuText = `╭━━━〔 *✨ ELEROTZ MEGA BOT ✨* 〕━━━╮
┃
┃ 👋 *ආයුබෝවන්!* 🎉
┃ 🔹 *Prefix:* ${p}
┃ 🔹 *Uptime:* ${mins}m ${secs}s ⏳
┃ 🔹 *Anti-Delete:* Active 🕵️‍♂️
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
┃ ${config.BRAND_FOOTER} ✨
╰━━━━━━━━━━━━━━━━━━━━━━━╯`;
                await sock.sendMessage(from, { text: menuText }, { quoted: m });
                break;
            }

            case 'vsearch':
            case 'asearch':
            case 'psearch': {
                const mediaType = command === 'asearch' ? 'audio' : command === 'psearch' ? 'photo' : 'video';
                if (!fullArgs) {
                    await sock.sendMessage(
                        from,
                        { text: `⚠️ Search කරන්න ඕන නම ගහන්න! Example: *${p}${command} phonk* 🔍\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );
                    break;
                }
                const found = await searchMediaItems(mediaType, fullArgs);
                if (!found.length) {
                    await sock.sendMessage(
                        from,
                        { text: `❌ *${fullArgs}* සඳහා ${mediaType} results හමුවුණේ නෑ!\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );
                    break;
                }
                const listText = found
                    .map((item, idx) => `*${idx + 1}. ${item.title}*${item.duration ? ` (${item.duration})` : ''}\n🔗 ${item.url}\n⬇️ Download: *${p}dl ${item.url}*`)
                    .join('\n\n');
                await sock.sendMessage(
                    from,
                    { text: `🎬 *${mediaType.toUpperCase()} SEARCH:* _${fullArgs}_\n\n${listText}\n\n${config.BRAND_FOOTER} ✨` },
                    { quoted: m }
                );
                break;
            }

            case 'search':
            case 'find': {
                if (!fullArgs) {
                    await sock.sendMessage(
                        from,
                        {
                            text: `⚠️ Search කරන්න ඕන දේ ගහන්න! 🔍\n• *${p}search <query>* (All Social & Web)\n• *${p}search yt <query>* (YouTube)\n• *${p}search tiktok <query>* (TikTok)\n• *${p}search ig <query>* (Instagram)\n${config.BRAND_FOOTER} ✨`
                        },
                        { quoted: m }
                    );
                    break;
                }

                const data = await searchWeb(fullArgs);
                const socialSection = data.socialLinks
                    .map(s => `${s.emoji} *${s.title}:* ${s.url}`)
                    .join('\n');

                const webSection = data.webItems.length
                    ? '\n\n📚 *INFO / WEB RESULTS:*\n' +
                      data.webItems
                          .map((r, i) => `*${i + 1}. ${r.title}*\n${r.snippet ? `${r.snippet}\n` : ''}${r.url ? `🔗 ${r.url}` : ''}`.trim())
                          .join('\n\n')
                    : '';

                const headerTag = data.targetPlatform ? `${data.targetPlatform} Search` : 'All Social & Web';

                await sock.sendMessage(
                    from,
                    {
                        text: `🔍 *${headerTag}:* _${data.query}_\n\n📱 *SOCIAL MEDIA LINKS:*\n${socialSection}${webSection}\n\n${config.BRAND_FOOTER} ✨`
                    },
                    { quoted: m }
                );
                break;
            }

            case 'welcome': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ Group එකක විතරයි welcome දාන්න පුළුවන්! 👋\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }
                if (!isSenderAdmin && !isOwner) {
                    await sock.sendMessage(from, { text: `🚫 Admin කෙනෙක්ට විතරයි welcome change කරන්න පුළුවන්! 😅\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }

                const mode = (args[0] || '').toLowerCase();
                if (mode === 'on') {
                    welcomeGroups[from] = true;
                    saveWelcomeGroups(welcomeGroups);
                    await sock.sendMessage(from, { text: `👋✅ *Welcome & Goodbye ON කළා!* 🎉✨\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                } else if (mode === 'off') {
                    welcomeGroups[from] = false;
                    saveWelcomeGroups(welcomeGroups);
                    await sock.sendMessage(from, { text: `🔇❌ *Welcome & Goodbye OFF කළා!* 😅\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                } else {
                    const status = welcomeGroups[from] ? 'ON 🟢' : 'OFF 🔴';
                    await sock.sendMessage(from, { text: `👋 *Welcome Status:* ${status}\nUse: *${p}welcome on* / *${p}welcome off* ⚙️\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                }
                break;
            }

            case 'kick':
            case 'promote':
            case 'demote': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ මේක Group commands විතරයි! 👥\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }
                if (!isSenderAdmin && !isOwner) {
                    await sock.sendMessage(from, { text: `🚫 Admin කෙනෙක්ට විතරයි පුළුවන්! 😅\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }
                if (!isBotAdmin) {
                    await sock.sendMessage(from, { text: `⚠️ Bot ට Group Admin දීලා නෑ! Admin දීලා try කරන්න. 🤖🛡️\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }

                const target = getTargetUser(m, args);
                if (!target) {
                    await sock.sendMessage(from, { text: `⚠️ User කෙනෙක්ව tag කරන්න හෝ message එකකට reply කරන්න! *${p}${command} @user* 🎯\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }

                if (command === 'kick' && adminSet.has(target) && !isOwner) {
                    await sock.sendMessage(
                        from,
                        { text: `🛡️😅 Group Admin කෙනෙක්ව kick කරන්න බෑ! Owner ට විතරයි පුළුවන්.\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );
                    break;
                }

                const actionMap = {
                    kick: { action: 'remove', msg: `👢 @${target.split('@')[0]} group එකෙන් remove කළා! 👋` },
                    promote: { action: 'promote', msg: `👑 @${target.split('@')[0]} ට Admin දුන්නා! 🎉⬆️` },
                    demote: { action: 'demote', msg: `⬇️ @${target.split('@')[0]} ගේ Admin අයින් කළා! 😅` }
                };

                try {
                    await sock.groupParticipantsUpdate(from, [target], actionMap[command].action);
                    console.log(`🛡️ [${command.toUpperCase()}] by ${sender.split('@')[0]} -> ${target.split('@')[0]} in ${from}`);
                    await sock.sendMessage(
                        from,
                        { text: `${actionMap[command].msg}\n${config.BRAND_FOOTER} ✨`, mentions: [target] },
                        { quoted: m }
                    );
                } catch (adminErr) {
                    console.error(`⚠️ [${command.toUpperCase()} FAILED] -> ${target}:`, adminErr);
                    await sock.sendMessage(
                        from,
                        { text: `⚠️ *${p}${command}* කරන්න බැරි වුණා! Target user group එකේ ඉන්නවද හෝ Admin/Owner restrictions තියෙනවද බලන්න 🛠️\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );
                }
                break;
            }

            case 'antilink': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ Group එකක විතරයි antilink දාන්න පුළුවන්! 🛡️\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }
                if (!isSenderAdmin && !isOwner) {
                    await sock.sendMessage(from, { text: `🚫 Admin කෙනෙක්ට විතරයි antilink change කරන්න පුළුවන්! 😅\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }

                const mode = (args[0] || '').toLowerCase();
                if (mode === 'on') {
                    antiLinkGroups[from] = true;
                    saveAntiLinkGroups(antiLinkGroups);
                    await sock.sendMessage(from, { text: `🛡️✅ *Anti-Link ON කළා!* Links දාන අය delete & kick වෙනවා! 🚫🔥\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                } else if (mode === 'off') {
                    antiLinkGroups[from] = false;
                    saveAntiLinkGroups(antiLinkGroups);
                    await sock.sendMessage(from, { text: `🔓❌ *Anti-Link OFF කළා!* Links දාන්න පුළුවන් දැන්. 😅\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                } else {
                    const status = antiLinkGroups[from] ? 'ON 🟢' : 'OFF 🔴';
                    await sock.sendMessage(from, { text: `🛡️ *Anti-Link Status:* ${status}\nUse: *${p}antilink on* / *${p}antilink off* ⚙️\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                }
                break;
            }

            case 'sticker':
            case 's': {
                const target = extractMediaMessage(m);
                if (!target || (target.type !== 'image' && target.type !== 'video')) {
                    await sock.sendMessage(
                        from,
                        { text: `⚠️ Image හෝ Video එකකට reply කරලා *${p}sticker* ගහන්න! 🖼️🎬\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );
                    break;
                }

                const rawBuffer = await mediaToBuffer(target.media, target.type);
                const webpSticker = await buildWebpSticker(rawBuffer, target.type === 'video');

                await sock.sendMessage(from, { sticker: webpSticker }, { quoted: m });
                break;
            }

            case 'mysticker': {
                const stickerDir = config.STICKERS_DIR;
                if (!fs.existsSync(stickerDir)) {
                    fs.mkdirSync(stickerDir, { recursive: true });
                }

                const files = fs
                    .readdirSync(stickerDir)
                    .filter(f => f.toLowerCase().endsWith('.webp'))
                    .sort();

                if (!files.length) {
                    await sock.sendMessage(
                        from,
                        { text: `⚠️ *${config.CUST_ID}* stickers folder එකේ *.webp* files නෑ මචං! 🎨\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );
                    break;
                }

                const argText = fullArgs.trim();
                let chosenFile = null;

                if (/^\d+$/.test(argText)) {
                    const idx = parseInt(argText, 10) - 1;
                    chosenFile = files[idx] || null;
                } else if (argText) {
                    const q = argText.toLowerCase();
                    chosenFile = files.find(f => f.toLowerCase().includes(q)) || null;
                } else {
                    chosenFile = files[Math.floor(Math.random() * files.length)];
                }

                if (!chosenFile) {
                    const list = files.map((f, i) => `${i + 1}. ${f}`).join('\n');
                    await sock.sendMessage(
                        from,
                        { text: `❌ Sticker එක හමුවුණේ නෑ!\n\n*Available Stickers:*\n${list}\n\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );
                    break;
                }

                const stickerBuffer = fs.readFileSync(path.join(stickerDir, chosenFile));
                await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: m });
                break;
            }

            case 'dl':
            case 'download': {
                const rawTokens = fullArgs.trim().split(/\s+/).filter(Boolean);
                const lastToken = (rawTokens[rawTokens.length - 1] || '').toLowerCase();

                let dlMode = 'video';
                if (['audio', 'mp3', 'song', 'music'].includes(lastToken)) {
                    dlMode = 'audio';
                    rawTokens.pop();
                } else if (['photo', 'pic', 'image', 'img', 'wallpaper'].includes(lastToken)) {
                    dlMode = 'photo';
                    rawTokens.pop();
                } else if (['video', 'vid', 'vedio', 'mp4'].includes(lastToken)) {
                    dlMode = 'video';
                    rawTokens.pop();
                }

                const argText = rawTokens.join(' ');
                const repliedText = getRepliedText(m);
                const targetUrl = extractFirstUrl(argText) || extractFirstUrl(repliedText);

                if (targetUrl && isHttpUrl(targetUrl)) {
                    if (dlMode === 'video' && /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(targetUrl)) {
                        dlMode = 'photo';
                    }

                    console.log(`📥 [DL START] group=${isGroup} chat=${from} mode=${dlMode} url=${targetUrl}`);
                    await sock.sendMessage(
                        from,
                        { text: `⏳ *Downloading (${dlMode})...* මචං poddak inna! 📥\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );

                    try {
                        const downloaded = await downloadFromUrl(targetUrl, dlMode);
                        console.log(`✅ [DL DONE] type=${downloaded.type} bytes=${downloaded.buffer?.length || 0}`);

                        if (downloaded.type === 'audio') {
                            await sock.sendMessage(
                                from,
                                { audio: downloaded.buffer, mimetype: 'audio/mpeg', ptt: false },
                                { quoted: m }
                            );
                        } else if (downloaded.type === 'image') {
                            await sock.sendMessage(
                                from,
                                { image: downloaded.buffer, caption: `📥 *Downloaded Photo* ✅\n${config.BRAND_FOOTER} ✨` },
                                { quoted: m }
                            );
                        } else {
                            await sock.sendMessage(
                                from,
                                { video: downloaded.buffer, mimetype: 'video/mp4', caption: `📥 *Downloaded Video* ✅\n${config.BRAND_FOOTER} ✨` },
                                { quoted: m }
                            );
                        }
                    } catch (dlErr) {
                        console.error('❌ [DL ERROR]:', {
                            isGroup,
                            from,
                            url: targetUrl,
                            code: dlErr?.code,
                            message: dlErr?.message,
                            stderr: dlErr?.stderr
                        });
                        const reason = (dlErr?.message || 'Unknown error').split('\n')[0].slice(0, 120);
                        await sock.sendMessage(
                            from,
                            { text: `❌ Download fail වුණා මචං! (${reason}) 🛠️\n${config.BRAND_FOOTER} ✨` },
                            { quoted: m }
                        );
                    }
                    break;
                }

                const target = extractMediaMessage(m);
                if (!target) {
                    await sock.sendMessage(
                        from,
                        {
                            text: `⚠️ Link එකක් දෙන්න, link තියෙන message එකකට reply කරන්න, හෝ media එකකට reply කරලා *${p}dl* ගහන්න! 📥\nEx: *${p}dl <link> audio* / *photo* / *video*\n${config.BRAND_FOOTER} ✨`
                        },
                        { quoted: m }
                    );
                    break;
                }

                const buffer = await mediaToBuffer(target.media, target.type);

                if (target.type === 'image') {
                    await sock.sendMessage(
                        from,
                        { image: buffer, caption: `📥 *Downloaded Image* ✅\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );
                } else if (target.type === 'video') {
                    await sock.sendMessage(
                        from,
                        { video: buffer, caption: `📥 *Downloaded Video* ✅\n${config.BRAND_FOOTER} ✨` },
                        { quoted: m }
                    );
                } else if (target.type === 'audio') {
                    await sock.sendMessage(
                        from,
                        { audio: buffer, mimetype: target.media.mimetype || 'audio/mp4', ptt: false },
                        { quoted: m }
                    );
                } else if (target.type === 'document') {
                    await sock.sendMessage(
                        from,
                        {
                            document: buffer,
                            mimetype: target.media.mimetype || 'application/octet-stream',
                            fileName: target.media.fileName || 'downloaded_file'
                        },
                        { quoted: m }
                    );
                } else if (target.type === 'sticker') {
                    await sock.sendMessage(
                        from,
                        { sticker: buffer },
                        { quoted: m }
                    );
                }
                break;
            }

            case 'owner': {
                await sock.sendMessage(
                    from,
                    {
                        text: `👑 *Bot Owner:* ${config.BRAND_FOOTER} 😎🔥\n📱 *Contact:* ${config.OWNER_NUMBER.replace('@s.whatsapp.net', '')}\n${config.BRAND_FOOTER} ✨`
                    },
                    { quoted: m }
                );
                break;
            }

            case 'info': {
                await sock.sendMessage(
                    from,
                    {
                        text: `🪪 *USER & CHAT INFO*\n\n👤 *Sender:* @${sender.split('@')[0]}\n💬 *JID:* ${from}\n👥 *Group:* ${isGroup ? 'Yes ✅' : 'No ❌'}\n👑 *Owner:* ${isOwner ? 'Yes 🌟' : 'No 🔹'}\n\n${config.BRAND_FOOTER} ✨`,
                        mentions: [sender]
                    },
                    { quoted: m }
                );
                break;
            }

            case 'say': {
                if (!fullArgs) {
                    await sock.sendMessage(from, { text: `⚠️ Text එකක් දාන්න! *${p}say Hi bro* 💬\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }
                await sock.sendMessage(from, { text: `${fullArgs}\n\n${config.BRAND_FOOTER} ✨` });
                break;
            }

            case 'groupinfo': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ Group වලට විතරයි! 👥\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }
                const admins = groupMetadata.participants.filter(p => p.admin).map(p => p.id);
                await sock.sendMessage(
                    from,
                    {
                        text: `🛡️ *GROUP INFO*\n\n📌 *Name:* ${groupMetadata.subject}\n👥 *Members:* ${groupMetadata.participants.length}\n👑 *Admins:* ${admins.length}\n📝 *Desc:* ${groupMetadata.desc || 'නැත'}\n\n${config.BRAND_FOOTER} ✨`
                    },
                    { quoted: m }
                );
                break;
            }

            case 'tagall': {
                if (!isGroup) {
                    await sock.sendMessage(from, { text: `❌ Group වලට විතරයි! 📢\n${config.BRAND_FOOTER} ✨` }, { quoted: m });
                    break;
                }
                const participants = groupMetadata.participants.map(p => p.id);
                const note = fullArgs || '📢 *Attention Everyone!*';
                const mentionsText = participants.map(id => `➤ @${id.split('@')[0]}`).join('\n');

                await sock.sendMessage(
                    from,
                    { text: `${note}\n\n${mentionsText}\n\n${config.BRAND_FOOTER} ✨`, mentions: participants },
                    { quoted: m }
                );
                break;
            }

            default: {
                await sock.sendMessage(
                    from,
                    { text: `❓ *${p}${command}* කියලා command එකක් නෑ! *${p}menu* බලන්න 📋✨\n${config.BRAND_FOOTER} ✨` },
                    { quoted: m }
                );
                break;
            }
        }

        await sock.sendPresenceUpdate('paused', from).catch(() => {});
    } catch (err) {
        console.error('🔥 Command Error:', err);
        await sock.sendMessage(
            from,
            { text: `😵‍💫 පොඩි error එකක් ආවා! Console එක බලන්න 🛠️\n${config.BRAND_FOOTER} ✨` },
            { quoted: m }
        );
    }
}

module.exports = {
    handleIncomingMessage,
    handleGroupParticipantsUpdate
};
