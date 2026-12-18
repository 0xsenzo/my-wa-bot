const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const fs = require('fs');
const pino = require('pino');
const readline = require('readline');
const config = require('./config');
const { ensureDirs } = require('./lib/helpers');
const {
    handleIncomingMessage,
    handleGroupParticipantsUpdate,
    handleReceiptUpdate
} = require('./lib/handlers');

process.on('uncaughtException', (err) => {
    console.error('⚠️ [UNCAUGHT EXCEPTION]:', err?.message || err);
});

process.on('unhandledRejection', (reason) => {
    console.error('⚠️ [UNHANDLED REJECTION]:', reason?.message || reason);
});

ensureDirs();

function askQuestion(query) {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });
    return new Promise((resolve) =>
        rl.question(query, (ans) => {
            rl.close();
            resolve(ans.trim());
        })
    );
}

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState(config.AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: ['Ubuntu', 'Chrome', '22.04.4'],
        syncFullHistory: false
    });

    let pairingRequested = false;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr && !sock.authState.creds.registered && !pairingRequested) {
            pairingRequested = true;
            try {
                let rawNum = process.env.PAIRING_NUMBER || config.PAIRING_NUMBER;
                if (!rawNum) {
                    if (!process.stdin.isTTY) {
                        console.log('⚠️ Coolify Environment Variables වල PAIRING_NUMBER (උදා: 94716789887) දාලා Redeploy කරන්න!');
                        return;
                    }
                    rawNum = await askQuestion(
                        '📱Enter WhatsApp number  (country code , digits  - Ex:-(+947XXXXXXXX): '
                    );
                }
                const cleanNumber = rawNum.replace(/\D/g, '');
                if (!cleanNumber) {
                    console.log('❌ Phone number එක හරියට දාන්න මචං!');
                    pairingRequested = false;
                    return;
                }

                const code = await sock.requestPairingCode(cleanNumber);
                const formattedCode = code?.match(/.{1,4}/g)?.join('-') || code;
                console.log(`\n🔑 *PAIRING CODE:* ${formattedCode} ✅`);
                console.log('📲 WhatsApp → Settings → Linked Devices → Link a Device → Link with phone number instead ගිහින් code එක ගහන්න!\n');
            } catch (err) {
                console.error('❌ Pairing code ගන්න බැරි වුණා:', err);
                pairingRequested = false;
            }
        }

        if (connection === 'close') {
            pairingRequested = false;
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
            console.log('❌ Connection close වුණා. Status:', statusCode);
            if (shouldReconnect) {
                setTimeout(() => startBot(), 5000);
            } else {
                console.log('🚫 Logged out! auth_info මකලා ආයෙත් pair කරන්න.');
                try {
                    if (config.AUTH_DIR) {
                        fs.rmSync(config.AUTH_DIR, { recursive: true, force: true });
                        console.log('🧹 පරණ auth session folder එක auto-clear කළා:', config.AUTH_DIR);
                    }
                } catch (err) {
                    console.error('❌ auth_info මකන්න බැරි වුණා:', err);
                }
                process.exit(1);
            }
        } else if (connection === 'open') {
            console.log('🎉🔥 Bot සාර්ථකව WhatsApp එකට Connect වුණා! ✅');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        console.log('📥 [UPSERT]', type, messages?.length);
        for (const msg of messages || []) {
            console.log('🔍 [RAW MSG]', JSON.stringify({
                id: msg?.key?.id,
                remoteJid: msg?.key?.remoteJid,
                participant: msg?.key?.participant,
                fromMe: msg?.key?.fromMe,
                hasMsg: Boolean(msg?.message),
                keys: Object.keys(msg?.message || {})
            }));
            if (!msg?.message) continue;
            await handleIncomingMessage(sock, msg);
        }
    });

    sock.ev.on('group-participants.update', async (event) => {
        await handleGroupParticipantsUpdate(sock, event);
    });

    sock.ev.on('message-receipt.update', (updates) => {
        if (typeof handleReceiptUpdate === 'function') {
            handleReceiptUpdate(updates);
        }
    });
}

startBot();
