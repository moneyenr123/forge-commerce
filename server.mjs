import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seed, placeOrder, refundOrder, fulfillOrder, totals, productStock, validateCart, cents, uid, slug, money, removeAffiliate } from './src/engine.js';
import { LOGO_TYPES, MAX_LOGO_BYTES, normalizeSettings } from './src/website.js';
import { createAuth } from './src/auth.js';
import { publicOrder, publicState } from './src/public.js';
import { createProviders } from './src/providers.js';
import { createPayments } from './src/payments.js';
import { addressInput, customerAddress, emailAddress, rateSnapshot } from './src/commerce.js';
import { normalizeAffiliates, inviteAffiliate as addAffiliate, setAffiliateStatus, recordPayout, setPayoutStatus, affiliateInviteEmail, affiliateForCode, payoutIdForOrder, affiliateSummary, venmoHandle, venmoProfileUrl, venmoDueForOrder, queueVenmoDue } from './src/affiliates.js';
import { randomBytes } from 'node:crypto';
const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.MERIDIAN_DATA_DIR || path.join(root, 'data');
const file = path.join(dataDir, 'store.json');
fs.mkdirSync(dataDir, { recursive: true });
let state;
try { state = JSON.parse(fs.readFileSync(file, 'utf8')); state.settings = normalizeSettings(state.settings); } catch { state = seed(); }
normalizeAffiliates(state);
const save = () => { fs.mkdirSync(dataDir, { recursive: true }); const temp = file + '.tmp'; fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 }); fs.renameSync(temp, file); };
const mutate = fn => { fn(state); save(); };
const COOKIE = 'forge_admin';
const AFFILIATE_COOKIE = 'forge_affiliate';
const auth = createAuth(process.env);
const affiliateAuth = createAuth({ ...process.env, FORGE_ADMIN_USER: 'affiliate' });
const providers = createProviders(process.env);
const payments = createPayments({ getState: () => state, mutate, providers, auth, publicOrder });
const live = Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET && state.settings.integrations.stripe === true);
const liveShipping = live && providers.shipping;
const liveEmail = live && providers.email;
const checkoutConfig = () => ({ live, liveShipping, liveEmail, currency: 'USD', countries: ['US'] });
const checkoutState = () => ({ live, shipping: liveShipping, email: liveEmail });
const publicOrigin = () => (process.env.FORGE_PUBLIC_URL || 'https://forgehaircare.store').replace(/\/$/, '');
const connectReady = account => account?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status === 'active';
async function connectAccount(a) {
  if (!providers.stripe || typeof providers.createConnectAccount !== 'function') throw Error('Stripe is not configured yet.');
  if (!a.stripeAccountId) {
    const account = await providers.createConnectAccount(a);
    mutate(s => { const current = s.affiliates.find(x => x.id === a.id); if (current) current.stripeAccountId = account.id; });
    a.stripeAccountId = account.id;
  }
  return a.stripeAccountId;
}
async function onboardingLink(a) {
  const accountId = await connectAccount(a);
  const link = await providers.createConnectOnboardingLink(accountId, `${publicOrigin()}/api/affiliates/connect/return?affiliate=${encodeURIComponent(a.id)}`, `${publicOrigin()}/api/affiliates/connect/refresh?affiliate=${encodeURIComponent(a.id)}`);
  return link.url;
}
async function inviteMessage(a) {
  const message = affiliateInviteEmail({ affiliate: a, state, origin: { url: publicOrigin(), from: process.env.FORGE_EMAIL_FROM || "FORGE <orders@forgehaircare.store>" }, replyTo: process.env.FORGE_REPLY_TO || 'Forgehaircare@gmail.com' });
  return message;
}
function affiliateSession(req) {
  if (!auth.enabled) return null;
  const raw = affiliateAuth.cookie(req, AFFILIATE_COOKIE);
  if (!raw) return null;
  // verified() is scoped to the admin cookie; keep the affiliate cookie separate and enforce its own lifetime.
  const data = affiliateAuth.verified({ headers: { cookie: `forge_admin=${raw}` } }, 'forge_admin', 'affiliate');
  return data && data.exp - Date.now() <= 30 * 24 * 60 * 60 * 1000 ? state.affiliates.find(a => a.id === data.nonce) || null : null;
}
function affiliateDashboard(a) {
 const summary = affiliateSummary(state, a);
  const orders = state.orders.filter(o => o.code === a.code && o.paymentProvider === 'stripe' && o.paymentStatus !== 'pending').map(o => {
   const due = venmoDueForOrder(state, o);
   const commissionCents = Math.round(o.subtotal * a.commission / 100);
   const refunded = o.refunds.reduce((sum, r) => sum + r.amount, 0);
    return { id: o.id, number: o.number, date: o.date, paymentStatus: o.paymentStatus, status: o.status, items: o.items.map(({ title, quantity }) => ({ title, quantity })), subtotal: o.subtotal, discount: o.discount, commissionCents, refunded, payoutStatus: due?.status || 'due', payoutDate: due?.paidAt || null, payoutId: due?.payoutId || null };
 });
 const payouts = state.payouts.filter(p => p.affiliateId === a.id).map(({ id, orderId, amountCents, status, date, paidAt, method, reference, affiliateConfirmedAt }) => ({ id, orderId, amountCents, status, date, paidAt, method, reference, affiliateConfirmedAt }));
 return {
   affiliate: { id: a.id, name: a.name, code: a.code, email: a.email, status: a.status, customerShare: a.customerShare, commission: a.commission },
   store: { name: state.settings.storeName, origin: publicOrigin(), freeShipping: state.settings.freeShipping, shipping: state.settings.shipping },
   products: state.products.filter(p => p.published && p.status === 'active').map(({ id, title, handle, price, kind, images }) => ({ id, title, handle, price, kind, image: images[0] })),
   summary, orders, payouts,
 };
}
const checkoutKey = (input, scope) => `${scope}:${input.cartId}:${input.email}:${input.code || ''}:${input.shippingMethod}:${input.address1}:${input.address2 || ''}:${input.city}:${input.region}:${input.zip}:${JSON.stringify(input.lines)}`;
const checkoutError = (res, error, status = 422) => json(res, status, { error: error.message, code: error.code || 'checkout_error' });
const publicCheckout = order => ({ ...publicOrder(order), receiptToken: auth.receipt(order.id) });
const checkoutLocks = new Map();
const checkoutInput = input => ({ ...input, code: String(input.code || '').trim().toUpperCase(), shippingMethod: input.shippingMethod || 'ground', address1: String(input.address1 || '').trim(), address2: String(input.address2 || '').trim(), city: String(input.city || '').trim(), region: String(input.region || '').trim().toUpperCase(), zip: String(input.zip || '').trim() });
const checkoutLock = async (key, work) => {
  const prior = checkoutLocks.get(key) || Promise.resolve();
  const next = prior.catch(() => {}).then(work);
  checkoutLocks.set(key, next);
  try { return await next; } finally { if (checkoutLocks.get(key) === next) checkoutLocks.delete(key); }
};
if (process.env.NODE_ENV === 'production' && !auth.enabled) throw Error('Production requires FORGE_ADMIN_USER, FORGE_ADMIN_PASSWORD_HASH and FORGE_SESSION_SECRET. Run npm run admin:password.');
const json = (res, status, data, extra = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra }); res.end(JSON.stringify(data)); };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json; charset=utf-8' };
const read = async req => { const chunks = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 2_000_000) throw Error('Request body too large'); chunks.push(chunk); } try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw Error('Invalid JSON'); } };
export function createServer(port = Number(process.env.PORT) || 4180, host = process.env.HOST || '127.0.0.1') {
  const dist = path.join(root, 'dist');
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = url.pathname;
      if (route === '/api/health') return json(res, 200, { ok: true, store: state.settings.storeName });
      if (route === '/api/checkout/config' && req.method === 'GET') return json(res, 200, checkoutConfig());
      if (route === '/api/webhooks/stripe' && req.method === 'POST') {
        if (!providers.stripe) return json(res, 503, { error: 'Webhook is not configured.' });
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 1_000_000) return json(res, 413, { error: 'Webhook body too large.' }); chunks.push(chunk); }
        const result = await payments.webhook(Buffer.concat(chunks).toString('utf8'), req.headers['stripe-signature']);
        return json(res, result.status, result.data);
      }
      if (route === '/api/auth/session' && req.method === 'GET') return json(res, 200, { authenticated: Boolean(auth.verified(req)), enabled: auth.enabled, csrfToken: auth.csrf(req) });
      if (route === '/api/auth/login' && req.method === 'POST') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (auth.limited(ip)) return json(res, 429, { error: 'Too many sign-in attempts. Try again in 15 minutes.' });
        const { user, password } = await read(req);
        if (!auth.enabled) return json(res, 503, { error: 'Admin sign-in is not configured. Run npm run admin:password.' });
        if (!await auth.authenticate(user, password)) { auth.failed(ip); return json(res, 401, { error: 'Incorrect username or password.' }); }
        return json(res, 200, { authenticated: true, csrfToken: auth.csrf(req) }, { 'Set-Cookie': auth.cookieHeader(auth.token(req, crypto.randomUUID())) });
      }
      if (route === '/api/auth/logout' && req.method === 'POST') { if (auth.enabled && auth.verified(req) && !auth.csrfValid(req)) return json(res, 403, { error: 'Your admin session changed. Refresh and sign in again.' }); return json(res, 200, { authenticated: false }, { 'Set-Cookie': auth.cookieHeader('', 0) }); }
      const admin = () => {
        if (!auth.enabled || !auth.verified(req)) { json(res, 401, { error: 'Sign in to admin to continue.' }); return false; }
        if (req.method !== 'GET' && !auth.csrfValid(req)) { json(res, 403, { error: 'Your admin session changed. Refresh and sign in again.' }); return false; }
        return true;
      };
      if (route === '/api/state' && req.method === 'GET') {
        const full = auth.enabled && auth.verified(req);
        const data = full ? state : publicState(state);
        return json(res, 200, { ...data, checkout: checkoutState() });
      }
      if (route === '/api/state' && req.method === 'PUT') {
        if (!admin()) return; const next = await read(req);
        if (next.version !== 1 || !Array.isArray(next.products) || !Array.isArray(next.orders) || !next.settings) return json(res, 422, { error: 'Invalid store data' });
        // Admin edits must not revert webhook payments, refunds, or emails in the meantime.
        const liveOrders = state.orders.filter(o => o.paymentProvider === 'stripe');
        const ids = new Set(next.orders.map(o => o.id));
        const merged = [...liveOrders.map(o => { const n = next.orders.find(n => n.id === o.id); return n ? { ...o, ...n, paymentStatus: o.paymentStatus, status: o.status, paymentIntentId: o.paymentIntentId, stripeCheckoutSessionId: o.stripeCheckoutSessionId, stripePaymentStatus: o.stripePaymentStatus, paymentRef: o.paymentRef, paymentUrl: o.paymentUrl, refunds: o.refunds, notifications: o.notifications, events: o.events } : o; }), ...next.orders.filter(o => o.paymentProvider !== 'stripe' && !liveOrders.some(l => l.id === o.id))];
        const affiliateIds = new Set(state.affiliates.map(a => a.id));
        const affiliates = [...state.affiliates.map(a => { const n = next.affiliates?.find(n => n.id === a.id); return n ? { ...a, ...n, orders: a.orders, commissionCents: a.commissionCents, invite: a.invite, stripeAccountId: a.stripeAccountId, stripePayoutsReady: a.stripePayoutsReady, stripeOnboardingCheckedAt: a.stripeOnboardingCheckedAt } : a; }), ...(next.affiliates || []).filter(a => !affiliateIds.has(a.id))];
        const currentPayouts = Array.isArray(state.payouts) ? state.payouts : [];
        const payouts = [...currentPayouts.map(p => p.automatic ? p : (next.payouts?.find(n => n.id === p.id) || p)), ...(Array.isArray(next.payouts) ? next.payouts.filter(p => !currentPayouts.some(l => l.id === p.id)) : [])];
        const liveProducts = state.products.filter(p => p.kind !== 'bundle');
        // The admin edits inventory explicitly; only live order reservations are server-owned.
        const products = next.products.map(p => { const prior = liveProducts.find(l => l.id === p.id); return prior && p.kind !== 'bundle' && p.stock === undefined ? { ...p, stock: prior.stock } : p; });
        const liveEventKey = e => e.type + ':' + e.orderId + ':' + e.cents;
        const events = [...state.events.filter(e => e.type === 'order_paid' || e.type === 'refund'), ...(next.events || []).filter(e => e.type !== 'order_paid' && e.type !== 'refund' && !state.events.some(l => liveEventKey(l) === liveEventKey(e)))];
        state = { ...state, ...next, products, orders: merged, affiliates, payouts, events, venmoDue: state.venmoDue, settings: normalizeSettings(next.settings) }; delete state.checkout; normalizeAffiliates(state); save(); return json(res, 200, { ok: true, checkout: checkoutState() });
      }
      if (route === '/api/reset' && req.method === 'POST') { if (!admin()) return; if (state.orders.some(o => o.paymentProvider === 'stripe')) return json(res, 409, { error: 'Live orders exist. Export or archive the store before resetting; reset is available for preview stores without Stripe orders.' }); state = seed(); save(); return json(res, 200, state); }
      if (route === '/api/reset') return json(res, 405, { error: 'Method not allowed' });
      if (route === '/api/affiliates' && req.method === 'POST') {
        if (!admin()) return; const input = await read(req);
        try {
          const a = addAffiliate(state, input); save();
          if (!input.sendInvite) return json(res, 201, { affiliate: a });
          if (!providers.email) return json(res, 201, { affiliate: a, warning: 'Affiliate created. Configure Resend to send the invitation.' });
          const message = await inviteMessage(a);
          try { await payments.inviteAffiliate(a, message); }
          catch (e) { return json(res, 201, { affiliate: a, warning: 'Affiliate created, but the invitation could not be sent: ' + e.message }); }
          return json(res, 201, { affiliate: a });
        } catch (e) { return json(res, 422, { error: e.message }); }
      }
      if (route === '/api/affiliates/status' && req.method === 'POST') {
        if (!admin()) return; const { id, status } = await read(req);
        try { const a = setAffiliateStatus(state, id, status); save(); return json(res, 200, { affiliate: a }); }
        catch (e) { return json(res, 422, { error: e.message }); }
      }
      if (route === '/api/affiliates/remove' && req.method === 'POST') {
        if (!admin()) return; const { id } = await read(req);
        try { const a = removeAffiliate(state, id); save(); return json(res, 200, { affiliate: a }); }
        catch (e) { return json(res, 422, { error: e.message }); }
      }
      if (route === '/api/affiliates/invite' && req.method === 'POST') {
        if (!admin()) return; const { id } = await read(req);
        const a = state.affiliates.find(a => a.id === id); if (!a) return json(res, 404, { error: 'Affiliate not found.' });
        if (!providers.email) return json(res, 503, { error: 'Configure Resend to send the invitation.' });
        const message = await inviteMessage(a);
        try { await payments.inviteAffiliate(a, message); return json(res, 200, { affiliate: state.affiliates.find(a => a.id === id) }); }
        catch (e) { return json(res, 502, { error: e.message, affiliate: state.affiliates.find(a => a.id === id) }); }
      }
      if (route === '/api/affiliates/connect' && req.method === 'POST') {
        if (!admin()) return; const { id } = await read(req);
        const a = state.affiliates.find(a => a.id === id); if (!a) return json(res, 404, { error: 'Affiliate not found.' });
        try { return json(res, 200, { url: await onboardingLink(a) }); }
        catch (e) { return json(res, e.status || 502, { error: e.message, ...(e.code ? { code: e.code } : {}) }); }
      }
      if (route === '/api/affiliates/connect/return' || route === '/api/affiliates/connect/refresh') {
        const a = state.affiliates.find(a => a.id === url.searchParams.get('affiliate'));
        if (!a?.stripeAccountId) return json(res, 404, { error: 'Affiliate not found.' });
        try {
          const account = await providers.retrieveConnectAccount(a.stripeAccountId);
          const ready = connectReady(account);
          mutate(s => { const current = s.affiliates.find(x => x.id === a.id); if (current) { current.stripePayoutsReady = ready; current.stripeOnboardingCheckedAt = Date.now(); } });
          if (route.endsWith('/refresh') && !ready) { const link = await providers.createConnectOnboardingLink(a.stripeAccountId, `${publicOrigin()}/api/affiliates/connect/return?affiliate=${encodeURIComponent(a.id)}`, `${publicOrigin()}/api/affiliates/connect/refresh?affiliate=${encodeURIComponent(a.id)}`); return json(res, 200, { onboardingUrl: link.url, ready }); }
          return json(res, 200, { ready, message: ready ? 'Stripe Connect is ready. Future commissions will transfer automatically.' : 'Stripe onboarding is not complete yet. Use the Connect button in Admin → Affiliates to continue.' });
        } catch (e) { return json(res, 502, { error: e.message }); }
      }
      if (route === '/api/affiliates/auto-payout' && req.method === 'POST') {
        if (!admin()) return; const { id } = await read(req);
        const a = state.affiliates.find(a => a.id === id); if (!a) return json(res, 404, { error: 'Affiliate not found.' });
        if (!a.stripeAccountId) return json(res, 409, { error: 'Connect Stripe for this affiliate first.' });
        const order = state.orders.find(o => o.code === a.code && o.paymentStatus === 'paid' && !state.payouts.some(p => p.id === payoutIdForOrder(o.id) && ['processing', 'paid'].includes(p.status)));
        if (!order) return json(res, 200, { message: 'No unpaid commission to transfer.' });
        const sessionId = order.stripeCheckoutSessionId || order.paymentRef;
        try { await payments.autoTransfer(order.id, await providers.retrievePayment(sessionId)); return json(res, 200, { payout: state.payouts.find(p => p.id === payoutIdForOrder(order.id)) }); }
        catch (e) { return json(res, 502, { error: e.message }); }
      }
      if (route === '/api/affiliates/venmo' && req.method === 'POST') {
        if (!admin()) return;
        try { const { handle } = await read(req); state.settings.affiliateVenmo = venmoHandle(handle); save(); return json(res, 200, { handle: state.settings.affiliateVenmo }); }
        catch (e) { return json(res, 422, { error: e.message }); }
      }
      if (route === '/api/affiliates/venmo/retry' && req.method === 'POST') {
        if (!admin()) return; const { orderId } = await read(req);
        const order = state.orders.find(o => o.id === orderId);
        if (!order || !venmoDueForOrder(state, order)) return json(res, 404, { error: 'Venmo payout reminder not found.' });
        if (!providers.email) return json(res, 503, { error: 'Email is not configured yet.' });
        try { await payments.notifyVenmoDue(orderId); return json(res, 200, { due: venmoDueForOrder(state, order) }); }
        catch (e) { return checkoutError(res, e, e.status || 502); }
      }
      if (route === '/api/affiliate/session' && req.method === 'GET') {
        const a = affiliateSession(req);
        return json(res, 200, { authenticated: Boolean(a), email: a?.email || '', csrfToken: affiliateAuth.token(req, 'csrf', 24 * 60 * 60, 'csrf'), ...(a ? { dashboard: affiliateDashboard(a) } : {}) });
      }
      if (route === '/api/affiliate/login' && req.method === 'POST') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (auth.limited(ip)) return json(res, 429, { error: 'Too many sign-in attempts. Try again in 15 minutes.' });
        const { email } = await read(req);
        const normalized = emailAddress(email || '');
        const a = state.affiliates.find(a => a.email?.toLowerCase() === normalized);
        if (!a) { auth.failed(ip); return json(res, 401, { error: 'No affiliate dashboard found for that email. Use the email on your invitation.' }); }
        const token = affiliateAuth.token(req, a.id, 30 * 24 * 60 * 60, 'affiliate');
        return json(res, 200, { authenticated: true, email: a.email, csrfToken: affiliateAuth.token(req, 'csrf', 24 * 60 * 60, 'csrf'), dashboard: affiliateDashboard(a) }, { 'Set-Cookie': `${AFFILIATE_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${30 * 24 * 60 * 60}${auth.secure ? '; Secure' : ''}` });
      }
      if (route === '/api/affiliate/logout' && req.method === 'POST') {
        return json(res, 200, { authenticated: false }, { 'Set-Cookie': `${AFFILIATE_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${auth.secure ? '; Secure' : ''}` });
      }
      if (route === '/api/affiliate/dashboard' && req.method === 'GET') {
        const a = affiliateSession(req);
        if (!a) return json(res, 401, { error: 'Sign in to your affiliate dashboard.' });
        return json(res, 200, { dashboard: affiliateDashboard(a) });
      }
      if (route === '/api/affiliate/payouts' && req.method === 'POST') {
        const a = affiliateSession(req);
        if (!a) return json(res, 401, { error: 'Sign in to your affiliate dashboard.' });
        const csrf = req.headers['x-forge-csrf']; const csrfData = typeof csrf === 'string' && csrf.length < 2048 ? affiliateAuth.verified({ headers: { cookie: `forge_admin=${csrf}` } }, 'forge_admin', 'csrf') : null;
        if (!csrfData || csrfData.user !== 'affiliate') return json(res, 403, { error: 'Your session changed. Refresh and try again.' });
        const { id } = await read(req);
        const payout = state.payouts.find(p => p.id === id && p.affiliateId === a.id);
        if (!payout) return json(res, 404, { error: 'Payout not found.' });
        if (payout.status !== 'paid') return json(res, 409, { error: 'FORGE has not marked this payout paid yet.' });
        mutate(s => { const p = s.payouts.find(p => p.id === id); p.affiliateConfirmedAt = Date.now(); });
        return json(res, 200, { dashboard: affiliateDashboard(a) });
      }
      if (route === '/api/payouts' && req.method === 'POST') {
        if (!admin()) return; const input = await read(req);
        try {
          let payout; let order; let due;
          if (input.orderId) {
            order = state.orders.find(o => o.id === input.orderId && o.code === state.affiliates.find(a => a.id === input.affiliateId)?.code);
            due = order && venmoDueForOrder(state, order);
            if (!due) throw Error('Venmo payout reminder not found.');
            if (due.status !== 'due') throw Error('This Venmo payout was already recorded.');
            if (!/^venmo$/i.test(input.method || '')) throw Error('Choose Venmo as the payout method.');
            if (cents(input.amount) !== due.amountCents) throw Error(`Send the exact order commission of $${(due.amountCents / 100).toFixed(2)}.`);
          }
          payout = recordPayout(state, input);
          if (due) {
            due.status = 'paid'; due.paidAt = payout.date; due.payoutId = payout.id;
          }
          save(); return json(res, 201, { payout });
        }
        catch (e) { return json(res, 422, { error: e.message }); }
      }
      if (route === '/api/payouts/status' && req.method === 'POST') {
        if (!admin()) return; const { id, status } = await read(req);
        try { const payout = setPayoutStatus(state, id, status); save(); return json(res, 200, { payout }); }
        catch (e) { return json(res, 422, { error: e.message }); }
      }
      if (route === '/api/uploads/logo' && req.method === 'POST') { if (!admin()) return;
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > MAX_LOGO_BYTES) return json(res, 413, { error: 'Logo is too large. Choose an image up to 3 MB.' }); chunks.push(chunk); }
        const image = Buffer.concat(chunks);
        const png = image.length > 24 && image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const jpg = image.length > 3 && image[0] === 255 && image[1] === 216 && image[2] === 255;
        const webp = image.length > 12 && image.subarray(0, 4).toString() === 'RIFF' && image.subarray(8, 12).toString() === 'WEBP';
        const mime = png ? 'image/png' : jpg ? 'image/jpeg' : webp ? 'image/webp' : '';
        if (!LOGO_TYPES.includes(mime) || !image.length) return json(res, 415, { error: 'Choose a PNG, WebP or JPG logo image.' });
        const dir = path.join(dataDir, 'uploads'); fs.mkdirSync(dir, { recursive: true });
        const name = 'logo-' + uid('img').slice(4) + '.' + (png ? 'png' : jpg ? 'jpg' : 'webp');
        await fs.promises.writeFile(path.join(dir, name), image, { flag: 'wx' });
        return json(res, 201, { url: '/uploads/' + name });
      }
      if (route === '/api/products' && req.method === 'GET') return json(res, 200, { products: state.products.filter(p => p.published).map(p => ({ ...p, available: productStock(state, p.id) })) });
      if (route === '/api/products' && req.method === 'POST') { if (!admin()) return; const input = await read(req); if (!input.title || !Number.isInteger(input.price) || input.price < 0 || !input.handle) return json(res, 422, { error: 'Title, handle and price in cents are required' }); if (state.products.some(p => p.handle === input.handle)) return json(res, 409, { error: 'Handle already exists' }); const p = { id: uid('product'), kind: 'product', status: 'active', published: true, stock: 0, images: [], displayTitle: input.title.toUpperCase(), size: '', fragrance: '', description: '', instructions: '', ingredients: '', components: [], sku: null, ...input }; state.products.push(p); save(); return json(res, 201, p); }
      if (route === '/api/quote' && req.method === 'POST') {
        const input = await read(req);
        if (!liveShipping) return json(res, 200, totals(state, input.lines, input.code, input.shippingMethod));
        try { const quote = totals(state, input.lines, input.code, input.shippingMethod); const rates = await providers.rates({ settings: state.settings, products: state.products, lines: input.lines, address: input.address }); return json(res, 200, { ...quote, shipping: null, total: null, rates }); }
        catch (e) { return checkoutError(res, e, e.status || 422); }
      }
      if (route === '/api/checkout' && req.method === 'POST') {
        const input = await read(req);
        if (!live) { try { const order = placeOrder(state, input); save(); return json(res, 201, { order: publicCheckout(order) }); } catch (e) { return checkoutError(res, e); } }
        try {
          if (!liveShipping || !liveEmail) throw Error('Live checkout is not ready yet. Please try again shortly.');
          if (!input.cartId || typeof input.cartId !== 'string' || input.cartId.length > 64) throw Error('Refresh checkout and try again.');
          const email = emailAddress(input.email); const address = customerAddress(addressInput(input));
          const normalized = checkoutInput({ ...input, ...address, email });
          const scope = checkoutKey(normalized, 'live');
          return await checkoutLock(scope, async () => {
            const previous = state.orders.find(o => o.paymentProvider === 'stripe' && o.checkoutKey === scope);
            if (previous?.paymentRef) return json(res, 200, { order: publicCheckout(previous), url: previous.paymentUrl });
            const quote = totals(state, normalized.lines, normalized.code, normalized.shippingMethod);
            const rates = await providers.rates({ settings: state.settings, products: state.products, lines: normalized.lines, address });
            const rate = rates.find(r => r.id === input.rateId) || (rates.length === 1 ? rates[0] : null);
            if (!rate) return json(res, 422, { error: 'Choose an available shipping rate.', code: 'rate_required', rates });
            const shippingQuote = rateSnapshot(rate);
            if (!Number.isInteger(shippingQuote.amount) || shippingQuote.amount < 0) throw Error('The shipping quote changed. Please refresh your rates.');
            const order = placeOrder(state, normalized, { shippingQuote, paymentProvider: 'stripe' });
            order.checkoutKey = scope; order.notifications = { confirmed: { status: 'pending' } };
            save();
            try {
              const session = await providers.createPayment(order, order.id);
              if (session.amountTotal !== undefined && session.amountTotal !== order.total) throw Error('Your total changed in Stripe. Refresh checkout and try again.');
              if (!session.id || !/^https:\/\/checkout\.stripe\.com\//.test(session.url || '')) throw Error('Stripe did not return a checkout link. Please try again.');
              mutate(s => { const o = s.orders.find(o => o.id === order.id); o.paymentRef = session.id; o.paymentUrl = session.url; });
              return json(res, 201, { order: publicCheckout(order), url: session.url });
            } catch (e) {
              // No payment was started. Release the reservation so a corrected retry can create a new session.
              mutate(s => { s.orders = s.orders.filter(o => o.id !== order.id); for (const item of order.items) for (const c of item.components.length ? item.components : [{ productId: item.productId, quantity: 1 }]) { const p = s.products.find(p => p.id === c.productId); p.stock += c.quantity * item.quantity; } });
              throw e;
            }
          });
        } catch (e) { return checkoutError(res, e, e.status || 422); }
      }
      if (route === '/api/carts' && req.method === 'POST') { const input = await read(req); if (!input.id || !Array.isArray(input.lines)) return json(res, 422, { error: 'Cart id and lines required' }); const cart = { id: String(input.id).slice(0, 64), email: input.email || '', lines: input.lines, updatedAt: Date.now() }; state.carts = [...state.carts.filter(c => c.id !== cart.id), cart].slice(-100); save(); return json(res, 200, { ok: true }); }
      if (route === '/api/carts' && req.method === 'GET') { if (!admin()) return; return json(res, 200, { carts: state.carts }); }
      if (route === '/api/subscribers' && req.method === 'POST') { const { email, consent = false } = await read(req); if (!/^\S+@\S+\.\S+$/.test(email || '') || !consent) return json(res, 422, { error: 'Enter a valid email and consent to marketing.' }); if (!state.subscribers.some(s => s.email.toLowerCase() === email.trim().toLowerCase())) state.subscribers.push({ id: uid('subscriber'), email: email.trim().toLowerCase(), consent: true, createdAt: Date.now() }); save(); return json(res, 200, { ok: true }); }
      if (route === '/api/messages' && req.method === 'POST') { const { name, email, phone = '', comment } = await read(req); if (![name, email, comment].every(v => typeof v === 'string' && v.trim()) || !/^\S+@\S+\.\S+$/.test(email.trim()) || typeof phone !== 'string') return json(res, 422, { error: 'Enter your name, email and message.' }); const message = { id: uid('message'), name: name.trim().slice(0, 160), email: email.trim().slice(0, 254), phone: phone.trim().slice(0, 50), comment: comment.trim().slice(0, 5000), date: Date.now() }; state.messages = [...(state.messages || []), message].slice(-500); save(); return json(res, 201, { ok: true, message }); }
      if (route === '/api/orders' && req.method === 'POST') { if (!admin()) return; const input = await read(req); const order = placeOrder(state, input); save(); return json(res, 201, { order }); }
      if (route === '/api/order-lookup' && req.method === 'POST') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (auth.limited(ip)) return json(res, 429, { error: 'Too many lookups. Try again in 15 minutes.' });
        const { email, number } = await read(req);
        const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!normalized || normalized.length > 254 || typeof number !== 'string' && typeof number !== 'number' || String(number).trim().length > 24) return json(res, 422, { error: 'Enter the email and order number from your confirmation.' });
        const orders = state.orders.filter(o => o.email === normalized && String(o.number) === String(number).trim());
        if (!orders.length) auth.failed(ip);
        return json(res, 200, { orders: orders.map(o => ({ ...publicOrder(o), receiptToken: auth.receipt(o.id) })) });
      }
      if (route === '/api/orders' && req.method === 'GET') { if (!admin()) return; return json(res, 200, { orders: state.orders }); }
      if (route.startsWith('/api/orders/') && req.method === 'GET') {
        const id = route.split('/').at(-1); const order = state.orders.find(o => o.id === id);
        if (!order) return json(res, 404, { error: 'Order not found' });
        if (auth.enabled && auth.verified(req)) return json(res, 200, { order });
        if (!auth.receiptValid(id, req.headers['x-order-token'])) return json(res, 401, { error: 'Use your order confirmation link or look up your order.' });
        if (order.paymentProvider === 'stripe' && order.paymentStatus === 'pending') {
          if (!auth.csrfValid(req)) return json(res, 401, { error: 'Refresh your order link to check payment.' });
          await payments.reconcile(order);
        }
        return json(res, 200, { order: publicOrder(state.orders.find(o => o.id === id)) });
      }
      if (route.startsWith('/api/orders/') && req.method === 'PATCH') {
        if (!admin()) return; const input = await read(req); const id = route.split('/').at(-1);
        if (!state.orders.some(o => o.id === id)) return json(res, 404, { error: 'Order not found.' });
        try {
          if (input.refundCents !== undefined) await payments.refund(id, input.refundCents, input.restock !== false);
          if (input.tracking !== undefined) {
            const order = state.orders.find(o => o.id === id);
            if (order.paymentStatus === 'pending') return json(res, 409, { error: 'Wait for payment confirmation before fulfilling this order.' });
            fulfillOrder(state, id, String(input.tracking), String(input.carrier || 'USPS').slice(0, 60)); save();
            try { await payments.notify(id, 'shipped'); } catch (e) { console.error('Shipping email pending', e.message); }
          }
          return json(res, 200, { order: state.orders.find(o => o.id === id) });
        } catch (e) { return checkoutError(res, e, e.status || 409); }
      }
      if (route === '/api/notifications/retry' && req.method === 'POST') {
        if (!admin()) return; const { orderId, kind } = await read(req);
        if (!['confirmed', 'shipped'].includes(kind)) return json(res, 422, { error: 'Unknown email type.' });
        try { await payments.notify(orderId, kind); return json(res, 200, { order: state.orders.find(o => o.id === orderId) }); }
        catch (e) { return checkoutError(res, e, e.status || 502); }
      }
      if (route === '/api/mcp' && req.method === 'POST') { if (!admin()) return; const input = await read(req); if (input.jsonrpc !== '2.0' || typeof input.method !== 'string') return json(res, 400, { jsonrpc: '2.0', id: input.id || null, error: { code: -32600, message: 'Invalid JSON-RPC request' } }); const tools = ['list_products','get_inventory','list_orders','get_analytics','update_product','update_inventory','set_theme']; if (input.method === 'initialize') return json(res, 200, { jsonrpc: '2.0', id: input.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'forge-commerce', version: '0.1.0' } } }); if (input.method === 'notifications/initialized') { res.writeHead(202); return res.end(); } if (input.method === 'ping') return json(res, 200, { jsonrpc: '2.0', id: input.id, result: {} }); if (input.method === 'tools/list') return json(res, 200, { jsonrpc: '2.0', id: input.id, result: { tools: tools.map(name => ({ name, description: 'Forge Forge ' + name.replaceAll('_', ' '), inputSchema: { type: 'object', properties: {} } })) } }); if (input.method !== 'tools/call') return json(res, 200, { jsonrpc: '2.0', id: input.id, error: { code: -32601, message: 'Method not found' } }); const name = input.params?.name; const args = input.params?.arguments || {}; const result = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] }); let value; if (name === 'list_products') value = state.products.filter(p => p.published).map(p => ({ id: p.id, title: p.title, price: p.price, available: productStock(state, p.id) })); else if (name === 'get_inventory') value = state.products.map(p => ({ id: p.id, title: p.title, stock: productStock(state, p.id), components: p.components })); else if (name === 'list_orders') value = state.orders.map(o => ({ id: o.id, number: o.number, status: o.status, total: o.total })); else if (name === 'get_analytics') value = { orders: state.orders.length, revenue: state.orders.reduce((s,o)=>s+o.total,0), customers: state.customers.length }; else if (name === 'update_product' && state.products.some(p => p.id === args.id)) { const p = state.products.find(p => p.id === args.id); if (args.title !== undefined) p.title = String(args.title); if (args.description !== undefined) p.description = String(args.description); if (args.price !== undefined && Number.isInteger(args.price) && args.price >= 0) p.price = args.price; value = p; } else if (name === 'update_inventory' && state.products.some(p => p.id === args.id && p.kind !== 'bundle') && Number.isInteger(args.stock) && args.stock >= 0) { state.products.find(p => p.id === args.id).stock = args.stock; value = { id: args.id, stock: args.stock }; } else if (name === 'set_theme' && typeof args.headline === 'string') { state.settings.heroHeadline = args.headline; value = { headline: state.settings.heroHeadline }; } else return json(res, 200, { jsonrpc: '2.0', id: input.id, error: { code: -32602, message: 'Unknown tool or invalid arguments' } }); save(); return json(res, 200, { jsonrpc: '2.0', id: input.id, result: result(value) }); }
      if (route.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
      const folder = fs.existsSync(path.join(dist, 'index.html')) ? dist : path.join(root, 'public');
      let target = path.resolve(folder, '.' + decodeURIComponent(route));
      const upload = route.startsWith('/uploads/') && /^\/uploads\/logo-[a-z0-9]+\.(png|jpg|webp)$/.test(route);
      if (upload) target = path.join(dataDir, route);
      const allowedFolder = upload ? path.resolve(dataDir) : folder;
      if (!target.startsWith(allowedFolder + path.sep) && target !== allowedFolder) return json(res, 403, { error: 'Forbidden' });
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
      if (!fs.existsSync(target)) { if (fs.existsSync(path.join(dist, 'index.html'))) target = path.join(dist, 'index.html'); else return json(res, 404, { error: 'Not found' }); }
      const stat = fs.statSync(target);
      res.writeHead(200, { 'Content-Type': types[path.extname(target)] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': target.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache', ...(path.basename(target) === 'sw.js' ? { 'Service-Worker-Allowed': '/' } : {}) });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(target).pipe(res);
    } catch (e) { json(res, 400, { error: e.message }); }
  });
  server.listen(port, host, () => console.log(`Forge Commerce · ${state.settings.storeName} at http://${host}:${port} · Admin: /admin`));
  const shutdown = () => { server.close(() => process.exit(0)); server.closeIdleConnections(); };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) createServer();
