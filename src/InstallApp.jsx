import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import './install.css';

export function useInstall() {
  const [prompt, setPrompt] = useState(null);
  const [installed, setInstalled] = useState(() => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const available = e => { e.preventDefault(); setPrompt(e); };
    const done = () => { setInstalled(true); setPrompt(null); };
    window.addEventListener('beforeinstallprompt', available);
    window.addEventListener('appinstalled', done);
    return () => { window.removeEventListener('beforeinstallprompt', available); window.removeEventListener('appinstalled', done); };
  }, []);
  const install = async () => {
    if (!prompt) { setHelp(true); return; }
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice.outcome === 'accepted') setInstalled(true);
    setPrompt(null);
  };
  return { available: !installed, install, help, closeHelp: () => setHelp(false) };
}

export function InstallDialog({ open, onClose }) {
  const [ios, setIos] = useState(false);
  useEffect(() => {
    setIos(/iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  }, []);
  useEffect(() => {
    if (!open) return;
    const key = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open, onClose]);
  if (!open) return null;
  return <div className="forge-install-backdrop" onClick={onClose}><section className="forge-install-dialog" role="dialog" aria-modal="true" aria-labelledby="forge-install-title" onClick={e => e.stopPropagation()}><button className="forge-install-close" aria-label="Close install instructions" onClick={onClose}><X size={18} /></button><img src="/forge/pwa/icon-192.png" alt="" /><h2 id="forge-install-title">Install FORGE on your device</h2><p>Open FORGE from your home screen or desktop, with fewer distractions and no app store needed.</p>{ios ? <ol><li>Open this page in <strong>Safari</strong>.</li><li>Tap the <strong>Share</strong> button.</li><li>Choose <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li></ol> : <ol><li>Open your browser’s menu.</li><li>Choose <strong>Install app</strong> or <strong>Add to Home Screen</strong>.</li><li>Confirm <strong>Install</strong>. On Chrome or Edge, look for the install icon in the address bar.</li></ol>}<button className="forge-install-done" onClick={onClose}>Got it</button></section></div>;
}

export default function InstallApp({ affiliate = false, compact = false }) {
  const { available, install, help, closeHelp } = useInstall();
  useEffect(() => {
    if (!affiliate) return;
    const listener = () => install();
    window.addEventListener('forge:install', listener);
    return () => window.removeEventListener('forge:install', listener);
  }, [affiliate, install]);
  if (!available) return null;
  return <><button className={compact ? 'forge-install-button forge-install-compact' : 'forge-install-button'} onClick={install}><Download size={15} />{compact ? 'Install app' : 'Install FORGE app'}</button><InstallDialog open={help} onClose={closeHelp} /></>;
}
