import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, Clipboard, Download, LogOut, RefreshCw } from 'lucide-react';
import { useInstall, InstallDialog } from './InstallApp.jsx';
import './affiliate.css';

const money = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format((cents || 0) / 100);
const date = value => value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
const statusLabel = { due: 'Payment due', processing: 'Processing', paid: 'Paid', failed: 'Payment failed' };
async function call(url, options = {}) {
  const r = await fetch(url, { credentials: 'same-origin', ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  const data = await r.json();
  if (!r.ok) throw Error(data.error || 'Could not load your dashboard.');
  return data;
}
export default function Affiliate() {
  const [session, setSession] = useState({ loading: true });
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [copied, setCopied] = useState('');
  const [tab, setTab] = useState('overview');
  const { available: installAvailable, install, help: installHelp, closeHelp } = useInstall();
  const dashboard = session.dashboard;
  const load = async () => {
    setSession({ loading: true }); setError('');
    try { const data = await call('/api/affiliate/session'); setSession({ ...data, loading: false }); setEmail(data.email || ''); }
    catch (e) { setSession({ loading: false, error: e.message }); }
  };
  useEffect(() => { load(); }, []);
  const login = async e => {
    e.preventDefault(); setError(''); setBusy('login');
    try { const data = await call('/api/affiliate/login', { method: 'POST', body: JSON.stringify({ email }) }); setSession({ ...data, loading: false }); }
    catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };
  const logout = async () => {
    setBusy('logout');
    try { await call('/api/affiliate/logout', { method: 'POST' }); setSession({ authenticated: false, loading: false }); }
    catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };
  const refresh = async () => {
    setBusy('refresh'); setError('');
    try { const data = await call('/api/affiliate/dashboard'); setSession(s => ({ ...s, dashboard: data.dashboard })); }
    catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };
  const copy = async (label, text) => {
    try { await navigator.clipboard.writeText(text); setCopied(label); setTimeout(() => setCopied(''), 2200); }
    catch { setError('Copy is unavailable in this browser. Select the link and copy it.'); }
  };
  const confirmPayout = async id => {
    setBusy(id); setError('');
    try { const data = await call('/api/affiliate/payouts', { method: 'POST', body: JSON.stringify({ id }), headers: { 'X-Forge-CSRF': session.csrfToken || '' } }); setSession(s => ({ ...s, dashboard: data.dashboard })); }
    catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };
  useEffect(() => {
    document.title = 'Affiliate dashboard · FORGE';
    const theme = document.querySelector('meta[name="theme-color"]'); if (theme) theme.content = '#0b0b0b';
    const manifest = document.querySelector('link[rel="manifest"]'); if (manifest) manifest.href = '/manifest-affiliate.webmanifest';
    const apple = document.querySelector('meta[name="apple-mobile-web-app-title"]'); if (apple) apple.content = 'FORGE Affiliates';
  }, []);
  if (session.loading) return <main className="aff-shell aff-center"><p>Loading your affiliate dashboard…</p></main>;
  if (!session.authenticated) return <main className="aff-shell aff-center">
    <section className="aff-login">
      <a href="/" className="aff-brand"><img src="/forge/wordmark.png" alt="FORGE" /><span>Affiliate dashboard</span></a>
      <h1>Your code. Your earnings.</h1>
      <p>Sign in with the email on your FORGE invitation to see your referral link, orders, commission and payouts.</p>
      <form onSubmit={login}>
        <label htmlFor="affiliate-email">Affiliate email</label>
        <input id="affiliate-email" type="email" autoComplete="email" required placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} />
        {error && <p className="aff-error" role="alert">{error}</p>}
        <button className="aff-btn aff-btn-light" type="submit" disabled={Boolean(busy)}>{busy === 'login' ? 'Signing in…' : 'Open my dashboard'} <ArrowUpRight size={17} /></button>
      </form>
      <small>Private to you. No password to remember. <a href="/">Shop FORGE</a></small>
    </section>
  </main>;
  if (!dashboard) return <main className="aff-shell aff-center"><p role="alert">{session.error || 'Dashboard unavailable.'}</p><button className="aff-btn aff-btn-light" onClick={load}>Try again</button></main>;
  const { affiliate: a, summary: s, orders, payouts, store, products } = dashboard;
  const shareUrl = `${store.origin}/?ref=${encodeURIComponent(a.code)}`;
  const dueOrders = orders.filter(o => o.payoutStatus === 'due');
  const pending = payouts.filter(p => p.status === 'processing');
  return <main className="aff-shell">
    <header className="aff-head"><a href="/" className="aff-brand"><img src="/forge/wordmark.png" alt="FORGE" /><span>Affiliate studio</span></a><div className="aff-head-actions"><button className="aff-btn aff-btn-quiet" onClick={refresh} disabled={Boolean(busy)}><RefreshCw size={15} className={busy === 'refresh' ? 'aff-spin' : ''} /> Refresh</button><button className="aff-btn aff-btn-quiet" onClick={logout} disabled={Boolean(busy)}><LogOut size={15} /><span>Sign out</span></button></div></header>
    <div className="aff-wrap">
      <section className="aff-hero"><div><p className="aff-eyebrow">Affiliate studio <span>/</span> {a.name}</p><h1>Share the good stuff.<br /><em>Get paid for it.</em></h1><p>Welcome back, {a.name.split(' ')[0]}. Your code, your earnings, all in one place.</p></div><div className="aff-code-card"><small>YOUR REFERRAL CODE</small><strong>{a.code}</strong><span>{a.customerShare}% off for your audience <i>·</i> {a.commission}% for you</span><button className="aff-btn aff-btn-light" onClick={() => copy('code', a.code)}>{copied === 'code' ? <Check size={16} /> : <Clipboard size={16} />}{copied === 'code' ? 'Code copied' : 'Copy code'}</button></div></section>
      {a.status === 'paused' && <p className="aff-notice">Your code is paused right now. Your existing earnings are still safe. Contact FORGE to reactivate it.</p>}
      {a.status === 'invited' && <p className="aff-notice">Your dashboard is ready. Share your link to start earning. FORGE will activate your code before it can be used at checkout.</p>}
      {error && <p className="aff-error" role="alert">{error}</p>}
      <section className="aff-stats" aria-label="Your earnings"><div><small>Total earned</small><strong>{money(s.earned)}</strong><span>Commission on paid orders</span></div><div><small>Paid to you</small><strong>{money(s.paid)}</strong><span>{pending.length ? money(s.processing) + ' processing' : 'Confirmed payouts'}</span></div><div className="aff-stat-highlight"><small>Awaiting payout</small><strong>{money(s.due)}</strong><span>{dueOrders.length ? dueOrders.length + (dueOrders.length === 1 ? ' order' : ' orders') + ' to pay via Venmo' : 'You’re all caught up'}</span></div><div><small>Paid orders</small><strong>{orders.filter(o => o.paymentStatus === 'paid').length}</strong><span>{a.commission}% commission rate</span></div></section>
      <nav className="aff-tabs" aria-label="Dashboard sections">{[['overview', 'Overview'], ['orders', 'Orders & commission'], ['payouts', 'Payouts'], ['share', 'Share your link']].map(([key, label]) => <button key={key} onClick={() => setTab(key)} className={tab === key ? 'active' : ''} aria-current={tab === key ? 'page' : undefined}>{label}</button>)}</nav>
      {tab === 'overview' && <div className="aff-grid">
        <section className="aff-panel"><div className="aff-panel-head"><div><p className="aff-eyebrow">Your link</p><h2>One link. Your commission.</h2></div><button className="aff-btn aff-btn-light" onClick={() => copy('link', shareUrl)}>{copied === 'link' ? <Check size={16} /> : <Clipboard size={16} />}{copied === 'link' ? 'Link copied' : 'Copy link'}</button></div><div className="aff-link"><span>{shareUrl}</span><button aria-label="Copy referral link" onClick={() => copy('link', shareUrl)}><Clipboard size={16} /></button></div><p className="aff-muted">Your audience gets {a.customerShare}% off when they enter <strong>{a.code}</strong> at checkout. You earn {a.commission}% of the product subtotal before their discount.</p><div className="aff-steps"><div><b>01</b><span><strong>Share</strong>Send your link or code to your audience.</span></div><div><b>02</b><span><strong>They shop</strong>Your code is applied to their order.</span></div><div><b>03</b><span><strong>You earn</strong>Paid orders add commission to your balance.</span></div><div><b>04</b><span><strong>Get paid</strong>FORGE sends your commission by Venmo.</span></div></div></section>
        <section className="aff-panel aff-payout-card"><p className="aff-eyebrow">Your payouts</p><h2>Paid by Venmo.</h2><p className="aff-muted">When a referred order is paid, FORGE gets a reminder to send your commission by Venmo. When it’s sent, your payout appears here with the amount and date.</p><dl><div><dt>Awaiting payout</dt><dd>{money(s.due)}</dd></div><div><dt>Paid to you</dt><dd>{money(s.paid)}</dd></div></dl><button className="aff-btn aff-btn-outline" onClick={() => setTab('payouts')}>View payout history <ArrowUpRight size={15} /></button></section>
        <section className="aff-panel aff-wide"><div className="aff-panel-head"><div><p className="aff-eyebrow">Recent activity</p><h2>Your latest orders</h2></div><button className="aff-btn aff-btn-quiet" onClick={() => setTab('orders')}>All orders <ArrowUpRight size={15} /></button></div>{orders.length ? <div className="aff-table-wrap"><table className="aff-table"><thead><tr><th>Order</th><th>Date</th><th>Product subtotal</th><th>Your commission</th><th>Payout</th></tr></thead><tbody>{orders.slice(0, 5).map(o => <tr key={o.id}><td><strong>#{o.number}</strong><small>{o.items.map(i => i.title).join(', ')}</small></td><td>{date(o.date)}</td><td>{money(o.subtotal)}</td><td><strong>{money(o.commissionCents)}</strong></td><td><span className={'aff-badge aff-badge-' + o.payoutStatus}>{statusLabel[o.payoutStatus] || o.payoutStatus}</span></td></tr>)}</tbody></table></div> : <div className="aff-empty"><p>No referred orders yet.</p><button className="aff-btn aff-btn-outline" onClick={() => setTab('share')}>Get your share link</button></div>}</section>
      </div>}
      {tab === 'orders' && <section className="aff-panel"><p className="aff-eyebrow">Orders & commission</p><h2>Every order, accounted for.</h2><p className="aff-muted">Commission is {a.commission}% of the product subtotal before the customer discount. It’s earned when payment is confirmed. Refunds reduce eligible commission. Pending checkouts aren’t included.</p>{orders.length ? <div className="aff-table-wrap"><table className="aff-table"><thead><tr><th>Order</th><th>Date</th><th>Subtotal</th><th>Customer discount</th><th>Your commission</th><th>Refunded</th><th>Payout</th></tr></thead><tbody>{orders.map(o => <tr key={o.id}><td><strong>#{o.number}</strong><small>{o.items.map(i => i.title).join(', ')}</small></td><td>{date(o.date)}</td><td>{money(o.subtotal)}</td><td>{money(o.discount)}</td><td><strong>{money(o.commissionCents)}</strong></td><td>{money(o.refunded)}</td><td><span className={'aff-badge aff-badge-' + o.payoutStatus}>{statusLabel[o.payoutStatus] || o.payoutStatus}</span></td></tr>)}</tbody></table></div> : <div className="aff-empty"><p>Your first referred order will show up here.</p></div>}</section>}
      {tab === 'payouts' && <section className="aff-panel"><p className="aff-eyebrow">Payouts</p><h2>Your Venmo payouts.</h2><p className="aff-muted">FORGE sends your commission by Venmo. A payout is marked paid after FORGE sends it. If you haven’t received a payout marked paid, contact FORGE with the order number.</p><dl className="aff-payout-list"><div><dt>Awaiting payout</dt><dd>{money(s.due)}</dd></div><div><dt>Paid to you</dt><dd>{money(s.paid)}</dd></div></dl>{payouts.length ? <div className="aff-table-wrap"><table className="aff-table"><thead><tr><th>Date</th><th>Order</th><th>Amount</th><th>Method / reference</th><th>Status</th><th>Received?</th></tr></thead><tbody>{payouts.map(p => { const o = orders.find(o => o.id === p.orderId); return <tr key={p.id}><td>{date(p.paidAt || p.date)}</td><td>{o ? '#' + o.number : '—'}</td><td><strong>{money(p.amountCents)}</strong></td><td>{p.method}<small>{p.reference || 'No reference'}</small></td><td><span className={'aff-badge aff-badge-' + p.status}>{statusLabel[p.status] || p.status}</span></td><td>{p.status === 'paid' ? p.affiliateConfirmedAt ? <span className="aff-received"><Check size={14} /> Received</span> : <button className="aff-btn aff-btn-outline" onClick={() => confirmPayout(p.id)} disabled={Boolean(busy)}>{busy === p.id ? 'Saving…' : 'Confirm received'}</button> : '—'}</td></tr>; })}</tbody></table></div> : <div className="aff-empty"><p>No payouts yet. Your first commission is {money(s.due)} awaiting payout.</p></div>}</section>}
      {tab === 'share' && <div className="aff-grid"><section className="aff-panel aff-wide"><p className="aff-eyebrow">Share your link</p><h2>Make your recommendation count.</h2><p className="aff-muted">Share this link with your audience. The FORGE storefront remembers your code when they shop.</p><div className="aff-link"><span>{shareUrl}</span><button aria-label="Copy referral link" onClick={() => copy('link', shareUrl)}><Clipboard size={16} /></button></div><div className="aff-share-buttons"><button className="aff-btn aff-btn-light" onClick={() => copy('link', shareUrl)}>{copied === 'link' ? <Check size={16} /> : <Clipboard size={16} />}{copied === 'link' ? 'Copied!' : 'Copy referral link'}</button><button className="aff-btn aff-btn-outline" onClick={() => copy('code', a.code)}>{copied === 'code' ? <Check size={16} /> : <Clipboard size={16} />}{copied === 'code' ? 'Code copied!' : 'Copy code: ' + a.code}</button>{typeof navigator.share === 'function' && <button className="aff-btn aff-btn-outline" onClick={() => navigator.share({ title: 'FORGE Men’s Hair Care', text: `Shop FORGE with my code ${a.code} for ${a.customerShare}% off.`, url: shareUrl }).catch(() => {})}>Share…</button>}</div><h3>What your audience gets</h3><p className="aff-muted">{a.customerShare}% off their FORGE order with code <strong>{a.code}</strong>. Free shipping when their product subtotal reaches {money(store.freeShipping)}; otherwise shipping is {money(store.shipping)}. Taxes and shipping are calculated at checkout.</p></section><section className="aff-panel aff-wide"><p className="aff-eyebrow">The collection</p><h2>Products to recommend.</h2><div className="aff-products">{products.map(p => <a key={p.id} href={'/?ref=' + encodeURIComponent(a.code) + '&product=' + encodeURIComponent(p.handle)} className="aff-product"><img src={p.image} alt={p.title} loading="lazy" /><div><strong>{p.title}</strong><span>{money(p.price)}</span></div><ArrowUpRight size={16} /></a>)}</div></section></div>}
      {installAvailable && <section className="aff-install"><Download size={20} /><div><strong>Take your affiliate studio with you.</strong><p>Install this dashboard as an app. Your code and share link are ready whenever you are.</p></div><button className="aff-btn aff-btn-light" onClick={install}>Install app</button></section>}
      <InstallDialog open={installHelp} onClose={closeHelp} />
      <footer className="aff-foot"><span>© {new Date().getFullYear()} {store.name}</span><a href="/">Visit the store <ArrowUpRight size={14} /></a><span>Signed in as {a.email}</span></footer>
    </div>
  </main>;
}
