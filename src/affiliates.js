// Affiliate terms and payout ledger. Manual ledger entries do not move money; Stripe transfers do.
import { uid } from './engine.js';
import { emailAddress } from './commerce.js';

export const AFFILIATE_STATUS = ['invited', 'active', 'paused'];
export const PAYOUT_STATUS = ['due', 'processing', 'paid', 'failed'];
export const DEFAULT_VENMO_HANDLE = '@Matthew-Lanziero';
export const venmoDueId = orderId => 'venmo_due_' + orderId;
export const venmoHandle = value => {
  const handle = String(value || '').trim().replace(/^@+/, '');
  if (!/^[A-Za-z0-9_-]{1,30}$/.test(handle)) throw Error('Enter your Venmo username (letters, numbers, hyphens or underscores).');
  return '@' + handle;
};
export const venmoProfileUrl = handle => 'https://venmo.com/u/' + venmoHandle(handle).slice(1);
export const venmoPaymentUrl = (handle, amountCents, note) => `${venmoProfileUrl(handle)}?txn=pay&amount=${(amountCents / 100).toFixed(2)}&note=${encodeURIComponent(note)}`;
export const venmoDueForOrder = (state, order) => (state.venmoDue || []).find(d => d.orderId === order.id && d.affiliateId === affiliateForCode(state, order.code)?.affiliate.id);
export const venmoCommission = (order, affiliate) => Math.round(order.subtotal * affiliate.commission / 100);
const cents = value => Math.round(Number(value) * 100);
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const percent = value => Number.isFinite(Number(value)) && Number(value) > 0 && Number(value) <= 100;
const codeFor = value => String(value || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
const payoutId = () => 'payout_' + uid('p').slice(2, 12);
export const payoutIdForOrder = orderId => 'payout_auto_' + orderId;

export function normalizeAffiliates(state) {
  if (!Array.isArray(state.affiliates)) state.affiliates = [];
  if (!Array.isArray(state.payouts)) state.payouts = [];
  for (const a of state.affiliates) {
    a.status = AFFILIATE_STATUS.includes(a.status) ? a.status : a.status === 'pending_verification' ? 'invited' : 'active';
    a.payoutEmail ||= a.email || '';
    if (a.status === 'invited' && !a.invitedAt) a.invitedAt = Date.now();
    if (a.stripeAccountId) a.stripeAccountId = String(a.stripeAccountId).slice(0, 100);
  }
  if (!Array.isArray(state.venmoDue)) state.venmoDue = [];
  return state;
}

export function affiliateForCode(state, code) {
  const d = state.discounts.find(d => d.code === code);
  const a = state.affiliates.find(a => a.code === code);
  return d?.affiliate && a ? { affiliate: a, discount: d } : null;
}

export function affiliateSummary(state, affiliate) {
  const payouts = (state.payouts || []).filter(p => p.affiliateId === affiliate.id);
  const paid = payouts.filter(p => p.status === 'paid').reduce((n, p) => n + p.amountCents, 0);
  const processing = payouts.filter(p => ['processing', 'failed'].includes(p.status)).reduce((n, p) => n + p.amountCents, 0);
  return { earned: affiliate.commissionCents, paid, processing, due: Math.max(0, affiliate.commissionCents - paid - processing) };
}

// A payment-due reminder is not a payment. Only the owner can mark a Venmo payout as sent.
export function queueVenmoDue(state, order) {
  if (!Array.isArray(state.venmoDue)) state.venmoDue = [];
  if (order.paymentProvider !== 'stripe' || order.paymentStatus !== 'paid') return null;
  const referral = affiliateForCode(state, order.code);
  if (!referral) return null;
  const existing = venmoDueForOrder(state, order);
  if (existing) return existing;
  const amountCents = venmoCommission(order, referral.affiliate);
  if (amountCents <= 0) return null;
  const due = { id: venmoDueId(order.id), orderId: order.id, affiliateId: referral.affiliate.id, amountCents, status: 'due', date: Date.now() };
  state.venmoDue.unshift(due);
  return due;
}

export function venmoDueEmail({ due, order, affiliate, state, origin, replyTo }) {
  const site = typeof origin === 'string' ? origin.replace(/\/$/, '') : (origin?.url || 'https://forgehaircare.store');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const amount = (due.amountCents / 100).toFixed(2);
  const handle = venmoHandle(state.settings.affiliateVenmo || DEFAULT_VENMO_HANDLE);
  const note = `FORGE ${affiliate.code} #${order.number}`;
  const url = venmoPaymentUrl(handle, due.amountCents, note);
  const dashboard = `${site}/affiliate`;
  const subject = `Venmo payout due: $${amount} to ${affiliate.name} · ${affiliate.code}`;
  const text = [`FORGE order #${order.number} was paid with referral code ${affiliate.code}.`, '', `Send $${amount} on Venmo to ${affiliate.name} (${handle}).`, `Venmo payment link: ${url}`, `Payment note: ${note}`, '', `Commission: ${affiliate.commission}% of the $${(order.subtotal / 100).toFixed(2)} product subtotal, before the customer discount.`, 'This is a reminder only. Forge has not sent the money. After paying, mark the payout paid in Forge to update the ledger.', '', `Affiliate dashboard: ${dashboard}`, '', `Questions? Reply to ${replyTo}.`].join('\n');
  const html = `<div style="background:#0a0a0a;color:#fafafa;padding:32px;font-family:Arial,sans-serif"><h1 style="letter-spacing:.08em">FORGE</h1><h2>Venmo payout due</h2><p>Order #${order.number} was paid with code <strong>${esc(affiliate.code)}</strong>.</p><p style="font-size:24px"><strong>Send $${amount} to ${esc(affiliate.name)}</strong><br>Venmo: ${esc(handle)}</p><p><a style="color:#fff" href="${esc(url)}">Open Venmo with the amount and note</a></p><p>Commission: ${affiliate.commission}% of the $${(order.subtotal / 100).toFixed(2)} product subtotal, before the customer discount.</p><p>This is a reminder only. Forge has not sent the money. After paying, mark the payout paid in Forge to update the ledger.</p><p><a style="color:#fff" href="${esc(dashboard)}">Open the affiliate dashboard</a></p></div>`;
  return { from: origin.from, to: [origin.owner], reply_to: replyTo, subject, html, text };
}

export function inviteAffiliate(state, input) {
  normalizeAffiliates(state);
  const name = clean(input.name, 80);
  const email = emailAddress(input.email);
  const code = codeFor(input.code || name.split(/\s+/)[0]);
  const customerShare = Number(input.customerShare ?? 10), commission = Number(input.commission ?? 10);
  if (!name || !code) throw Error('Enter a name and a referral code using letters or numbers.');
  if (!percent(customerShare) || !percent(commission)) throw Error('Customer discount and commission must be between 0 and 100 percent.');
  if (state.discounts.some(d => d.code === code) || state.affiliates.some(a => a.code === code)) throw Error('That referral code is already in use. Choose a unique code.');
  if (state.affiliates.some(a => a.email?.toLowerCase() === email || a.payoutEmail?.toLowerCase() === email)) throw Error('This email already has an affiliate account.');
  const id = uid('affiliate');
  const affiliate = { id, code, name, email, payoutEmail: email, customerShare, commission, status: 'invited', invitedAt: Date.now(), orders: 0, commissionCents: 0 };
  const discount = { id, code, kind: 'percentage', value: customerShare, active: true, startsAt: null, endsAt: null, usageLimit: null, used: 0, affiliate: true, customerShare, commission, note: 'Affiliate code. Commission is transferred automatically through Stripe Connect after the affiliate completes onboarding.' };
  state.affiliates.push(affiliate);
  state.discounts.push(discount);
  return affiliate;
}

export function setAffiliateStatus(state, id, status) {
  if (!Array.isArray(state.affiliates)) state.affiliates = [];
  const a = state.affiliates.find(a => a.id === id);
  if (!a || !AFFILIATE_STATUS.includes(status)) throw Error('Affiliate not found.');
  a.status = status;
  if (status === 'invited') a.invitedAt ||= Date.now();
  const d = state.discounts.find(d => d.affiliate && d.code === a.code);
  if (d) d.active = status !== 'paused';
  return a;
}

export function recordPayout(state, input) {
  if (!Array.isArray(state.payouts)) state.payouts = [];
  const a = state.affiliates.find(a => a.id === input.affiliateId);
  if (!a) throw Error('Affiliate not found.');
  const summary = affiliateSummary(state, a);
  const amountCents = cents(input.amount);
  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > summary.due) throw Error(`Enter a payout amount up to $${(summary.due / 100).toFixed(2)}.`);
  const payout = { id: payoutId(), affiliateId: a.id, amountCents, status: 'paid', date: Date.now(), method: clean(input.method, 40) || 'Manual payout', reference: clean(input.reference, 120), manual: true };
  state.payouts.unshift(payout);
  return payout;
}

