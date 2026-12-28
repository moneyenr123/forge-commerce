// Live provider adapters. No card data reaches this server; Stripe hosts the payment form.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { addressInput, parcelFor, shippingAddress, shippingLabel, rateSnapshot, DEFAULT_PARCEL, emailAddress } from './commerce.js';
import { venmoDueEmail } from './affiliates.js';

export class ProviderError extends Error {
  constructor(message, status = 502, code = 'provider_error') { super(message); this.status = status; this.code = code; }
}
export function createProviders(env = process.env, fetchImpl = fetch) {
  const stripeKey = env.STRIPE_SECRET_KEY || '';
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET || '';
  const postKey = env.EASYPOST_API_KEY || '';
  const resendKey = env.RESEND_API_KEY || '';
  const origin = (env.FORGE_PUBLIC_URL || 'https://forgehaircare.store').replace(/\/$/, '');
  const from = env.FORGE_EMAIL_FROM || "FORGE <orders@forgehaircare.store>";
  const replyTo = env.FORGE_REPLY_TO || 'Forgehaircare@gmail.com';
  const owner = emailAddress(env.FORGE_OWNER_EMAIL || replyTo);
  const stripe = Boolean(stripeKey && webhookSecret);
  const shipping = Boolean(postKey);
  const email = Boolean(resendKey);
  async function call(url, options, provider) {
    let response;
    try { response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(15000) }); }
    catch (e) { throw new ProviderError(`${provider} could not be reached. Please try again.`, 503, 'provider_unavailable'); }
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = {}; }
    if (!response.ok) {
      // Only log provider error metadata, never request headers, payment details or addresses.
      console.error(provider + ' error', response.status, data.error?.code || data.error?.type || data.error || '');
      const detail = data.error?.message || data.error || '';
      const userMessage = provider === 'EasyPost' && response.status >= 400 && response.status < 500 && /address|zip|city|state|street|verify/i.test(detail) ? 'Check the shipping address and try again.' : `${provider} is temporarily unavailable. Please try again shortly.`;
      throw new ProviderError(userMessage, [400, 422].includes(response.status) ? 422 : 502, 'provider_error');
    }
    return data;
  }
  async function rates(input) {
    if (!shipping) throw new ProviderError('Shipping quotes are not configured yet.', 503, 'shipping_unconfigured');
    const settings = input.settings;
    const defaults = { ...DEFAULT_PARCEL, ...settings.parcel };
    const shipment = await call('https://api.easypost.com/v2/shipments', { method: 'POST', headers: { Authorization: 'Bearer ' + postKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ shipment: { to_address: shippingAddress(addressInput(input.address)), from_address: { name: settings.storeName, street1: defaults.street1, ...(defaults.street2 ? { street2: defaults.street2 } : {}), city: defaults.city, state: defaults.state, zip: defaults.zip, country: 'US' }, parcel: parcelFor({ settings, products: input.products || [] }, input.lines) } }) }, 'EasyPost');
    const quotes = (shipment.rates || []).filter(r => /^USPS$/i.test(r.carrier) && /^Ground ?Advantage$/i.test(r.service) && Number.isFinite(Number(r.rate)) && Number(r.rate) > 0).map(r => ({ ...rateSnapshot({ id: r.id, carrier: 'USPS', service: 'USPS Ground Advantage', amount: Math.round(Number(r.rate) * 100), deliveryDays: r.delivery_days, deliveryDate: r.delivery_date }), shipmentId: shipment.id }));
    if (!quotes.length) throw new ProviderError('No USPS Ground Advantage rate is available for this address. Please contact FORGE for help.', 422, 'no_rates');
    return quotes.sort((a, b) => a.amount - b.amount);
  }
  async function createPayment(order, sessionId) {
    const params = new URLSearchParams({ mode: 'payment', customer_email: order.email, client_reference_id: order.id, success_url: `${origin}/order/${order.id}?paid=1#${order.receiptToken}`, cancel_url: `${origin}/checkout?payment=cancelled`, locale: 'en', 'payment_method_types[0]': 'card', 'metadata[order_id]': order.id, 'metadata[order_number]': String(order.number), 'payment_intent_data[metadata][order_id]': order.id, 'payment_intent_data[description]': `${order.settings.storeName} · Order #${order.number}`, 'shipping_address_collection[allowed_countries][0]': 'US', 'shipping_options[0][shipping_rate_data][type]': 'fixed_amount', 'shipping_options[0][shipping_rate_data][display_name]': shippingLabel({ ...order.shippingQuote, deliveryDays: order.shippingQuote.deliveryDays }), 'shipping_options[0][shipping_rate_data][fixed_amount][amount]': String(order.shipping), 'shipping_options[0][shipping_rate_data][fixed_amount][currency]': 'usd', 'shipping_options[0][shipping_rate_data][delivery_estimate][minimum][unit]': 'business_day', 'shipping_options[0][shipping_rate_data][delivery_estimate][minimum][value]': '1', 'shipping_options[0][shipping_rate_data][delivery_estimate][maximum][unit]': 'business_day', 'shipping_options[0][shipping_rate_data][delivery_estimate][maximum][value]': '7' });
    if (order.shippingQuote.deliveryDays) { params.set('shipping_options[0][shipping_rate_data][delivery_estimate][minimum][value]', String(order.shippingQuote.deliveryDays)); params.set('shipping_options[0][shipping_rate_data][delivery_estimate][maximum][value]', String(order.shippingQuote.deliveryDays)); }
    order.items.forEach((item, i) => {
      const label = item.title + (item.components.length ? ' — ' + item.components.map(c => `${order.settings.products.find(p => p.id === c.productId)?.title || c.productId} × ${c.quantity}`).join(', ') : '');
      params.set(`line_items[${i}][quantity]`, String(item.quantity));
      params.set(`line_items[${i}][price_data][currency]`, 'usd');
      params.set(`line_items[${i}][price_data][unit_amount]`, String(item.unitCents));
      params.set(`line_items[${i}][price_data][product_data][name]`, label);
    });
    if (order.discount > 0) {
      const name = `Discount · ${order.code}`;
      params.set('discounts[0][coupon][amount_off]', String(order.discount));
      params.set('discounts[0][coupon][currency]', 'usd');
      params.set('discounts[0][coupon][duration]', 'once');
      params.set('discounts[0][coupon][name]', name);
    }
    if (order.tax > 0) {
      const rate = await call('https://api.stripe.com/v1/tax_rates', { method: 'POST', headers: { Authorization: 'Bearer ' + stripeKey, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ display_name: 'Sales tax', inclusive: 'false', percentage: String(order.tax / (order.total - order.tax) * 100), country: 'US', description: 'FORGE order tax' }) }, 'Stripe');
      params.set('line_items[' + order.items.length + '][quantity]', '1');
      params.set('line_items[' + order.items.length + '][tax_rates][0]', rate.id);
      params.set('line_items[' + order.items.length + '][price_data][currency]', 'usd');
      params.set('line_items[' + order.items.length + '][price_data][unit_amount]', String(order.tax));
      params.set('line_items[' + order.items.length + '][price_data][product_data][name]', 'Sales tax');
    }
    const session = await call('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { Authorization: 'Bearer ' + stripeKey, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': 'forge-session-' + sessionId }, body: params }, 'Stripe');
    if (!session.url || !session.id) throw new ProviderError('Stripe did not return a checkout link.', 502);
    return { id: session.id, url: session.url, amountTotal: session.amount_total };
  }
  async function retrievePayment(id) {
    return call('https://api.stripe.com/v1/checkout/sessions/' + encodeURIComponent(id) + '?expand[]=payment_intent&expand[]=payment_intent.latest_charge', { headers: { Authorization: 'Bearer ' + stripeKey } }, 'Stripe');
  }
  function verifyWebhook(body, signature) {
    if (!webhookSecret) throw new ProviderError('Webhook is not configured.', 503, 'webhook_unconfigured');
    const parts = String(signature || '').split(',').map(s => s.split('='));
    const timestamp = parts.find(p => p[0] === 't')?.[1];
    const signatures = parts.filter(p => p[0] === 'v1').map(p => p[1]);
    if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 || !signatures.length) return false;
    const expected = createHmac('sha256', webhookSecret).update(timestamp + '.' + body).digest('hex');
    return signatures.some(s => s.length === expected.length && timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
  }
  async function refund(order, amount, idempotency) {
    const payment = order.paymentIntentId || String(order.paymentRef || '').replace(/^pi_/, '');
    if (!/^pi_[A-Za-z0-9_]+$/.test(payment)) throw new ProviderError('This order has no Stripe PaymentIntent to refund.', 409);
    const data = await call('https://api.stripe.com/v1/refunds', { method: 'POST', headers: { Authorization: 'Bearer ' + stripeKey, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': idempotency }, body: new URLSearchParams({ payment_intent: payment, amount: String(amount), reason: 'requested_by_customer', 'metadata[order_id]': order.id }) }, 'Stripe');
    if (!['pending', 'succeeded'].includes(data.status)) throw new ProviderError('Stripe did not confirm the refund. Please check Stripe before trying again.', 502);
    return data;
  }
  const stripeHeaders = (idempotency, extra = {}) => ({ Authorization: 'Bearer ' + stripeKey, ...(idempotency ? { 'Idempotency-Key': idempotency } : {}), ...extra });
  async function createConnectAccount(affiliate) {
    if (!stripeKey) throw new ProviderError('Stripe is not configured yet.', 503, 'stripe_unconfigured');
    const data = await call('https://api.stripe.com/v2/core/accounts', { method: 'POST', headers: stripeHeaders(`forge-connect-account-${affiliate.id}`, { 'Content-Type': 'application/json', 'Stripe-Version': '2026-12-16.endive' }), body: JSON.stringify({
      contact_email: affiliate.payoutEmail || affiliate.email,
      display_name: affiliate.name,
      dashboard: 'express',
      defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'application' } },
      configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
      metadata: { forge_affiliate_id: affiliate.id, forge_affiliate_code: affiliate.code },
      include: ['configuration.recipient', 'requirements', 'defaults'],
    }) }, 'Stripe');
    if (!/^acct_[A-Za-z0-9_]+$/.test(data.id || '')) throw new ProviderError('Stripe did not return a connected account.', 502);
    if (!data.configuration?.recipient) throw new ProviderError('Stripe Connect is not enabled on the store’s Stripe account yet. Finish Stripe Connect setup in your Stripe Dashboard, then try again.', 409, 'stripe_connect_not_enabled');
    return data;
  }
  async function retrieveConnectAccount(accountId) {
    if (!stripeKey) throw new ProviderError('Stripe is not configured yet.', 503, 'stripe_unconfigured');
    if (!/^acct_[A-Za-z0-9_]+$/.test(accountId || '')) throw new ProviderError('Affiliate has no Stripe account.', 409);
    return call(`https://api.stripe.com/v2/core/accounts/${encodeURIComponent(accountId)}?include[]=configuration.recipient&include[]=requirements`, { headers: stripeHeaders('', { 'Stripe-Version': '2026-12-16.endive' }) }, 'Stripe');
  }
  async function createConnectOnboardingLink(accountId, returnUrl, refreshUrl) {
    if (!stripeKey) throw new ProviderError('Stripe is not configured yet.', 503, 'stripe_unconfigured');
    const data = await call('https://api.stripe.com/v2/core/account_links', { method: 'POST', headers: stripeHeaders('', { 'Content-Type': 'application/json', 'Stripe-Version': '2026-12-16.endive' }), body: JSON.stringify({ account: accountId, use_case: { type: 'account_onboarding', account_onboarding: { return_url: returnUrl, refresh_url: refreshUrl } } }) }, 'Stripe');
    if (!/^https:\/\//.test(data.url || '')) throw new ProviderError('Stripe did not return an onboarding link.', 502);
    return data;
  }
  async function createConnectTransfer({ affiliate, order, amountCents, chargeId, idempotency }) {
    if (!stripeKey) throw new ProviderError('Stripe is not configured yet.', 503, 'stripe_unconfigured');
    if (!affiliate.stripeAccountId || !/^acct_[A-Za-z0-9_]+$/.test(affiliate.stripeAccountId)) throw new ProviderError('Affiliate has not connected Stripe yet.', 409);
    if (!Number.isInteger(amountCents) || amountCents <= 0) throw new ProviderError('Commission amount is invalid.', 409);
    if (!/^(ch|py)_[A-Za-z0-9_]+$/.test(chargeId || '')) throw new ProviderError('Paid order has no Stripe charge to fund the commission.', 409);
    const params = new URLSearchParams({ amount: String(amountCents), currency: 'usd', destination: affiliate.stripeAccountId, source_transaction: chargeId, transfer_group: `forge_order_${order.id}`, 'metadata[order_id]': order.id, 'metadata[affiliate_id]': affiliate.id, 'metadata[affiliate_code]': affiliate.code });
    const data = await call('https://api.stripe.com/v1/transfers', { method: 'POST', headers: stripeHeaders(idempotency, { 'Content-Type': 'application/x-www-form-urlencoded' }), body: params }, 'Stripe');
    if (!/^tr_[A-Za-z0-9_]+$/.test(data.id || '')) throw new ProviderError('Stripe did not return a transfer.', 502);
    return data;
  }
  async function sendMessage(message, key) {
    if (!email) throw new ProviderError('Order email is not configured yet.', 503, 'email_unconfigured');
    const data = await call('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + resendKey, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(message) }, 'Resend');
    if (!data.id) throw new ProviderError('Resend did not accept the message.', 502);
    return data.id;
  }
  async function sendVenmoDue({ due, order, affiliate, state, origin, replyTo }) {
    if (!email) throw new ProviderError('Order email is not configured yet.', 503, 'email_unconfigured');
    const message = venmoDueEmail({ due, order, affiliate, state, origin: { url: typeof origin === 'string' ? origin : (origin?.url || origin), from, owner, replyTo }, replyTo });
    return sendMessage(message, `forge-venmo-due-${order.id}`);
  }
  async function send(order, kind, key) {
    if (!email) throw new ProviderError('Order email is not configured yet.', 503, 'email_unconfigured');
    const isShipped = kind === 'shipped';
    const subject = isShipped ? `Your FORGE order #${order.number} has shipped` : `Order #${order.number} confirmed — ${order.settings.storeName}`;
    const itemRows = order.items.map(i => `${i.quantity} × ${i.title} — $${((i.unitCents * i.quantity) / 100).toFixed(2)}`).join('\n');
    const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const tracking = order.fulfillments[0];
    const trackUrl = tracking?.trackingUrl && /^https:\/\//.test(tracking.trackingUrl) ? tracking.trackingUrl : '';
    const text = [isShipped ? 'Your FORGE order is on its way.' : 'Thanks for your order. Your payment has been received.', '', `Order #${order.number}`, itemRows, '', `Subtotal: $${(order.subtotal / 100).toFixed(2)}`, order.discount ? `Discount: -$${(order.discount / 100).toFixed(2)}` : '', `Shipping: $${(order.shipping / 100).toFixed(2)}`, order.tax ? `Tax: $${(order.tax / 100).toFixed(2)}` : '', `Total: $${(order.total / 100).toFixed(2)}`, '', `Shipping to: ${order.name}, ${order.address.address1}${order.address.address2 ? ', ' + order.address.address2 : ''}, ${order.address.city}, ${order.address.region} ${order.address.zip}`, ...(tracking ? [`Tracking: ${tracking.carrier} ${tracking.tracking}${trackUrl ? ' — ' + trackUrl : ''}`] : []), '', `View your order: ${origin}/order/${order.id}#${order.receiptToken}`, '', `Questions? Reply to ${replyTo}.`].filter(Boolean).join('\n');
    const html = `<div style="background:#0a0a0a;color:#fafafa;padding:32px;font-family:Arial,sans-serif"><h1 style="letter-spacing:.08em">FORGE</h1><h2>${isShipped ? 'Your order is on its way.' : 'Order confirmed'}</h2><p>${isShipped ? 'Your order has shipped.' : 'Thank you. We received your payment and are preparing your order.'}</p><p>Order #${order.number}</p><pre style="white-space:pre-wrap;font:inherit">${esc(itemRows)}</pre><p>Subtotal: $${(order.subtotal / 100).toFixed(2)}${order.discount ? '<br>Discount: -$' + (order.discount / 100).toFixed(2) : ''}<br>Shipping: $${(order.shipping / 100).toFixed(2)}${order.tax ? '<br>Tax: $' + (order.tax / 100).toFixed(2) : ''}<br><strong>Total: $${(order.total / 100).toFixed(2)}</strong></p><p>Shipping to ${esc(order.name)}, ${esc(order.address.address1)}${order.address.address2 ? ', ' + esc(order.address.address2) : ''}, ${esc(order.address.city)}, ${esc(order.address.region)} ${esc(order.address.zip)}</p>${tracking ? `<p>${esc(tracking.carrier)} · ${esc(tracking.tracking)}${trackUrl ? ` · <a style="color:#fff" href="${esc(trackUrl)}">Track your package</a>` : ''}</p>` : ''}<p><a style="color:#fff" href="${origin}/order/${order.id}#${order.receiptToken}">View your order</a></p><p>Questions? Reply to ${esc(replyTo)}.</p></div>`;
    return sendMessage({ from, to: [order.email], reply_to: replyTo, subject, html, text }, key);
  }
  return { stripe, shipping, email, origin, replyTo, owner, rates, createPayment, retrievePayment, verifyWebhook, refund, send, sendMessage, sendVenmoDue, createConnectAccount, retrieveConnectAccount, createConnectOnboardingLink, createConnectTransfer };
}
