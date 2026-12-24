import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../src/auth.js';

// Uses a temporary data directory and port; never touches the preview database.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-production-'));
const port = 4330 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${port}`;
const password = 'Production smoke password!';
const env = { ...process.env, NODE_ENV: 'production', PORT: String(port), HOST: '127.0.0.1', MERIDIAN_DATA_DIR: dataDir, FORGE_ADMIN_USER: 'owner', FORGE_ADMIN_PASSWORD_HASH: await hashPassword(password), FORGE_SESSION_SECRET: 'production-smoke-secret-0123456789abcdef' };
let child;
async function start() {
  child = spawn(process.execPath, ['server.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw Error('Server exited: ' + output);
    try { if ((await fetch(base + '/api/health')).ok) return; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  throw Error('Server did not start: ' + output);
}
async function stop() {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill();
  await exited;
}
async function request(route, options = {}, cookie = '', csrf = '') {
  const response = await fetch(base + route, { ...options, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-Forge-CSRF': csrf } : {}), ...options.headers } });
  return { response, data: await response.json() };
}
try {
  await start();
  const publicState = (await request('/api/state')).data;
  assert.equal(publicState.orders, undefined);
  assert.equal(publicState.customers, undefined);
  assert.equal((await request('/api/orders')).response.status, 401);
  assert.equal((await request('/api/state', { method: 'PUT', body: '{}' })).response.status, 401);
  assert.equal((await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ user: 'owner', password: 'wrong password' }) })).response.status, 401);
  const login = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ user: 'owner', password }) });
  assert.equal(login.response.status, 200);
  const setCookie = login.response.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly; SameSite=Strict;.*Secure/);
  const cookie = setCookie.split(';')[0];
  const { csrfToken } = login.data;
  const admin = (await request('/api/state', {}, cookie)).data;
  assert.equal(admin.orders.length, 0);
  assert.equal((await request('/api/state', { method: 'PUT', body: JSON.stringify({ ...admin, settings: { ...admin.settings, storeName: 'Persistent smoke store' } }) }, cookie)).response.status, 403);
  assert.equal((await request('/api/state', { method: 'PUT', body: JSON.stringify({ ...admin, settings: { ...admin.settings, storeName: 'Persistent smoke store' } }) }, cookie, csrfToken)).response.status, 200);
  const checkout = await request('/api/checkout', { method: 'POST', body: JSON.stringify({ email: 'smoke@example.com', name: 'Smoke Tester', address1: '1 Test St', city: 'Portland', region: 'OR', zip: '97205', lines: [{ productId: 'forge-spray', quantity: 1 }] }) });
  assert.equal(checkout.response.status, 201);
  const { id, receiptToken } = checkout.data.order;
  assert.equal((await request('/api/orders/' + id)).response.status, 401);
  assert.equal((await request('/api/orders/' + id, { headers: { 'X-Order-Token': receiptToken } })).response.status, 200);
  const lookup = await request('/api/order-lookup', { method: 'POST', body: JSON.stringify({ email: 'SMOKE@example.com', number: checkout.data.order.number }) });
  assert.equal(lookup.data.orders[0].id, id);
  assert.equal(lookup.data.orders[0].paymentRef, undefined);
  await stop();
  await start();
  const persisted = (await request('/api/state', {}, cookie)).data;
  assert.equal(persisted.settings.storeName, 'Persistent smoke store');
  assert.equal(persisted.orders[0].id, id);
  assert.equal((await request('/api/orders/' + id, { headers: { 'X-Order-Token': receiptToken } })).response.status, 200);
  assert.equal((await request('/api/auth/logout', { method: 'POST' }, cookie)).response.status, 403);
  assert.equal((await request('/api/auth/logout', { method: 'POST' }, cookie, csrfToken)).response.status, 200);
  await stop();
  for (const override of [{ FORGE_ADMIN_PASSWORD_HASH: '' }, { FORGE_SESSION_SECRET: '' }]) {
    const bad = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...env, ...override }, stdio: ['ignore', 'pipe', 'pipe'] });
    let badOutput = '';
    bad.stderr.on('data', d => { badOutput += d; });
    assert.notEqual(await new Promise(resolve => bad.once('exit', resolve)), 0);
    assert.match(badOutput, /Admin setup requires/);
  }
  console.log('Production smoke passed: fail-closed startup, Secure session, CSRF, public allowlist, signed receipt, order lookup, restart persistence, logout.');
} finally {
  await stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
