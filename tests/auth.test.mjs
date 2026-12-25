import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth, hashPassword, verifyPassword } from '../src/auth.js';
import { publicOrder, publicState } from '../src/public.js';
import { seed, placeOrder } from '../src/engine.js';

const req = (cookie = '', csrf = '') => ({ headers: { cookie, 'x-forge-csrf': csrf } });
const cookieOf = header => header.split(';')[0];

test('password hashing is salted, verifies, and rejects invalid input', async () => {
  const hash = await hashPassword('Forge test password');
  assert.match(hash, /^scrypt\$16384\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
  assert.notEqual(hash, await hashPassword('Forge test password'));
  assert.equal(await verifyPassword('Forge test password', hash), true);
  assert.equal(await verifyPassword('Forge test passwore', hash), false);
  assert.equal(await verifyPassword('Forge test password', 'scrypt$1$8$1$x$y'), false);
  await assert.rejects(hashPassword('too short'));
});

test('auth requires all credentials and rejects plaintext passwords', async () => {
  const hash = await hashPassword('Forge test password');
  const env = { FORGE_ADMIN_USER: 'owner', FORGE_ADMIN_PASSWORD_HASH: hash, FORGE_SESSION_SECRET: 's'.repeat(32) };
  assert.equal(createAuth({}).enabled, false);
  assert.equal(createAuth(env).enabled, true);
  for (const key of Object.keys(env)) assert.throws(() => createAuth({ ...env, [key]: '' }));
  assert.throws(() => createAuth({ ...env, FORGE_ADMIN_PASSWORD: 'Forge test password' }));
  assert.throws(() => createAuth({ ...env, FORGE_SESSION_SECRET: 'short' }));
  assert.throws(() => createAuth({ ...env, FORGE_ADMIN_PASSWORD_HASH: 'scrypt$16384$8$1$bad$bad' }));
});

test('sessions, CSRF, and receipts are signed, scoped, and expire', async () => {
  const hash = await hashPassword('Forge test password');
  const env = { FORGE_ADMIN_USER: 'owner', FORGE_ADMIN_PASSWORD_HASH: hash, FORGE_SESSION_SECRET: 's'.repeat(32) };
  const auth = createAuth(env);
  const session = auth.token(null, 'session-1');
  const cookie = cookieOf(auth.cookieHeader(session));
  const csrf = auth.csrf(req());
  const receipt = auth.receipt('order-1');
  assert.equal(auth.verified(req(cookie)).nonce, 'session-1');
  assert.equal(auth.verified(req(cookie.replace(session, receipt))), null);
  assert.equal(auth.verified(req(cookie.replace(session, csrf))), null);
  assert.equal(auth.verified(req(cookie.replace(session, session + 'x'))), null);
  assert.equal(auth.verified(req(cookie.replace(session, session.slice(0, -1) + (session.endsWith('A') ? 'B' : 'A')))), null);
  assert.equal(auth.csrfValid(req(cookie, csrf)), true);
  assert.equal(auth.csrfValid(req('', csrf)), false);
  assert.equal(auth.csrfValid(req(cookie, receipt)), false);
  assert.equal(auth.receiptValid('order-1', receipt), true);
  assert.equal(auth.receiptValid('order-2', receipt), false);
  assert.equal(auth.receiptValid('order-1', cookie.split('=')[1]), false);
  assert.equal(createAuth({ ...env, FORGE_SESSION_SECRET: 't'.repeat(32) }).verified(req(cookie)), null);
  assert.match(auth.cookieHeader(session), /HttpOnly; SameSite=Strict/);
  assert.doesNotMatch(auth.cookieHeader(session), /; Secure/);
  assert.match(createAuth({ ...env, NODE_ENV: 'production' }).cookieHeader(session), /; Secure/);
  assert.equal(auth.verified(req(cookieOf(auth.cookieHeader(auth.token(null, 'old', -1))))), null);
  assert.equal(auth.verified(req(cookieOf(auth.cookieHeader(auth.token(null, 'long', 86401))))), null);
});

test('authentication compares both fields and limits failures by address', async () => {
  const hash = await hashPassword('Forge test password');
  const auth = createAuth({ FORGE_ADMIN_USER: 'owner', FORGE_ADMIN_PASSWORD_HASH: hash, FORGE_SESSION_SECRET: 's'.repeat(32) });
  assert.equal(await auth.authenticate('owner', 'Forge test password'), true);
  assert.equal(await auth.authenticate('other', 'Forge test password'), false);
  assert.equal(await auth.authenticate('owner', 'not the password'), false);
  assert.equal(await auth.authenticate(null, 'Forge test password'), false);
  assert.equal(auth.limited('a'), false);
  for (let i = 0; i < 10; i++) auth.failed('a');
  assert.equal(auth.limited('a'), true);
  assert.equal(auth.limited('b'), false);
});

test('public state and receipts omit private commerce data', () => {
  const state = seed();
  state.products[0].published = false;
  state.settings.integrations.stripe = { secretKey: 'sk_private', webhookSecret: 'whsec_private' };
  placeOrder(state, { email: 'private@example.com', name: 'Private Customer', lines: [{ productId: 'forge-spray', quantity: 1 }], address1: '12 Test Lane', city: 'Portland', region: 'OR', zip: '97205' });
  state.customers = [{ email: 'private@example.com', name: 'Private Customer' }];
  state.subscribers = ['private@example.com'];
  state.messages = [{ email: 'private@example.com', message: 'Private message' }];
  state.carts = [{ email: 'private@example.com', items: [] }];
  state.events = [{ type: 'private-event' }];
  const pub = publicState(state);
  assert.deepEqual(Object.keys(pub).sort(), ['checkout', 'discounts', 'products', 'settings', 'version']);
  assert.equal(pub.products.some(p => p.id === state.products[0].id), false);
  assert.deepEqual(pub.settings.integrations, { stripe: true, shipping: false, email: false });
  assert.equal(JSON.stringify(pub).includes('private@example.com'), false);
  assert.equal(JSON.stringify(pub).includes('sk_private'), false);
  assert.equal(JSON.stringify(pub).includes('pi_private'), false);
  const order = state.orders[0];
  const receipt = publicOrder(order);
  assert.equal(receipt.id, order.id);
  for (const key of ['paymentRef', 'customerId', 'events']) assert.equal(key in receipt, false);
  assert.equal(JSON.stringify(receipt).includes('pi_private'), false);
});
