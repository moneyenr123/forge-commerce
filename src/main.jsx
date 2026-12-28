import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, authRequest, clearStore, loadPublicState, useRoute } from './api.js';
import { website } from './website.js';
import Storefront from './Storefront.jsx';
import Admin from './Admin.jsx';
import Affiliate from './Affiliate.jsx';
import './forge.css';
import './meridian.css';
import './editor.css';

function AdminGate() {
  const [auth, setAuth] = useState({ checked: false });
  const [user, setUser] = useState(''); const [password, setPassword] = useState(''); const [error, setError] = useState('');
  useEffect(() => { let active = true; authRequest('/api/auth/session').then(data => { if (active) setAuth({ checked: true, ...data }); }).catch(e => { if (active) setAuth({ checked: true, error: e.message }); }); return () => { active = false; }; }, []);
  if (!auth.checked) return <div className="mer-admin mer-gate"><p>Checking admin access…</p></div>;
  if (!auth.authenticated) return <div className="mer-admin mer-gate"><form className="mer-login" onSubmit={async e => { e.preventDefault(); setError(''); try { const data = await authRequest('/api/auth/login', { method: 'POST', body: JSON.stringify({ user, password }) }); setAuth({ checked: true, ...data }); setPassword(''); } catch (err) { setError(err.message); } }}><div className="mer-brand"><span className="mer-mark">F</span><div><strong>Forge</strong><small>Commerce</small></div></div><h1>Admin sign in</h1><p>Manage the storefront, orders, and inventory.</p><label className="mer-field"><span>Username</span><input name="username" autoComplete="username" required value={user} onChange={e => setUser(e.target.value)} /></label><label className="mer-field"><span>Password</span><input name="password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>{error && <p role="alert">{error}</p>}{auth.error && <p role="alert">{auth.error}</p>}<button className="mer-btn" type="submit">Sign in</button><a className="mer-link" href="/">View storefront</a></form></div>;
  return <AdminStore />;
}
function AdminStore() {
  const [state, setState] = useState(null); const [error, setError] = useState(''); const [toast, setToast] = useState(null);
  useEffect(() => { let active = true; api('/api/state').then(data => { if (active) setState(data); }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 3200); return () => clearTimeout(t); }, [toast]);
  if (error) return <div className="mer-admin mer-gate"><p role="alert">{error}</p><a href="/admin">Try signing in again</a></div>;
  if (!state) return <div className="mer-admin mer-gate"><p>Loading admin…</p></div>;
  const reload = async () => { const data = await api('/api/state'); setState(data); return data; };
  return <Admin state={state} setState={setState} reload={reload} toast={(message, type = '') => setToast({ message, type, id: Date.now() })} />;
}
function App() {
  const r = useRoute(); const isAdmin = r === '/admin' || r.startsWith('/admin/'); const isAffiliate = r === '/affiliate' || r.startsWith('/affiliate/'); const [state, setState] = useState(null); const [toast, setToast] = useState(null); const [hydrated, setHydrated] = useState(false);
  useEffect(() => { let active = true; setHydrated(false); setState(null); clearStore(); if (!isAdmin && !isAffiliate) loadPublicState().then(data => { if (active) { setState(data); setHydrated(true); } }); return () => { active = false; }; }, [isAdmin, isAffiliate]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 3200); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { if (isAffiliate) { document.title = 'Affiliate dashboard · FORGE'; return; } if (!state) return; const p = state.products.find(p => p.handle === r.split('/')[2]); document.title = isAdmin ? 'Forge Commerce · FORGE' : r === '/' ? "FORGE Men's Hair Care" : (p?.title || (r === '/collections/all' ? 'Products' : r === '/checkout' ? 'Checkout' : r.startsWith('/policies/') ? 'FORGE · Policies' : 'FORGE Men\'s Hair Care')); document.documentElement.lang = 'en'; }, [r, state, isAdmin, isAffiliate]);
  useEffect(() => {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(e => console.error('FORGE app setup pending', e.message));
  }, []);
  useEffect(() => { if (!state) return; const icon = website(state.settings).logos.icon; let link = document.querySelector('link[rel="icon"]'); if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); } link.href = icon; }, [state]);
  if (isAdmin) return <AdminGate />;
  if (isAffiliate) return <Affiliate />;
  if (!state || !hydrated) return <div style={{ padding: 40, color: '#eee' }}>Loading FORGE…</div>;
  const notify = (message, type = '') => setToast({ message, type, id: Date.now() });
  return <><Storefront state={state} setState={setState} toast={notify} />{toast && <div className={'toast ' + toast.type} role="status" key={toast.id}>{toast.message}</div>}</>;
}
createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
