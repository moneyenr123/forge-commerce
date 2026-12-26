import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { seed, placeOrder, metrics, productStock } from '../src/engine.js';
import { createProviders } from '../src/providers.js';
import { createPayments } from '../src/payments.js';
import { publicOrder } from '../src/public.js';
import { addressInput, parcelFor, customerAddress, emailAddress, shippingLabel, usState } from '../src/commerce.js';

const env = { STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture', EASYPOST_API_KEY: 'EZAK_fixture', RESEND_API_KEY: 're_fixture', FORGE_PUBLIC_URL: 'https://shop.example' };
const address = { name: 'Alex Example', address1: '12 Example Lane', city: 'Monroe', region: 'ct', zip: '06468' };
const orderInput = { email: 'alex@example.com', ...address, lines: [{ productId: 'forge-spray', quantity: 1 }] };
function response(data, status = 200) { return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) }; }
function fixture() {
  const state = seed(); state.settings.integrations.stripe = true;
  const calls = []; let emailFails = false;
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: options.body instanceof URLSearchParams ? Object.fromEntries(options.body) : JSON.parse(options.body || '{}') });
    if (url.endsWith('/v2/shipments')) return response({ id: 'shp_1', rates: [{ id: 'rate_1', carrier: 'USPS', service: 'GroundAdvantage', rate: '6.33', delivery_days: 2, delivery_date: '2026-12-28' }, { id: 'rate_2', carrier: 'UPS', service: 'Ground', rate: '3.00' }] }, 201);
    if (url.endsWith('/v1/tax_rates')) return response({ id: 'txr_1' });
    if (url.endsWith('/v1/checkout/sessions')) return response({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1', amount_total: Number(options.body.get('line_items[0][price_data][unit_amount]')) + 633 + Number(options.body.get('line_items[1][price_data][unit_amount]') || 0) - Number(options.body.get('discounts[0][coupon][amount_off]') || 0) });
    if (url.includes('/v1/checkout/sessions/')) { const order = state.orders.find(o => o.paymentProvider === 'stripe'); return response({ id: 'cs_test_1', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_total: order.total, client_reference_id: order.id, metadata: { order_id: order.id }, payment_intent: { id: 'pi_test_1' } }); }
    if (url.endsWith('/v1/refunds')) return response({ id: 're_test_' + (calls.filter(c => c.url.endsWith('/v1/refunds')).length), status: 'succeeded' });
    if (url.endsWith('/emails')) { if (emailFails) return response({ error: { message: 'temporary' } }, 503); return response({ id: 'email_1' }); }
    throw Error('Unexpected provider URL ' + url);
  };
  const providers = createProviders(env, fetchImpl);
  const mutate = fn => fn(state);
  const payments = createPayments({ getState: () => state, mutate, providers, auth: { receipt: id => 'receipt_' + id }, publicOrder });
  return { state, calls, providers, payments, failEmail: () => { emailFails = true; }, passEmail: () => { emailFails = false; } };
}
const signature = (raw, timestamp = Math.floor(Date.now() / 1000)) => `t=${timestamp},v1=${createHmac('sha256', env.STRIPE_WEBHOOK_SECRET).update(timestamp + '.' + raw).digest('hex')}`;

test('EasyPost quotes only USPS Ground Advantage and uses estimated parcel weights', async () => {
  const { state, calls, providers } = fixture(); state.settings.parcel.weightOz = 7;
  const rates = await providers.rates({ settings: state.settings, products: state.products, lines: [{ productId: 'forge-spray', quantity: 2 }], address });
  assert.equal(rates.length, 1); assert.equal(rates[0].amount, 633); assert.equal(rates[0].deliveryDays, 2);
  assert.equal(calls[0].body.shipment.parcel.weight, 14); assert.equal(calls[0].body.shipment.parcel.weight_oz, 14); assert.equal(calls[0].body.shipment.to_address.state, 'CT');
  assert.equal(parcelFor(state, [{ productId: 'forge-routine-3', quantity: 2 }]).weight_oz, 42);
  assert.equal(shippingLabel(rates[0]), 'USPS Ground Advantage · 2 business days est.');
  assert.equal(customerAddress({ ...address, region: 'California' }).region, 'CA');
  assert.equal(customerAddress({ ...address, region: ' Connecticut ' }).region, 'CT');
  assert.equal(customerAddress({ ...address, zip: '06468 1234' }).zip, '06468-1234');
  assert.throws(() => usState('Canada'), /U.S. state/);
  assert.throws(() => customerAddress({ ...address, zip: '0646' }), /ZIP code/);
  assert.equal(emailAddress(' Alex@Example.COM '), 'alex@example.com');
  assert.throws(() => emailAddress('invalid'));
});

