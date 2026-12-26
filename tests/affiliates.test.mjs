import test from 'node:test';
import assert from 'node:assert/strict';
import { seed, placeOrder, removeAffiliate } from '../src/engine.js';
import { inviteAffiliate, setAffiliateStatus, recordPayout, setPayoutStatus, affiliateSummary, affiliateInviteEmail, normalizeAffiliates } from '../src/affiliates.js';
import { createPayments } from '../src/payments.js';
import { createProviders } from '../src/providers.js';

const response = data => ({ ok: true, status: 200, text: async () => JSON.stringify(data) });
const fixture = () => {
  const state = seed(); normalizeAffiliates(state);
  const calls = [];
  const providers = createProviders({ RESEND_API_KEY: 're_fixture' }, async (url, options) => { calls.push({ url, body: JSON.parse(options.body), key: options.headers['Idempotency-Key'] }); return response({ id: 'email_1' }); });
  const payments = createPayments({ getState: () => state, mutate: fn => fn(state), providers, auth: {}, publicOrder: o => o });
  return { state, calls, providers, payments };
};
const invite = (state, input = {}) => inviteAffiliate(state, { name: 'Maya Reviewer', email: 'Maya@Example.com', code: 'maya15', customerShare: 15, commission: 20, ...input });
const order = (state, code = 'MAYA15') => placeOrder(state, { email: 'buyer@example.com', name: 'Alex Buyer', address1: '12 Example Lane', city: 'Monroe', region: 'ct', zip: '06468', lines: [{ productId: 'forge-spray', quantity: 1 }], code }, { paymentProvider: 'stripe', shippingQuote: { amount: 633 } });
const paid = (order, state) => ({ id: 'cs_1', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_total: order.total, metadata: { order_id: order.id }, client_reference_id: order.id, payment_intent: 'pi_1' });

test('invitation creates a unique code and sends an escaped Resend message with an idempotency key', async () => {
  const { state, calls, payments } = fixture();
  const a = invite(state, { name: 'Maya <Reviewer>' });
  assert.equal(a.code, 'MAYA15'); assert.equal(a.status, 'invited'); assert.equal(state.discounts.find(d => d.code === a.code).active, true);
  assert.throws(() => invite(state, { email: 'other@example.com' }), /already in use/);
  assert.throws(() => invite(state, { code: 'NEW', email: 'maya@example.com' }), /already has/);
  assert.throws(() => invite(state, { code: 'NEW', email: 'new@example.com', commission: 0 }), /between 0 and 100/);
  const origin = 'https://forgehaircare.store';
  const message = affiliateInviteEmail({ affiliate: a, state, origin, replyTo: 'reply@example.com' });
  assert.match(message.html, /Maya &lt;Reviewer&gt;/); assert.match(message.text, /https:\/\/forgehaircare\.store\/\?ref=MAYA15/);
  await payments.inviteAffiliate(a, message); await payments.inviteAffiliate(a, message);
  assert.equal(calls.length, 1); assert.equal(calls[0].key, 'forge-affiliate-invite-' + a.id); assert.deepEqual(calls[0].body.to, ['maya@example.com']); assert.equal(a.invite.status, 'sent');
});

test('paid orders accrue commission once; pending checkouts do not; pause disables the code', async () => {
  const { state, payments } = fixture(); const a = invite(state); const o = order(state);
  assert.equal(a.commissionCents, 0); assert.equal(a.orders, 0);
  await payments.confirm(o.id, paid(o, state)); await payments.confirm(o.id, paid(o, state));
  assert.equal(a.orders, 1); assert.equal(a.commissionCents, Math.round(o.subtotal * .2)); assert.equal(affiliateSummary(state, a).due, a.commissionCents);
  setAffiliateStatus(state, a.id, 'paused'); assert.equal(state.discounts.find(d => d.code === a.code).active, false);
  assert.throws(() => order(state), /not valid/);
  setAffiliateStatus(state, a.id, 'active'); assert.equal(state.discounts.find(d => d.code === a.code).active, true);
});

