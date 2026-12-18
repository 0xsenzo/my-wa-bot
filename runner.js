const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

const INSTANCES_DIR = path.join(__dirname, 'instances');
const ROOT_AUTH_DIR = path.join(__dirname, 'auth_info');
const ROOT_DATA_DIR = path.join(__dirname, 'data');
const START_DELAY_MS = 4000;

function getCustomerFolders() {
  if (!fs.existsSync(INSTANCES_DIR)) return [];
  return fs
    .readdirSync(INSTANCES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^cust_\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function pipePrefixed(stream, prefix, outStream) {
  if (!stream) return;
  const rl = readline.createInterface({ input: stream });
  rl.on('line', (line) => {
    outStream.write(`[${prefix}] ${line}\n`);
  });
}

function startProcess({ label, cwd, entryFile, envExtra = {} }) {
  if (!fs.existsSync(entryFile)) {
    console.error(`❌ [${label}] Entry file not found: ${entryFile}`);
    return;
  }

  console.log(`🚀 Starting ${label}...`);

  const child = spawn(process.execPath, [entryFile], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...envExtra,
    },
  });

  pipePrefixed(child.stdout, label, process.stdout);
  pipePrefixed(child.stderr, label, process.stderr);

  child.on('exit', (code, signal) => {
    console.log(`⚠️ [${label}] exited (code=${code}, signal=${signal}). Restarting in 5s...`);
    setTimeout(() => startProcess({ label, cwd, entryFile, envExtra }), 5000);
  });
}

function startCustomerInstance(custId) {
  const custPath = path.join(INSTANCES_DIR, custId);
  const localEntry = path.join(custPath, 'index.js');
  const entryFile = fs.existsSync(localEntry)
    ? localEntry
    : path.join(__dirname, 'index.js');

  startProcess({
    label: custId,
    cwd: custPath,
    entryFile,
    envExtra: {
      CUST_ID: custId,
      INSTANCE_ID: custId,
      INSTANCE_DIR: custPath,
      DATA_DIR: path.join(custPath, 'data'),
      AUTH_DIR: path.join(custPath, 'auth_info'),
    },
  });
}

function startOwnerInstance() {
  if (!fs.existsSync(ROOT_AUTH_DIR)) {
    fs.mkdirSync(ROOT_AUTH_DIR, { recursive: true });
  }
  if (!fs.existsSync(ROOT_DATA_DIR)) {
    fs.mkdirSync(ROOT_DATA_DIR, { recursive: true });
  }

  startProcess({
    label: 'owner',
    cwd: __dirname,
    entryFile: path.join(__dirname, 'index.js'),
    envExtra: {
      CUST_ID: 'default',
      INSTANCE_ID: 'default',
      INSTANCE_DIR: __dirname,
      DATA_DIR: ROOT_DATA_DIR,
      AUTH_DIR: ROOT_AUTH_DIR,
    },
  });
}

function main() {
  const customers = getCustomerFolders();
  console.log(`📦 Found ${customers.length} customer instances:`, customers);

  // Start owner/root bot first with its own isolated auth_info & data
  startOwnerInstance();

  customers.forEach((custId, idx) => {
    setTimeout(() => startCustomerInstance(custId), (idx + 1) * START_DELAY_MS);
  });
}

main();