test('payment accepts the normalized shipping address returned by the quote', async () => {
  const { state, calls, providers } = fixture();
  const quoted = customerAddress({ ...address, region: 'Connecticut', zip: '06468 1234' });
  assert.equal(quoted.name, 'Alex Example');
  const rates = await providers.rates({ settings: state.settings, products: state.products, lines: orderInput.lines, address: quoted });
  assert.equal(rates[0].amount, 633);
  assert.equal(calls.find(c => c.url.endsWith('/shipments')).body.shipment.to_address.name, 'Alex Example');
  assert.equal(calls.find(c => c.url.endsWith('/shipments')).body.shipment.to_address.street1, '12 Example Lane');
  const order = placeOrder(state, { ...orderInput, ...quoted }, { paymentProvider: 'stripe', shippingQuote: { id: 'rate_1', carrier: 'USPS', service: 'USPS Ground Advantage', amount: 633, deliveryDays: 2 } });
  assert.equal(order.address.address1, '12 Example Lane');
  assert.equal(order.address.region, 'CT');
  assert.equal(order.address.zip, '06468-1234');
  assert.equal(order.name, 'Alex Example');
  assert.equal(order.total, 1732);
  assert.equal(addressInput(quoted).address1, '12 Example Lane');
  const session = await providers.createPayment(order, order.id);
  assert.equal(session.amountTotal, 1732);
  assert.equal(calls.find(c => c.url.endsWith('/checkout/sessions')).body['shipping_options[0][shipping_rate_data][fixed_amount][amount]'], '633');
});

test('Stripe session prices the exact order snapshot, including tax, and uses idempotency', async () => {
  const { state, calls, providers } = fixture(); state.settings.taxRate = 6.35;
  const order = placeOrder(state, orderInput, { paymentProvider: 'stripe', shippingQuote: { id: 'rate_1', carrier: 'USPS', service: 'USPS Ground Advantage', amount: 633, deliveryDays: 2 } });
  order.receiptToken = 'receipt_1';
  assert.equal(order.total, 1802); assert.equal(metrics(state).orders, 0); assert.equal(state.customers[0].orders, 0);
  const session = await providers.createPayment(order, order.id);
  assert.equal(session.amountTotal, 1802); assert.equal(order.total, 1802);
  const stripeCall = calls.find(c => c.url.endsWith('/checkout/sessions'));
  assert.equal(stripeCall.options.headers['Idempotency-Key'], 'forge-session-' + order.id);
  assert.equal(stripeCall.body['line_items[0][price_data][unit_amount]'], '1099');
  assert.equal(stripeCall.body['line_items[1][price_data][unit_amount]'], '70');
  assert.equal(stripeCall.body['shipping_options[0][shipping_rate_data][fixed_amount][amount]'], '633');
  assert.equal(stripeCall.body['shipping_options[0][shipping_rate_data][delivery_estimate][maximum][value]'], '2');
  assert.equal(stripeCall.body['line_items[1][tax_rates][0]'], 'txr_1');
  assert.equal(stripeCall.body.success_url, `https://shop.example/order/${order.id}?paid=1#receipt_1`);
});

test('signed webhook confirms once, reconciles payment, and retries email without double charging', async () => {
  const { state, calls, providers, payments, failEmail, passEmail } = fixture();
  const order = placeOrder(state, orderInput, { paymentProvider: 'stripe', shippingQuote: { id: 'rate_1', carrier: 'USPS', service: 'USPS Ground Advantage', amount: 633, deliveryDays: 2 } });
  order.receiptToken = 'receipt_1'; order.paymentRef = 'cs_test_1'; order.stripeCheckoutSessionId = 'cs_test_1';
  const session = await providers.retrievePayment('cs_test_1');
  const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: session } });
  assert.equal((await payments.webhook(raw, 't=1,v1=bad')).status, 400);
  assert.equal((await payments.webhook(raw, signature(raw, 1))).status, 400);
  failEmail();
  assert.equal((await payments.webhook(raw, signature(raw))).status, 200);
  assert.equal(order.paymentStatus, 'paid'); assert.equal(order.paymentIntentId, 'pi_test_1'); assert.equal(state.customers[0].orders, 1); assert.equal(state.discounts.length, 0);
  assert.equal(order.notifications.confirmed.status, 'failed'); assert.equal(calls.filter(c => c.url.endsWith('/emails')).length, 1);
  passEmail(); await payments.webhook(raw, signature(raw));
  assert.equal(state.customers[0].orders, 1); assert.equal(state.discounts.length, 0);
  assert.equal(calls.filter(c => c.url.endsWith('/emails')).length, 2);
  assert.equal(order.notifications.confirmed.status, 'sent'); assert.equal(metrics(state).sales, order.total);
});