test('payout ledger tracks manual payouts, prevents overpaying, and retries failed sends', async () => {
  const { state, payments } = fixture(); const a = invite(state, { customerShare: 1 }); const o = order(state); await payments.confirm(o.id, paid(o, state));
  assert.throws(() => recordPayout(state, { affiliateId: a.id, amount: '0' }), /up to/);
  assert.throws(() => recordPayout(state, { affiliateId: a.id, amount: '1000' }), /up to/);
  const p = recordPayout(state, { affiliateId: a.id, amount: '1.00', method: 'PayPal', reference: 'TX123' });
  assert.equal(p.status, 'paid'); assert.equal(affiliateSummary(state, a).due, a.commissionCents - 100);
  assert.throws(() => recordPayout(state, { affiliateId: a.id, amount: String(a.commissionCents / 100) }), /up to/);
  setPayoutStatus(state, p.id, 'failed'); assert.equal(affiliateSummary(state, a).due, a.commissionCents - 100);
  let fail = true;
  const work = async () => { if (fail) { fail = false; throw Error('Payout service unavailable'); } return { id: 'tr_1', status: 'pending' }; };
  await assert.rejects(payments.payout(p.id, work), /unavailable/); assert.equal(p.status, 'failed');
  await payments.payout(p.id, work); assert.equal(p.status, 'processing'); assert.equal(p.reference, 'tr_1');
  await payments.payout(p.id, work); assert.equal(p.status, 'processing');
  setPayoutStatus(state, p.id, 'paid'); await payments.payout(p.id, work); assert.equal(p.status, 'paid');
});

test('legacy affiliates inherit invite status and missing ledgers are normalized', () => {
  const state = { affiliates: [{ id: 'legacy', status: 'pending_verification', code: 'LEGACY' }] }; normalizeAffiliates(state);
  assert.equal(state.affiliates[0].status, 'invited'); assert.ok(state.payouts.length === 0); assert.ok(state.affiliates[0].invitedAt);
});

test('removing an affiliate keeps other codes and refuses affiliates with payouts', () => {
  const { state } = fixture(); const a = invite(state, { code: 'old10' }); const b = invite(state, { code: 'maya15', email: 'other@example.com' });
  removeAffiliate(state, a.id); assert.deepEqual(state.affiliates.map(x => x.id), [b.id]); assert.deepEqual(state.discounts.map(x => x.code), ['MAYA15']);
  state.payouts.push({ id: 'payout_old', affiliateId: b.id, amountCents: 100, status: 'paid' }); assert.throws(() => removeAffiliate(state, b.id), /orders or payouts/); assert.equal(state.affiliates.length, 1);
});

test('paid affiliate orders transfer commission once, retry failures, and leave unconnected affiliates due', async () => {
  const state = seed(); normalizeAffiliates(state);
  const a = invite(state, { commission: 20 });
  const calls = [];
  let fail = false;
  const providers = {
    stripe: true,
    send: async () => 'email_1',
    retrievePayment: async () => ({ id: 'cs_1', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_total: state.orders[0].total, metadata: { order_id: state.orders[0].id }, client_reference_id: state.orders[0].id, payment_intent: { id: 'pi_1', latest_charge: { id: 'ch_1' } } }),
    createConnectTransfer: async input => { calls.push(input); if (fail) { fail = false; throw Error('Stripe temporarily unavailable'); } return { id: 'tr_1' }; },
  };
  const payments = createPayments({ getState: () => state, mutate: fn => fn(state), providers, auth: {}, publicOrder: o => o });
  const o = order(state);
  const session = { ...paid(o, state), payment_intent: { id: 'pi_1', latest_charge: { id: 'ch_1' } } };
  const commission = Math.round(o.subtotal * a.commission / 100);
  assert.ok(commission > 0);
  await payments.confirm(o.id, session);
  assert.equal(calls.length, 0); assert.equal(affiliateSummary(state, a).due, commission);
  a.stripeAccountId = 'acct_affiliate';
  fail = true;
  await payments.confirm(o.id, session);
  assert.equal(calls.length, 1); assert.equal(calls[0].amountCents, commission); assert.equal(calls[0].chargeId, 'ch_1');
  assert.equal(state.payouts[0].status, 'failed'); assert.equal(affiliateSummary(state, a).due, 0);
  await payments.confirm(o.id, session);
  await payments.confirm(o.id, session);
  assert.equal(calls.length, 2); assert.equal(state.payouts.length, 1); assert.equal(state.payouts[0].status, 'paid'); assert.equal(state.payouts[0].reference, 'tr_1');
  assert.equal(affiliateSummary(state, a).paid, commission); assert.equal(affiliateSummary(state, a).due, 0);
  assert.equal(a.orders, 1); assert.equal(a.commissionCents, commission);
});
