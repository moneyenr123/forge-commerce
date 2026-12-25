import { useEffect, useRef, useState } from 'react';
import { seed } from './engine.js';
import { publicState } from './public.js';
let memory = null;
let saving = Promise.resolve();
let csrfToken = '';
export function setCsrfToken(value) { csrfToken = value || ''; }
export function clearStore() { memory = null; }
function headers(options) {
  const result = { 'Content-Type': 'application/json', ...options.headers };
  if (csrfToken) result['X-Forge-CSRF'] = csrfToken;
  return result;
}
export async function authRequest(url, options = {}) {
  const r = await fetch(url, { credentials: 'same-origin', ...options, headers: headers(options) });
  const data = await r.json();
  if (r.status === 401) setCsrfToken('');
  if (!r.ok) throw Error(data.error || 'Request failed');
  if (data.csrfToken !== undefined) setCsrfToken(data.csrfToken);
  return data;
}
export async function loadState() {
  try { const r = await fetch('/api/state', { credentials: 'same-origin' }); if (r.ok) { memory = await r.json(); return memory; } } catch { /* offline */ }
  memory = seed(); return memory;
}
export async function loadPublicState() {
  try { const r = await fetch('/api/state'); if (r.ok) { memory = await r.json(); return memory; } } catch { /* offline */ }
  memory = publicState(seed()); return memory;
}
export function saveState(state) {
  memory = state; const body = JSON.stringify(state);
  saving = saving.catch(() => {}).then(async () => {
    const r = await fetch('/api/state', { method: 'PUT', headers: headers({}), body }); const data = await r.json(); if (!r.ok) { if (r.status === 401) setCsrfToken(''); throw Error(data.error || 'Save failed'); }
  });
  return saving;
}
export async function resetState() { const r = await fetch('/api/reset', { method: 'POST', headers: headers({}) }); const data = await r.json(); if (!r.ok) throw Error(data.error || 'Could not restore the catalog'); memory = data; return memory; }
export function useStore(autosave = true) {
  const [state, setState] = useState(memory); const [saved, setSaved] = useState(0); const [loading, setLoading] = useState(!memory); const skip = useRef(true);
  useEffect(() => { if (!memory) loadState().then(s => { setState(s); setLoading(false); }); }, []);
  useEffect(() => {
    if (!state) return;
    if (skip.current) { skip.current = false; return; }
    if (!autosave) return;
    const t = setTimeout(() => saveState(state).then(() => setSaved(Date.now())), 160);
    return () => clearTimeout(t);
  }, [state, autosave]);
  return [state, setState, saved, loading];
}
export function route() { return window.location.pathname.replace(/\/+$/, '') || '/'; }
export function navigate(to) { if (route() !== to) window.history.pushState({}, '', to); window.dispatchEvent(new Event('forge:route')); window.scrollTo(0, 0); }
export function useRoute() { const [r, setR] = useState(route); useEffect(() => { const fn = () => setR(route()); window.addEventListener('popstate', fn); window.addEventListener('forge:route', fn); return () => { window.removeEventListener('popstate', fn); window.removeEventListener('forge:route', fn); }; }, []); return r; }
export const api = async (url, options = {}) => { const r = await fetch(url, { credentials: 'same-origin', ...options, headers: headers(options) }); const data = await r.json(); if (r.status === 401) setCsrfToken(''); if (!r.ok) throw Object.assign(Error(data.error || 'Request failed'), { status: r.status, code: data.code, rates: data.rates }); return data; };