export function setPayoutStatus(state, id, status) {
  if (!Array.isArray(state.payouts)) state.payouts = [];
  const payout = state.payouts.find(p => p.id === id);
  if (!payout || !PAYOUT_STATUS.includes(status)) throw Error('Payout not found.');
  payout.status = status;
  payout.updatedAt = Date.now();
  return payout;
}

export function affiliateInviteEmail({ affiliate, state, origin, replyTo }) {
  const site = typeof origin === 'string' ? origin.replace(/\/$/, '') : (origin?.url || 'https://forgehaircare.store');
  const url = `${site}/?ref=${encodeURIComponent(affiliate.code)}`;
  const dashboard = `${site}/affiliate`;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const subject = `You're invited to the FORGE affiliate program`;
  const text = [`Hi ${affiliate.name},`, '', `You're invited to share FORGE Men's Hair Care with your audience.`, '', `Your referral code: ${affiliate.code}`, `Your audience gets ${affiliate.customerShare}% off with your code.`, `You earn ${affiliate.commission}% commission on the product subtotal of each paid order, before the customer discount.`, '', 'Refunds reduce the eligible subtotal. Commission is earned when payment is confirmed, not when a checkout is started. FORGE sends your commission by Venmo. Sign in to your private affiliate dashboard with your email to see your referral link, paid orders, commission and payout history. You can install it as an app on your phone or computer.', '', `Affiliate dashboard: ${dashboard}`, `Share link: ${url}`, '', `Questions? Reply to ${replyTo}.`, '', state.settings.storeName].join('\n');
  const html = `<div style="background:#0a0a0a;color:#fafafa;padding:32px;font-family:Arial,sans-serif"><h1 style="letter-spacing:.08em">FORGE</h1><h2>You're invited to our affiliate program</h2><p>Hi ${esc(affiliate.name)}, share FORGE Men's Hair Care with your audience.</p><p>Your referral code: <strong>${esc(affiliate.code)}</strong><br>Your audience gets ${affiliate.customerShare}% off with your code.<br>You earn ${affiliate.commission}% commission on the product subtotal of each paid order, before the customer discount.</p><p>Refunds reduce the eligible subtotal. Commission is earned when payment is confirmed, not when a checkout is started. FORGE sends your commission by Venmo. Sign in to your private affiliate dashboard with your email to see your referral link, paid orders, commission and payout history. You can install it as an app on your phone or computer.</p><p><a style="color:#fff" href="${esc(dashboard)}">Open your affiliate dashboard</a></p><p><a style="color:#fff" href="${esc(url)}">Share your FORGE link</a></p><p>Questions? Reply to ${esc(replyTo)}.</p></div>`;
  return { from: origin.from, to: [affiliate.email], reply_to: replyTo, subject, html, text };
}
