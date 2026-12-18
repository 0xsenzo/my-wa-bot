const fs = require('fs');
const path = require('path');

const rawId = (process.env.CUST_ID || process.env.INSTANCE_ID || '').trim();
const folderName = path.basename(__dirname);
const custId = rawId || (/^cust_\d+$/.test(folderName) ? folderName : 'default');

const instanceDir = /^cust_\d+$/.test(folderName)
    ? __dirname
    : (custId !== 'default' ? path.join(__dirname, 'instances', custId) : __dirname);

const localConfigPath = path.join(instanceDir, 'config.json');
let custConfig = {};

if (fs.existsSync(localConfigPath)) {
    try {
        custConfig = JSON.parse(fs.readFileSync(localConfigPath, 'utf8'));
    } catch (err) {
        console.error(`⚠️ [CONFIG ERROR] ${localConfigPath} invalid JSON:`, err.message);
    }
}

const authDir = process.env.AUTH_DIR || path.join(instanceDir, 'auth_info');
const stickersDir = path.join(instanceDir, 'assets', 'stickers');
const tempDir = path.join(instanceDir, 'temp');

for (const dir of [authDir, stickersDir, tempDir]) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

console.log(`📁 [${custId}] AUTH_DIR -> ${authDir}`);

module.exports = {
    CUST_ID: custId,
    INSTANCE_DIR: instanceDir,
    AUTH_DIR: authDir,
    STICKERS_DIR: stickersDir,
    TEMP_DIR: tempDir,
    PREFIX: custConfig.PREFIX || '.',
    OWNER_NUMBER: custConfig.OWNER_NUMBER || '94716789887@s.whatsapp.net',
    BRAND_FOOTER: custConfig.BRAND_FOOTER || 'Powered by ELEROTZ'
};
