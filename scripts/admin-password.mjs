import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { hashPassword } from '../src/auth.js';

// Piped stdin is for setup scripts; an interactive terminal hides the password.
const input = process.stdin.isTTY ? process.stdout : process.stdin;
const rl = createInterface({ input, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
if (process.stdin.isTTY) input.write('Choose an admin password (12–256 characters): ');
const answer = await new Promise(resolve => rl.question('', resolve));
rl.close();
if (answer.length < 12 || answer.length > 256) {
  console.error('Password must be 12–256 characters. Nothing was written.');
  process.exitCode = 1;
} else {
  console.log('\nFORGE_ADMIN_USER=admin');
  console.log('FORGE_ADMIN_PASSWORD_HASH=' + await hashPassword(answer));
  console.log('FORGE_SESSION_SECRET=' + randomBytes(32).toString('base64url'));
  console.log('\nKeep these values private. Save them in your host’s environment settings, not in Git.');
}
