require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { connectDB, getDB, closeDB } = require('../config/database');
const { provisionFirstAdmin } = require('../services/authService');
const { getJwtSecret } = require('../middleware/auth');

function promptHidden(promptText) {
  return new Promise((resolve, reject) => {
    // Refuse non-interactive input so the password is not echoed by a pipe.
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
      reject(new Error('Run this command from an interactive terminal'));
      return;
    }

    let value = '';
    const stdin = process.stdin;
    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === '\u0003') {
          cleanup();
          reject(new Error('Admin provisioning cancelled'));
          return;
        }
        if (character === '\r' || character === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (character === '\u007f' || character === '\b') {
          value = [...value].slice(0, -1).join('');
        } else {
          value += character;
        }
      }
    };
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
    };

    process.stdout.write(promptText);
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function run() {
  getJwtSecret();
  if (!process.stdin.isTTY) {
    throw new Error('Run this command from an interactive terminal');
  }
  process.stdout.write('Initial admin email: ');
  const email = await new Promise((resolve, reject) => {
    let value = '';
    const onData = (chunk) => {
      value += chunk;
      if (chunk.includes('\n')) {
        process.stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(value.trim());
      }
    };
    process.stdin.setEncoding('utf8');
    process.stdin.resume();
    process.stdin.on('data', onData);
    process.stdin.once('error', reject);
  });
  const password = await promptHidden('Initial admin password (hidden): ');

  await connectDB();
  try {
    const account = await provisionFirstAdmin({ email, password }, getDB());
    console.log(`Created initial admin account: ${account.email} (${account.id})`);
  } finally {
    await closeDB();
  }
}

run().catch((error) => {
  console.error('Admin provisioning failed:', error.message);
  process.exitCode = 1;
});