test('refunds are idempotent, restock once, and delayed payment never reopens a refund', async () => {
  const { state, providers, payments } = fixture();
  const order = placeOrder(state, orderInput, { paymentProvider: 'stripe', shippingQuote: { id: 'rate_1', carrier: 'USPS', service: 'USPS Ground Advantage', amount: 633 } });
  order.paymentRef = 'cs_test_1'; order.stripeCheckoutSessionId = 'cs_test_1'; const stock = productStock(state, 'forge-spray');
  const session = await providers.retrievePayment('cs_test_1');
  await payments.confirm(order.id, session);
  assert.equal(order.paymentIntentId, 'pi_test_1'); assert.equal(order.paymentStatus, 'paid');
  await payments.refund(order.id, 1000, true); assert.equal(order.paymentStatus, 'partially_refunded'); assert.equal(productStock(state, 'forge-spray'), stock);
  await payments.refund(order.id, order.total - 1000, true); assert.equal(order.paymentStatus, 'refunded'); assert.equal(order.status, 'refunded'); assert.equal(productStock(state, 'forge-spray'), stock + 1);
  const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: session } }); await payments.webhook(raw, signature(raw));
  assert.equal(order.paymentStatus, 'refunded'); assert.equal(state.customers[0].orders, 1);
  const refundEvent = JSON.stringify({ type: 'charge.refunded', data: { object: { payment_intent: 'pi_test_1', refunds: { data: [{ id: 're_test_1', status: 'succeeded', currency: 'usd', amount: order.total }] } } } });
  await payments.webhook(refundEvent, signature(refundEvent));
  assert.equal(order.refunds.length, 2); assert.equal(productStock(state, 'forge-spray'), stock + 1);
});

test('fulfillment email is sent only after payment and can be retried', async () => {
  const { state, calls, payments } = fixture();
  const order = placeOrder(state, orderInput, { paymentProvider: 'stripe', shippingQuote: { id: 'rate_1', carrier: 'USPS', service: 'USPS Ground Advantage', amount: 633 } });
  order.paymentRef = 'cs_test_1'; order.stripeCheckoutSessionId = 'cs_test_1'; await payments.notify(order.id, 'confirmed'); assert.equal(calls.filter(c => c.url.endsWith('/emails')).length, 0);
  await payments.confirm(order.id, { id: 'cs_test_1', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_total: order.total, client_reference_id: order.id, metadata: { order_id: order.id }, payment_intent: 'pi_test_1' });
  order.fulfillments.push({ tracking: '9400100000000000000000', carrier: 'USPS' });
  await payments.notify(order.id, 'shipped'); await payments.notify(order.id, 'shipped');
  const emails = calls.filter(c => c.url.endsWith('/emails')); assert.equal(emails.length, 2); assert.equal(emails[1].options.headers['Idempotency-Key'], 'forge-shipped-' + order.id); assert.match(emails[1].body.html, /9400100000000000000000/);
});

