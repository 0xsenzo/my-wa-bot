const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

const INSTANCES_DIR = path.join(__dirname, 'instances');
const START_DELAY_MS = 1500;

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

function startInstance(custId) {
  const custPath = path.join(INSTANCES_DIR, custId);
  const localEntry = path.join(custPath, 'index.js');
  const entryFile = fs.existsSync(localEntry)
    ? localEntry
    : path.join(__dirname, 'index.js');

  console.log(`🚀 Starting ${custId}...`);

  const child = spawn(process.execPath, [entryFile], {
    cwd: custPath,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      INSTANCE_ID: custId,
      INSTANCE_DIR: custPath,
    },
  });

  pipePrefixed(child.stdout, custId, process.stdout);
  pipePrefixed(child.stderr, custId, process.stderr);

  child.on('exit', (code, signal) => {
    console.log(`⚠️ [${custId}] exited (code=${code}, signal=${signal}). Restarting in 5s...`);
    setTimeout(() => startInstance(custId), 5000);
  });
}

function main() {
  const customers = getCustomerFolders();
  console.log(`📦 Found ${customers.length} customer instances:`, customers);

  customers.forEach((custId, idx) => {
    setTimeout(() => startInstance(custId), idx * START_DELAY_MS);
  });
}

main();
