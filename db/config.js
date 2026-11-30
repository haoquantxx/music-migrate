const fs = require('node:fs');
const path = require('node:path');

function loadEnv(envPath = path.join(__dirname, '..', '.env')) {
  try {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (match && !match[2].startsWith('#') && process.env[match[1]] === undefined) {
        process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
      }
    }
  } catch {
    /* a hosted process can set env without a file */
  }
}

function dataStoreMode() {
  const raw = String(process.env.DATA_STORE || 'memory').trim().toLowerCase();
  return raw === 'supabase' ? 'supabase' : 'memory';
}

module.exports = { loadEnv, dataStoreMode };