test('email content escapes customer input and only links to HTTPS tracking URLs', async () => {
  const { state, calls, providers } = fixture();
  const order = placeOrder(state, { ...orderInput, name: '<img src=x onerror=alert(1)>', address2: 'Apt "B" & C' }, { paymentProvider: 'stripe', shippingQuote: { id: 'rate_1', carrier: 'USPS', service: 'USPS Ground Advantage', amount: 633 } });
  order.receiptToken = 'receipt_1';
  order.items[0].title = '<script>alert(1)</script>';
  order.fulfillments.push({ tracking: '<b>94001</b>', carrier: 'USPS', trackingUrl: 'javascript:alert(1)' });
  await providers.send(order, 'shipped', 'test-email');
  const body = calls.at(-1).body;
  assert.match(body.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(body.html, /Apt &quot;B&quot; &amp; C/);
  assert.match(body.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(body.html, /&lt;b&gt;94001&lt;\/b&gt;/);
  assert.doesNotMatch(body.html, /<img src=x|<script>|javascript:/);
  assert.match(body.html, /https:\/\/shop\.example\/order\//);
  order.fulfillments[0].trackingUrl = 'https://tools.usps.com/go/TrackConfirmAction?tLabels=94001&x="';
  await providers.send(order, 'shipped', 'test-email');
  assert.match(calls.at(-1).body.html, /href="https:\/\/tools\.usps\.com\/go\/TrackConfirmAction\?tLabels=94001&amp;x=&quot;"/);
});

test('Stripe Connect creates recipient accounts, onboarding links, and transfers tied to the paid charge', async () => {
  const calls = [];
  const providers = createProviders({ STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture' }, async (url, options) => {
    calls.push({ url, options, body: options.body instanceof URLSearchParams ? Object.fromEntries(options.body) : JSON.parse(options.body || '{}') });
    if (url.endsWith('/v2/core/accounts')) return response({ id: 'acct_affiliate', configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { status: 'pending' } } } } } });
    if (url.includes('/v2/core/accounts/acct_affiliate?')) return response({ id: 'acct_affiliate', configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { status: 'active' } } } } } });
    if (url.endsWith('/v2/core/account_links')) return response({ url: 'https://connect.stripe.com/setup/e/acct_affiliate/abc' });
    if (url.endsWith('/v1/transfers')) return response({ id: 'tr_affiliate' });
    throw Error('Unexpected provider URL ' + url);
  });
  const affiliate = { id: 'affiliate_1', name: 'Maya Reviewer', email: 'maya@example.com', payoutEmail: 'maya@example.com', code: 'MAYA15', stripeAccountId: 'acct_affiliate' };
  const account = await providers.createConnectAccount(affiliate);
  assert.equal(account.id, 'acct_affiliate');
  const create = calls[0];
  assert.equal(create.options.headers['Idempotency-Key'], 'forge-connect-account-affiliate_1');
  assert.equal(create.body.dashboard, 'express');
  assert.equal(create.body.defaults.responsibilities.fees_collector, 'application');
  assert.equal(create.body.defaults.responsibilities.losses_collector, 'application');
  assert.equal('requirements_collector' in create.body.defaults.responsibilities, false);
  assert.equal(create.body.configuration.recipient.capabilities.stripe_balance.stripe_transfers.requested, true);
  const link = await providers.createConnectOnboardingLink('acct_affiliate', 'https://shop.example/return', 'https://shop.example/refresh');
  assert.match(link.url, /^https:\/\/connect\.stripe\.com/);
  const linkCall = calls[1];
  assert.equal(linkCall.body.use_case.type, 'account_onboarding');
  assert.equal(linkCall.body.use_case.account_onboarding.return_url, 'https://shop.example/return');
  assert.equal(linkCall.body.use_case.account_onboarding.refresh_url, 'https://shop.example/refresh');
  const transfer = await providers.createConnectTransfer({ affiliate, order: { id: 'order_1' }, amountCents: 220, chargeId: 'ch_1', idempotency: 'forge-affiliate-transfer-order_1' });
  assert.equal(transfer.id, 'tr_affiliate');
  const transferCall = calls[2];
  assert.equal(transferCall.options.headers['Idempotency-Key'], 'forge-affiliate-transfer-order_1');
  assert.equal(transferCall.body.amount, '220');
  assert.equal(transferCall.body.destination, 'acct_affiliate');
  assert.equal(transferCall.body.source_transaction, 'ch_1');
  assert.equal(transferCall.body.transfer_group, 'forge_order_order_1');
});

test('Stripe Connect reports when the platform has not enabled recipient accounts', async () => {
  const providers = createProviders({ STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture' }, async () => response({ id: 'acct_plain', configuration: null }));
  await assert.rejects(providers.createConnectAccount({ id: 'affiliate_1', name: 'Maya', email: 'maya@example.com', code: 'MAYA15' }), error => error.code === 'stripe_connect_not_enabled' && /Stripe Connect is not enabled/.test(error.message));
});
