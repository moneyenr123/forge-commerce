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
  assert.equal(admin.settings.affiliateVenmo, '@Matthew-Lanziero');
  const invited = await request('/api/affiliates', { method: 'POST', body: JSON.stringify({ name: 'Dashboard Tester', email: 'dashboard@example.com', code: 'DASH10', customerShare: 10, commission: 10 }) }, cookie, csrfToken);
  assert.equal(invited.response.status, 201);
  const invitedTwo = await request('/api/affiliates', { method: 'POST', body: JSON.stringify({ name: 'Other Tester', email: 'other@example.com', code: 'OTHER10', customerShare: 10, commission: 10 }) }, cookie, csrfToken);
  assert.equal(invitedTwo.response.status, 201);
  const affiliateLogin = await request('/api/affiliate/login', { method: 'POST', body: JSON.stringify({ email: 'DASHBOARD@example.com' }) });
  assert.equal(affiliateLogin.response.status, 200);
  assert.equal(affiliateLogin.data.dashboard.affiliate.code, 'DASH10');
  assert.equal(affiliateLogin.data.dashboard.orders.length, 0);
  assert.match(affiliateLogin.response.headers.get('set-cookie'), /forge_affiliate=.*HttpOnly; SameSite=Strict;.*Secure/);
  const affiliateCookie = affiliateLogin.response.headers.get('set-cookie').split(';')[0];
  const affiliateCsrf = affiliateLogin.data.csrfToken;
  assert.equal((await request('/api/affiliate/dashboard', {}, affiliateCookie)).data.dashboard.affiliate.code, 'DASH10');
  assert.equal((await request('/api/affiliate/dashboard', {}, cookie)).response.status, 401);
  assert.equal((await request('/api/affiliate/dashboard')).response.status, 401);
  assert.equal((await request('/api/affiliate/login', { method: 'POST', body: JSON.stringify({ email: 'missing@example.com' }) })).response.status, 401);
  assert.equal((await request('/api/affiliates/venmo', { method: 'POST', body: JSON.stringify({ handle: '@owner_test' }) }, cookie, csrfToken)).response.status, 200);
  assert.equal((await request('/api/state', {}, cookie)).data.settings.affiliateVenmo, '@owner_test');
  assert.equal((await request('/api/affiliates/venmo', { method: 'POST', body: JSON.stringify({ handle: 'https://venmo.com/evil' }) }, cookie, csrfToken)).response.status, 422);
  for (const [route, contentType] of [['/manifest.webmanifest', /application\/manifest\+json/], ['/manifest-affiliate.webmanifest', /application\/manifest\+json/], ['/sw.js', /text\/javascript/], ['/offline.html', /text\/html/], ['/forge/pwa/icon-512.png', /image\/png/]]) {
    const asset = await fetch(base + route);
    assert.equal(asset.status, 200); assert.match(asset.headers.get('content-type'), contentType);
    if (route === '/sw.js') assert.equal(asset.headers.get('service-worker-allowed'), '/');
  }
  const manifest = await (await fetch(base + '/manifest-affiliate.webmanifest')).json();
  assert.equal(manifest.start_url, '/affiliate'); assert.equal(manifest.scope, '/affiliate'); assert.equal(manifest.display, 'standalone');
  const [first, second] = [invited.data.affiliate, invitedTwo.data.affiliate];
  const testOrder = (number, code, affiliateId) => ({ id: 'order_smoke_' + number, number, code, date: Date.now(), paymentProvider: 'stripe', paymentStatus: 'paid', status: 'open', items: [{ title: 'FORGE Styling Clay', quantity: 1, price: 1099 }], subtotal: 1099, discount: 110, total: 1784, refunds: [], fulfillments: [], notifications: {}, events: [] });
  const firstOrder = testOrder(2001, 'DASH10', first.id); const secondOrder = testOrder(2002, 'OTHER10', second.id);
  const due = { id: 'venmo_due_' + firstOrder.id, orderId: firstOrder.id, affiliateId: first.id, amountCents: 110, status: 'due', date: Date.now() };
  const otherDue = { ...due, id: 'venmo_due_' + secondOrder.id, orderId: secondOrder.id, affiliateId: second.id };
  // Seed the private smoke-test database while idle; the server loads these fixtures on restart.
  await stop();
  const storePath = path.join(dataDir, 'store.json'); const seeded = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  seeded.settings.affiliateVenmo = '@owner_test';
  seeded.orders = [firstOrder, secondOrder]; seeded.affiliates = seeded.affiliates.map(a => ({ ...a, orders: 1, commissionCents: 110 })); seeded.venmoDue = [due, otherDue]; seeded.payouts = [];
  fs.writeFileSync(storePath, JSON.stringify(seeded, null, 2));
  await start();
  const restoredAdmin = (await request('/api/state', {}, cookie)).data;
  assert.equal(restoredAdmin.settings.affiliateVenmo, '@owner_test');
  const privateDashboard = (await request('/api/affiliate/dashboard', {}, affiliateCookie)).data.dashboard;
  assert.equal(privateDashboard.orders.length, 1); assert.equal(privateDashboard.orders[0].number, 2001); assert.equal(privateDashboard.summary.earned, 110);
  assert.equal(privateDashboard.orders[0].email, undefined); assert.equal(privateDashboard.orders[0].address1, undefined);
  assert.equal((await request('/api/affiliate/payouts', { method: 'POST', body: JSON.stringify({ id: 'missing' }) }, affiliateCookie)).response.status, 403);
  const wrongAmount = await request('/api/payouts', { method: 'POST', body: JSON.stringify({ affiliateId: first.id, orderId: firstOrder.id, amount: '1.00', method: 'Venmo' }) }, cookie, csrfToken);
  assert.equal(wrongAmount.response.status, 422);
  assert.equal((await request('/api/state', {}, cookie)).data.payouts.length, 0);
  const paid = await request('/api/payouts', { method: 'POST', body: JSON.stringify({ affiliateId: first.id, orderId: firstOrder.id, amount: '1.10', method: 'Venmo', reference: 'Venmo · @owner_test' }) }, cookie, csrfToken);
  assert.equal(paid.response.status, 201);
  const paidDashboard = (await request('/api/affiliate/dashboard', {}, affiliateCookie)).data.dashboard;
  assert.equal(paidDashboard.payouts.length, 1); assert.equal(paidDashboard.orders[0].payoutStatus, 'paid');
  assert.equal((await request('/api/affiliate/payouts', { method: 'POST', body: JSON.stringify({ id: paid.data.payout.id }) }, affiliateCookie, affiliateCsrf)).response.status, 200);
  const otherLogin = await request('/api/affiliate/login', { method: 'POST', body: JSON.stringify({ email: 'other@example.com' }) });
  assert.equal((await request('/api/affiliate/payouts', { method: 'POST', body: JSON.stringify({ id: paid.data.payout.id }) }, otherLogin.response.headers.get('set-cookie').split(';')[0], otherLogin.data.csrfToken)).response.status, 404);
  const logout = await request('/api/affiliate/logout', { method: 'POST' }, affiliateCookie);
  assert.equal(logout.response.status, 200);
  assert.match(logout.response.headers.get('set-cookie'), /forge_affiliate=;.*Max-Age=0/);
  const edited = { ...restoredAdmin, settings: { ...restoredAdmin.settings, storeName: 'Persistent smoke store' } };
  assert.equal((await request('/api/state', { method: 'PUT', body: JSON.stringify(edited) }, cookie)).response.status, 403);
  assert.equal((await request('/api/state', { method: 'PUT', body: JSON.stringify(edited) }, cookie, csrfToken)).response.status, 200);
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
  assert.equal(persisted.settings.affiliateVenmo, '@owner_test');
  assert.equal(persisted.venmoDue.find(d => d.id === due.id).status, 'paid');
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
  console.log('Production smoke passed: fail-closed startup, Secure sessions, CSRF, public allowlist, signed receipt, order lookup, private affiliate dashboards, Venmo payout ledger, PWA assets, restart persistence, logout.');
} finally {
  await stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
