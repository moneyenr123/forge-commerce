// Payment state transitions are idempotent; provider calls happen outside state mutations.
import { uid } from './engine.js';
import { orderStatus } from './commerce.js';
import { affiliateForCode, affiliateSummary, normalizeAffiliates, payoutIdForOrder, queueVenmoDue, venmoDueForOrder } from './affiliates.js';

export function createPayments({ getState, mutate, providers, auth, publicOrder }) {
  const pending = new Map();
  const inflight = new Map();
  const key = (id, kind) => id + ':' + kind;
  async function once(id, kind, work) {
    const k = key(id, kind);
    if (pending.has(k)) return pending.get(k);
    const promise = work();
    pending.set(k, promise);
    try { return await promise; } catch (e) { pending.delete(k); throw e; }
  }
  function serial(id, work) {
    const prev = inflight.get(id) || Promise.resolve();
    const next = prev.catch(() => {}).then(work);
    inflight.set(id, next);
    next.finally(() => { if (inflight.get(id) === next) inflight.delete(id); }).catch(() => {});
    return next;
  }
  function event(order, text, detail) {
    if (!order.events.some(e => e.text === text && e.detail === detail)) order.events.unshift({ date: Date.now(), text, detail });
  }
  const chargeId = session => {
    const intent = session.payment_intent;
    const charge = intent?.latest_charge;
    return typeof charge === 'string' ? charge : charge?.id || '';
  };
  async function autoTransfer(orderId, session) {
    const order = getState().orders.find(o => o.id === orderId);
    if (!order || order.paymentStatus !== 'paid' || !order.discountId || !providers.stripe || typeof providers.createConnectTransfer !== 'function') return;
    const referral = affiliateForCode(getState(), order.code);
    if (!referral || !referral.affiliate.stripeAccountId) return;
    const a = referral.affiliate;
    const payoutId = payoutIdForOrder(order.id);
    const existing = getState().payouts.find(p => p.id === payoutId);
    if (existing && ['processing', 'paid'].includes(existing.status)) return;
    const amountCents = Math.round(order.subtotal * a.commission / 100);
    if (amountCents <= 0) return;
    const charge = chargeId(session);
    if (!charge) {
      mutate(s => {
        const p = s.payouts.find(p => p.id === payoutId);
        if (p && p.status === 'failed') { p.error = 'Waiting for the Stripe charge before retrying the commission transfer.'; p.updatedAt = Date.now(); }
      });
      console.error('Affiliate payout pending: paid order has no Stripe charge', order.id);
      return;
    }
    await serial('payout:' + payoutId, async () => {
      const current = getState().orders.find(o => o.id === orderId);
      const affiliate = getState().affiliates.find(x => x.id === a.id);
      if (!current || current.paymentStatus !== 'paid' || !affiliate?.stripeAccountId) return;
      const prior = getState().payouts.find(p => p.id === payoutId);
      if (prior && ['processing', 'paid'].includes(prior.status)) return;
      const amount = Math.round(current.subtotal * affiliate.commission / 100);
      if (amount <= 0) return;
      mutate(s => {
        const p = s.payouts.find(p => p.id === payoutId);
        if (p) { p.status = 'processing'; p.error = ''; p.updatedAt = Date.now(); }
        else s.payouts.unshift({ id: payoutId, affiliateId: affiliate.id, orderId, amountCents: amount, status: 'processing', date: Date.now(), updatedAt: Date.now(), method: 'Stripe Connect transfer', reference: '', automatic: true });
      });
      try {
        const transfer = await providers.createConnectTransfer({ affiliate, order: current, amountCents: amount, chargeId: charge, idempotency: `forge-affiliate-transfer-${orderId}` });
        mutate(s => {
          const p = s.payouts.find(p => p.id === payoutId);
          if (p) { p.status = 'paid'; p.reference = transfer.id; p.date = Date.now(); p.updatedAt = Date.now(); p.error = ''; }
          const o = s.orders.find(o => o.id === orderId);
          if (o) event(o, 'Affiliate commission transferred', 'Stripe · ' + transfer.id + ' · ' + (amount / 100).toFixed(2) + ' USD');
        });
      } catch (e) {
        mutate(s => {
          const p = s.payouts.find(p => p.id === payoutId);
          if (p) { p.status = 'failed'; p.error = e.message; p.updatedAt = Date.now(); }
        });
        console.error('Affiliate payout failed', orderId, e.message);
      }
    });
  }
  async function notify(id, kind) {
    const order = getState().orders.find(o => o.id === id);
    if (!order || order.paymentProvider !== 'stripe' || order.paymentStatus === 'pending') return;
    const prior = order.notifications?.[kind];
    if (prior?.status === 'sent') return;
    if (kind === 'shipped' && !order.fulfillments.length) return;
    await once(id, 'email-' + kind, async () => {
      mutate(s => { const o = s.orders.find(o => o.id === id); o.notifications = { ...o.notifications, [kind]: { status: 'sending' } }; });
      try {
        const messageId = await providers.send(order, kind, `forge-${kind}-${id}`);
        mutate(s => { const o = s.orders.find(o => o.id === id); o.notifications[kind] = { status: 'sent', messageId, date: Date.now() }; });
      } catch (e) {
        mutate(s => { const o = s.orders.find(o => o.id === id); o.notifications[kind] = { status: 'failed', error: e.message, date: Date.now() }; });
        throw e;
      }
    });
  }
  async function notifyVenmoDue(orderId) {
    const order = getState().orders.find(o => o.id === orderId);
    const due = order && venmoDueForOrder(getState(), order);
    if (!due || due.notification?.status === 'sent') return;
    await once(orderId, 'email-venmo-due-' + (due.notification?.attempts || 0), async () => {
      mutate(s => { const d = s.venmoDue.find(d => d.id === due.id); if (d) d.notification = { ...d.notification, status: 'sending', attempts: (d.notification?.attempts || 0) + 1 }; });
      try {
        const affiliate = getState().affiliates.find(a => a.id === due.affiliateId);
        const messageId = await providers.sendVenmoDue({ due, order, affiliate, state: getState(), origin: { url: providers.origin || 'https://forgehaircare.store' }, replyTo: providers.replyTo || '' });
        mutate(s => { const d = s.venmoDue.find(d => d.id === due.id); if (d) d.notification = { status: 'sent', messageId, date: Date.now() }; });
      } catch (e) {
        mutate(s => { const d = s.venmoDue.find(d => d.id === due.id); if (d) d.notification = { status: 'failed', error: e.message, date: Date.now() }; });
        throw e;
      }
    });
  }
  async function confirm(orderId, session) {
    if (!session || session.payment_status !== 'paid' || session.mode !== 'payment' || session.currency?.toLowerCase() !== 'usd' || Number(session.amount_total) !== getState().orders.find(o => o.id === orderId)?.total || session.metadata?.order_id !== orderId || session.client_reference_id !== orderId || !String(session.payment_intent?.id || session.payment_intent || '').startsWith('pi_')) return false;
    const paymentIntentId = String(session.payment_intent?.id || session.payment_intent);
    mutate(s => {
      const o = s.orders.find(o => o.id === orderId);
      if (!o || o.paymentProvider !== 'stripe') return;
      if (o.paymentIntentId && o.paymentIntentId !== paymentIntentId) return;
      o.paymentIntentId = paymentIntentId; o.stripeCheckoutSessionId = session.id; o.stripePaymentStatus = session.payment_status;
      if (o.paymentStatus === 'pending') {
        o.paymentStatus = 'paid'; o.status = orderStatus(o);
        event(o, 'Payment received', 'Stripe · ' + session.id);
        const customer = s.customers.find(c => c.id === o.customerId);
        if (customer) { customer.orders++; customer.spent += o.total; }
        if (o.discountId) { const d = s.discounts.find(d => d.id === o.discountId); if (d) { d.used++; const referral = affiliateForCode(s, d.code); if (referral) { const a = referral.affiliate; a.orders++; a.commissionCents += Math.round(o.subtotal * a.commission / 100); } } }
        queueVenmoDue(s, o);
        s.events.unshift({ id: uid('event'), date: Date.now(), type: 'order_paid', orderId: o.id, cents: o.total });
      }
      // A Stripe refund can arrive before the delayed payment webhook. Never re-open a refunded order.
      if (o.paymentStatus === 'refunded') o.status = 'refunded';
      if (o.paymentStatus === 'partially_refunded' && o.status === 'pending') o.status = o.fulfillments.length ? 'fulfilled' : 'open';
    });
    // The email is retried on receipt refresh and webhook redelivery if Resend is unavailable.
    try { await notify(orderId, 'confirmed'); } catch (e) { console.error('Confirmation email pending', e.message); }
    try { await notifyVenmoDue(orderId); } catch (e) { console.error('Venmo payout reminder pending', e.message); }
    await autoTransfer(orderId, session);
    return true;
  }
  async function reconcile(order) {
    const sessionId = order.stripeCheckoutSessionId || (/^cs_/.test(order.paymentRef || '') ? order.paymentRef : '');
    if (order.paymentProvider !== 'stripe' || !sessionId) return order;
    if (order.paymentStatus === 'pending') {
      try { await confirm(order.id, await providers.retrievePayment(sessionId)); }
      catch (e) { console.error('Payment reconciliation pending', e.message); }
    } else if (order.notifications?.confirmed?.status !== 'sent') {
      try { await notify(order.id, 'confirmed'); } catch (e) { console.error('Confirmation email pending', e.message); }
    }
    if (order.paymentStatus === 'paid') {
      try { await notifyVenmoDue(order.id); } catch (e) { console.error('Venmo payout reminder pending', e.message); }
      const referral = affiliateForCode(getState(), order.code);
      const payout = getState().payouts.find(p => p.id === payoutIdForOrder(order.id));
      if (referral?.affiliate.stripeAccountId && (!payout || payout.status === 'failed')) {
        try { await autoTransfer(order.id, await providers.retrievePayment(sessionId)); }
        catch (e) { console.error('Affiliate payout reconciliation pending', e.message); }
      }
    }
    return getState().orders.find(o => o.id === order.id);
  }
  async function webhook(raw, signature) {
    if (!providers.verifyWebhook(raw, signature)) return { status: 400, data: { error: 'Invalid webhook signature' } };
    let data; try { data = JSON.parse(raw); } catch { return { status: 400, data: { error: 'Invalid JSON' } }; }
    const session = data.data?.object;
    const orderId = session?.metadata?.order_id;
    const order = getState().orders.find(o => o.id === orderId && o.paymentProvider === 'stripe');
    if (!order || !['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'charge.refunded', 'charge.refund.updated'].includes(data.type)) return { status: 200, data: { received: true, handled: false } };
    await serial(orderId, async () => {
      if (data.type.startsWith('checkout.session.')) {
        if (session.id !== (order.stripeCheckoutSessionId || order.paymentRef)) return;
        if (session.payment_status === 'paid') await confirm(orderId, session);
        else if (data.type === 'checkout.session.async_payment_failed') {
          mutate(s => { const o = s.orders.find(o => o.id === orderId); if (o.paymentStatus === 'pending') event(o, 'Payment failed', 'Stripe · ' + session.id); });
        }
      } else {
        const intent = data.data.object.payment_intent;
        const intentId = typeof intent === 'string' ? intent : intent?.id;
        if (intentId && order.paymentIntentId && intentId !== order.paymentIntentId) return;
        const refunds = data.data.object.refunds?.data || (data.data.object.object === 'refund' ? [data.data.object] : []);
        for (const r of refunds) {
          if (r.status !== 'succeeded' || r.currency?.toLowerCase() !== 'usd' || !Number.isInteger(r.amount) || !r.id) continue;
          const intent = r.payment_intent;
          if (intent && order.paymentIntentId && (typeof intent === 'string' ? intent : intent.id) !== order.paymentIntentId) continue;
          mutate(s => {
            const o = s.orders.find(o => o.id === orderId);
            if (o.refunds.some(existing => existing.providerRefundId === r.id)) return;
            const previous = o.refunds.reduce((n, r) => n + r.amount, 0);
            if (previous + r.amount > o.total) return;
            const restock = previous + r.amount === o.total && !o.refunds.some(refund => refund.restock);
            o.refunds.push({ id: uid('refund'), amount: r.amount, restock, date: (r.created || Math.floor(Date.now() / 1000)) * 1000, providerRefundId: r.id });
            if (restock) for (const item of o.items) for (const c of item.components.length ? item.components : [{ productId: item.productId, quantity: 1 }]) {
              const p = s.products.find(p => p.id === c.productId); if (p) p.stock += c.quantity * item.quantity;
            }
            const priorStatus = o.paymentStatus;
            o.paymentStatus = previous + r.amount === o.total ? 'refunded' : 'partially_refunded';
            o.status = orderStatus(o);
            const due = venmoDueForOrder(s, o);
            if (due && due.status === 'due') {
              const referral = affiliateForCode(s, o.code);
              const amountCents = Math.round(Math.max(0, o.subtotal - (o.discount || 0) * (previous + r.amount) / o.total) * referral.affiliate.commission / 100);
              due.amountCents = amountCents;
              if (priorStatus === 'paid' && amountCents !== Math.round(o.subtotal * referral.affiliate.commission / 100)) due.notification = { status: 'pending', reason: 'refund' };
            }
            event(o, 'Stripe refund confirmed', r.id + ' · ' + (r.amount / 100).toFixed(2) + ' USD');
            s.events.unshift({ id: uid('event'), date: Date.now(), type: 'refund', orderId: o.id, cents: -r.amount });
          });
        }
      }
    });
    if (order.paymentStatus === 'paid') { try { await notifyVenmoDue(order.id); } catch (e) { console.error('Venmo payout reminder pending', e.message); } }
    return { status: 200, data: { received: true } };
  }
  async function refund(orderId, amountCents, restock) {
    return serial(orderId, async () => {
      const order = getState().orders.find(o => o.id === orderId);
      if (!order) throw Error('Order not found.');
      const already = order.refunds.reduce((n, r) => n + r.amount, 0);
      if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > order.total - already) throw Error('Enter a valid refund amount.');
      if (order.paymentStatus === 'pending') throw Error('Wait for payment to be confirmed before refunding.');
      const remaining = order.total - already;
      const full = amountCents === remaining;
      if (full && restock) {
        const restored = order.refunds.some(r => r.restock);
        if (!restored) mutate(s => {
          const o = s.orders.find(o => o.id === orderId);
          for (const item of o.items) for (const c of item.components.length ? item.components : [{ productId: item.productId, quantity: 1 }]) {
            const p = s.products.find(p => p.id === c.productId); if (p) p.stock += c.quantity * item.quantity;
          }
        });
      }
      if (order.paymentProvider === 'test') {
        mutate(s => {
          const o = s.orders.find(o => o.id === orderId);
          o.refunds.push({ id: uid('refund'), amount: amountCents, restock: full && restock, date: Date.now() });
          o.paymentStatus = full ? 'refunded' : 'partially_refunded'; o.status = orderStatus(o);
          event(o, 'Refund recorded', (amountCents / 100).toFixed(2) + ' USD · test payment');
          s.events.unshift({ id: uid('event'), date: Date.now(), type: 'refund', orderId: o.id, cents: -amountCents });
        });
        return getState().orders.find(o => o.id === orderId);
      }
      const result = await providers.refund(order, amountCents, `forge-refund-${order.id}-${already}`);
      mutate(s => {
        const o = s.orders.find(o => o.id === orderId);
        if (o.refunds.some(r => r.providerRefundId === result.id)) return;
        o.refunds.push({ id: uid('refund'), providerRefundId: result.id, amount: amountCents, restock: full && restock, date: Date.now() });
        o.paymentStatus = full ? 'refunded' : 'partially_refunded'; o.status = orderStatus(o);
        event(o, result.status === 'succeeded' ? 'Stripe refund confirmed' : 'Stripe refund pending', result.id + ' · ' + (amountCents / 100).toFixed(2) + ' USD');
        s.events.unshift({ id: uid('event'), date: Date.now(), type: 'refund', orderId: o.id, cents: -amountCents });
      });
      return getState().orders.find(o => o.id === orderId);
    });
  }
  async function inviteAffiliate(affiliate, message) {
    normalizeAffiliates(getState());
    return once(affiliate.id, 'invite', async () => {
      mutate(s => { const a = s.affiliates.find(a => a.id === affiliate.id); if (a) a.invite = { status: 'sending' }; });
      try {
        const messageId = await providers.sendMessage(message, `forge-affiliate-invite-${affiliate.id}`);
        mutate(s => { const a = s.affiliates.find(a => a.id === affiliate.id); if (a) a.invite = { status: 'sent', messageId, date: Date.now() }; });
        return messageId;
      } catch (e) {
        mutate(s => { const a = s.affiliates.find(a => a.id === affiliate.id); if (a) a.invite = { status: 'failed', error: e.message, date: Date.now() }; });
        throw e;
      }
    });
  }
  async function payout(id, work) {
    return serial('payout:' + id, async () => {
      const payout = getState().payouts.find(p => p.id === id);
      if (!payout) throw Error('Payout not found.');
      if (payout.status === 'processing') return payout;
      if (payout.status === 'paid') return payout;
      const a = getState().affiliates.find(a => a.id === payout.affiliateId);
      if (!a) throw Error('Affiliate not found.');
      const summary = affiliateSummary(getState(), a);
      if (payout.amountCents > summary.due) throw Error('This payout exceeds the remaining commission balance.');
      mutate(s => { const p = s.payouts.find(p => p.id === id); p.status = 'processing'; p.error = ''; p.updatedAt = Date.now(); });
      try {
        const result = await work(payout, a);
        mutate(s => { const p = s.payouts.find(p => p.id === id); p.status = result.status === 'pending' ? 'processing' : 'paid'; p.reference = result.id || p.reference; p.date = Date.now(); p.updatedAt = Date.now(); });
      } catch (e) {
        mutate(s => { const p = s.payouts.find(p => p.id === id); p.status = 'failed'; p.error = e.message; p.updatedAt = Date.now(); });
        throw e;
      }
      return getState().payouts.find(p => p.id === id);
    });
  }
  return { reconcile, webhook, refund, notify, notifyVenmoDue, confirm, inviteAffiliate, payout, autoTransfer };
}
