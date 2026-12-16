const fs = require('fs');
const path = require('path');

const custId = (process.env.CUST_ID || 'default').trim();
const isCustomInstance = custId !== '' && custId !== 'default';

const instanceDir = isCustomInstance
    ? path.join(__dirname, 'instances', custId)
    : __dirname;

const localConfigPath = path.join(instanceDir, 'config.json');
let custConfig = {};

if (fs.existsSync(localConfigPath)) {
    try {
        custConfig = JSON.parse(fs.readFileSync(localConfigPath, 'utf8'));
    } catch (err) {
        console.error(`⚠️ [CONFIG ERROR] ${localConfigPath} invalid JSON:`, err.message);
    }
}

const authDir = process.env.AUTH_DIR || (fs.existsSync('/app/auth_info') ? '/app/auth_info' : path.join(instanceDir, 'auth_info'));
const stickersDir = isCustomInstance
    ? path.join(instanceDir, 'assets', 'stickers')
    : path.join(__dirname, 'assets', 'stickers');
const tempDir = path.join(instanceDir, 'temp');

for (const dir of [authDir, stickersDir, tempDir]) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

module.exports = {
    CUST_ID: custId,
    INSTANCE_DIR: instanceDir,
    AUTH_DIR: authDir,
    STICKERS_DIR: stickersDir,
    TEMP_DIR: tempDir,
    PREFIX: custConfig.PREFIX || '.',
    OWNER_NUMBER: custConfig.OWNER_NUMBER || '+94716789887@s.whatsapp.net',
    BRAND_FOOTER: custConfig.BRAND_FOOTER || 'Powered by ELEROTZ'
};