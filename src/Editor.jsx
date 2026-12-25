import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpRight, Check, Eye, Monitor, Plus, Redo2, RotateCcw, Smartphone, Trash2, Undo2, Upload } from 'lucide-react';
import { api } from './api.js';
import { LOGO_SLOTS, LOGO_TYPES, MAX_ANNOUNCEMENTS, MAX_LOGO_BYTES, PALETTES, paletteColors, previewSettings, validateWebsite, website } from './website.js';

const clone = value => JSON.parse(JSON.stringify(value));
const draftOf = settings => clone(website(settings));
const label = (text, children, hint) => <label className="mer-field"><span>{text}</span>{hint && <small>{hint}</small>}{children}</label>;
const Toggle = ({ checked, onChange, label: name }) => <button type="button" role="switch" aria-checked={checked} aria-label={name} className={'mer-toggle' + (checked ? ' on' : '')} onClick={() => onChange(!checked)}><span /></button>;

function LogoUpload({ slot, value, onUploaded, toast }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const upload = async e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    if (!LOGO_TYPES.includes(file.type)) return toast('Choose a PNG, WebP or JPG logo image.', 'error');
    if (!file.size || file.size > MAX_LOGO_BYTES) return toast('Choose a logo image up to 3 MB.', 'error');
    setBusy(true);
    try {
      const data = await api('/api/uploads/logo', { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
      onUploaded(data.url);
      toast('Logo uploaded. Save changes to publish it.');
    } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  return <div className="mer-logo-slot">
    <div className="mer-logo-thumb"><img src={value} alt={slot.label + ' preview'} /></div>
    <div><strong>{slot.label}</strong><small>{slot.hint}</small>
      <div className="mer-logo-actions"><button type="button" className="mer-btn mer-btn-outline" disabled={busy} onClick={() => input.current?.click()}><Upload size={14} />{busy ? 'Uploading…' : 'Upload image'}</button>
        {value !== '/forge/' + (slot.id === 'icon' ? 'logo.png' : 'wordmark.png') && <button type="button" className="mer-link" onClick={() => onUploaded(slot.id === 'icon' ? '/forge/logo.png' : '/forge/wordmark.png')}>Restore original</button>}
      </div>
      <input ref={input} className="sr-only" type="file" tabIndex={-1} aria-label={'Upload ' + slot.label} accept="image/png,image/webp,image/jpeg" onChange={upload} />
    </div>
  </div>;
}

function Preview({ state, draft, device, toast }) {
  const frame = useRef(null);
  const [height, setHeight] = useState(device === 'mobile' ? 780 : 900);
  const preview = previewSettings(state.settings, draft);
  useEffect(() => {
    const node = frame.current; if (!node) return;
    const resize = () => { const doc = node.contentDocument; if (doc?.documentElement) setHeight(Math.max(device === 'mobile' ? 780 : 900, doc.documentElement.scrollHeight)); };
    resize(); node.addEventListener('load', resize);
    const observer = new ResizeObserver(resize); if (node.contentDocument?.body) observer.observe(node.contentDocument.body);
    return () => { node.removeEventListener('load', resize); observer.disconnect(); };
  }, [device]);
  useEffect(() => {
    const node = frame.current; if (!node) return;
    const send = () => node.contentWindow?.postMessage({ type: 'forge-preview', settings: preview }, window.location.origin);
    send(); node.addEventListener('load', send);
    return () => node.removeEventListener('load', send);
  }, [device, preview]);
  return <div className={'mer-preview-stage ' + device}>
    <div className="mer-preview-toolbar"><span><Eye size={14} /> Live preview <i>Unsaved draft</i></span><span>{device === 'mobile' ? '390 px · Mobile' : 'Desktop'}</span></div>
    <div className="mer-preview-viewport"><iframe ref={frame} key={device} title="Storefront draft preview" src="/?preview=editor" width={device === 'mobile' ? 390 : 1440} height={height} style={{ height: height + 'px' }} /></div>
    <div className="mer-preview-caption"><span>Homepage preview · Header, footer and catalog pages stay in place.</span><a href="/" target="_blank" rel="noopener noreferrer">Open published site <ArrowUpRight size={13} /></a></div>
  </div>;
}

export default function Editor({ state, setState, toast }) {
  const [draft, setDraft] = useState(() => draftOf(state.settings));
  const [tab, setTab] = useState('sections');
  const [device, setDevice] = useState('desktop');
  const [section, setSection] = useState('hero');
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState(null);
  const [saveError, setSaveError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [saved, setSaved] = useState(() => JSON.stringify(draftOf(state.settings)));
  const [history, setHistory] = useState({ past: [], future: [] });
  const latestDraft = useRef(draft); latestDraft.current = draft;
  const savedDraft = useRef(saved); savedDraft.current = saved;
  const dirty = JSON.stringify(draft) !== saved;
  const update = fn => {
    const next = clone(draft); fn(next);
    setDraft(next); setSavedAt(null); setSaveError('');
    setHistory(h => ({ past: [...h.past.slice(-39), clone(draft)], future: [] }));
  };
  const set = (key, value) => update(d => { d[key] = value; });
  const undo = () => { if (!history.past.length) return; setDraft(history.past.at(-1)); setHistory(h => ({ past: h.past.slice(0, -1), future: [clone(draft), ...h.future] })); setSavedAt(null); setSaveError(''); };
  const redo = () => { if (!history.future.length) return; setDraft(history.future[0]); setHistory(h => ({ past: [...h.past, clone(draft)], future: h.future.slice(1) })); setSavedAt(null); setSaveError(''); };
  const save = async () => {
    const error = validateWebsite(draft); if (error) return toast(error, 'error');
    const next = { ...state, settings: previewSettings(state.settings, draft) };
    setSaving(true); setSaveError('');
    try {
      await api('/api/state', { method: 'PUT', body: JSON.stringify(next) });
      const stored = await api('/api/state');
      setState(stored);
      const confirmed = JSON.stringify(draftOf(stored.settings));
      setSaved(confirmed); setSavedAt(Date.now()); setHistory(h => ({ ...h, past: [] })); toast('Changes published to the storefront');
    } catch (err) { setSaveError(err.message); toast(err.message, 'error'); } finally { setSaving(false); }
  };
  useEffect(() => {
    let active = true;
    api('/api/state').then(stored => {
      if (!active) return;
      const confirmed = JSON.stringify(draftOf(stored.settings));
      setState(stored);
      if (JSON.stringify(latestDraft.current) === savedDraft.current) { setDraft(JSON.parse(confirmed)); setSaved(confirmed); }
    }).catch(err => { if (active) setLoadError(err.message); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = e => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const reorder = (i, delta) => update(d => { const j = i + delta; if (j < 0 || j >= d.sections.length) return; [d.sections[i], d.sections[j]] = [d.sections[j], d.sections[i]]; });
  const current = draft.sections.find(s => s.id === section) || draft.sections[0];
  const addAnnouncement = () => update(d => { if (d.announcements.length < MAX_ANNOUNCEMENTS) d.announcements.push({ id: 'message-' + Date.now().toString(36), text: '', enabled: true }); });
  const tabs = [['sections', 'Sections'], ['style', 'Theme'], ['logos', 'Logos'], ['announcements', 'Announcements']];
  return <div className="mer-editor">
    <header className="mer-editor-bar"><div><h1>Website editor</h1><span className={'mer-save-state' + (dirty ? ' dirty' : '')}><i />{saving ? 'Publishing…' : dirty ? 'Unsaved changes' : savedAt ? 'Published just now' : 'All changes saved'}</span></div>
      <div className="mer-editor-actions"><div className="mer-device-switch" role="group" aria-label="Preview size"><button type="button" aria-label="Desktop preview" aria-pressed={device === 'desktop'} onClick={() => setDevice('desktop')}><Monitor size={16} /></button><button type="button" aria-label="Mobile preview" aria-pressed={device === 'mobile'} onClick={() => setDevice('mobile')}><Smartphone size={16} /></button></div>
        <button type="button" className="mer-btn mer-btn-outline" aria-label="Undo" title="Undo" disabled={!history.past.length} onClick={undo}><Undo2 size={15} /></button><button type="button" className="mer-btn mer-btn-outline" aria-label="Redo" title="Redo" disabled={!history.future.length} onClick={redo}><Redo2 size={15} /></button>
        <button type="button" className="mer-btn" disabled={saving || !dirty} onClick={save}><Check size={15} />{saving ? 'Publishing…' : 'Publish changes'}</button></div>
    </header>
    <div className="mer-editor-layout">
      <aside className="mer-editor-controls" aria-label="Website settings">
        <nav className="mer-editor-tabs" aria-label="Editor panels">{tabs.map(([id, text]) => <button type="button" key={id} aria-current={tab === id ? 'true' : undefined} onClick={() => setTab(id)}>{text}{id === 'announcements' && <span>{draft.announcements.filter(a => a.enabled && a.text).length}</span>}</button>)}</nav>
        {tab === 'sections' && <div className="mer-editor-pane">
          <div className="mer-editor-intro"><h2>Homepage sections</h2><p>Select a section to edit it. Use the arrows to change its order.</p></div>
          <ol className="mer-section-order">{draft.sections.map((s, i) => <li key={s.id} className={s.id === current.id ? 'on' : ''}><button type="button" className="mer-section-select" aria-current={s.id === current.id ? 'true' : undefined} onClick={() => setSection(s.id)}><span>{String(i + 1).padStart(2, '0')}</span><strong>{s.label}</strong></button><button type="button" className="mer-icon-action" aria-label={'Move ' + s.label + ' up'} disabled={i === 0} onClick={() => reorder(i, -1)}><ArrowUp size={14} /></button><button type="button" className="mer-icon-action" aria-label={'Move ' + s.label + ' down'} disabled={i === draft.sections.length - 1} onClick={() => reorder(i, 1)}><ArrowDown size={14} /></button><Toggle checked={s.enabled} label={'Show ' + s.label} onChange={v => update(d => { d.sections.find(x => x.id === s.id).enabled = v; })} /></li>)}</ol>
          <section className="mer-editor-fields" aria-label={'Edit ' + current.label}><h2>{current.label}</h2>
            {current.id === 'hero' && <>{label('Headline', <input value={draft.heroHeadline} maxLength={100} onChange={e => set('heroHeadline', e.target.value)} />)}{label('Description', <textarea rows={4} value={draft.heroCopy} maxLength={350} onChange={e => set('heroCopy', e.target.value)} />)}{label('Button label', <input value={draft.heroCta} maxLength={60} onChange={e => set('heroCta', e.target.value)} />)}{label('Featured product', <select value={draft.heroProduct} onChange={e => set('heroProduct', e.target.value)}>{state.products.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select>, 'The button links to this product and the hero shows its first photo.')}</>}
            {current.id === 'products' && <p className="mer-editor-help">Show your published products with prices and Add buttons. The <strong>Shop all</strong> link opens the catalog. To change product names, prices or photos, go to <a href="/admin/products">Products</a>.</p>}
            {current.id === 'routine' && <p className="mer-editor-help">Three photo cards explain the routine: <strong>Prep</strong> with Sea Salt Spray, <strong>Lift</strong> with Texture Powder, then <strong>Shape</strong> with Styling Clay. Each card links to its product.</p>}
            {current.id === 'bundle' && <p className="mer-editor-help">The featured 3-Piece Kit uses the bundle’s saved price, description and stock. Edit those under <a href="/admin/products/forge-routine-3">Products → 3-Piece Kit</a>. The photo and Add button stay in sync.</p>}
            {current.id === 'quiz' && <p className="mer-editor-help">Two questions help shoppers choose a product. The recommendations use your current catalog prices and stock.</p>}
            {current.id === 'faq' && <p className="mer-editor-help">The FAQ covers clay application, the matte finish, washing it out and FORGE’s approach to service. These answers are fixed in this version.</p>}
            {current.id === 'newsletter' && <p className="mer-editor-help">Invite visitors to join the email list. Signups appear under <a href="/admin/customers">Customers</a>. Sending campaigns is not connected yet.</p>}
            {!current.enabled && <p className="mer-editor-help">This section is hidden. Turn it on to show it on the homepage.</p>}
          </section>
        </div>}
        {tab === 'style' && <div className="mer-editor-pane"><div className="mer-editor-intro"><h2>Storefront theme</h2><p>Start with a palette, then fine-tune the colors. Changes apply to the whole storefront.</p></div>
          <div className="mer-palettes">{Object.entries(PALETTES).map(([id, p]) => <button type="button" key={id} aria-pressed={draft.theme === id} onClick={() => update(d => { d.theme = id; d.colors = clone(paletteColors(p)); })}><span className="mer-palette-swatch" style={{ background: p.ink, color: p.text }}><i style={{ background: p.surface }} /><i style={{ background: p.bronze }} /></span>{p.name}{draft.theme === id && <Check size={14} />}</button>)}</div>
          <div className="mer-color-grid">{Object.entries({ ink: 'Page background', surface: 'Section background', raised: 'Raised surfaces', line: 'Borders', text: 'Main text', muted: 'Secondary text', accent: 'Accent text', bronze: 'Bronze accent' }).map(([key, name]) => <label key={key}><span>{name}</span><span className="mer-color-input"><input type="color" aria-label={name} value={draft.colors[key]} onChange={e => update(d => { d.colors[key] = e.target.value; })} /><code>{draft.colors[key]}</code></span></label>)}</div>
          <button type="button" className="mer-btn mer-btn-outline" onClick={() => update(d => { const key = d.theme || 'obsidian'; d.theme = key; d.colors = clone(paletteColors(PALETTES[key])); })}><RotateCcw size={14} />Reset colors to palette</button>
          <p className="mer-editor-help">Keep strong contrast between text and backgrounds. The preview shows the draft; publish when it looks right.</p>
        </div>}
        {tab === 'logos' && <div className="mer-editor-pane"><div className="mer-editor-intro"><h2>Brand logos</h2><p>Upload your own artwork. Your original FORGE logos are kept as a fallback.</p></div>
          {LOGO_SLOTS.map(slot => <LogoUpload key={slot.id} slot={slot} value={draft.logos[slot.id]} onUploaded={url => update(d => { d.logos[slot.id] = url; })} toast={toast} />)}
          <p className="mer-editor-help">The wordmark appears in the header and footer. The square mark is used for the browser tab icon and admin branding. PNG, WebP and JPG accepted, up to 3 MB each. Transparent PNG or WebP works best for dark backgrounds. Uploads are saved immediately; publish to use them on the live site.</p>
        </div>}
        {tab === 'announcements' && <div className="mer-editor-pane"><div className="mer-editor-intro"><h2>Announcement bar</h2><p>Add up to six messages. Only enabled messages with text are shown.</p></div>
          <div className="mer-announcement-list">{draft.announcements.map((a, i) => <div className="mer-announcement" key={a.id}><div className="mer-announcement-head"><strong>Message {i + 1}</strong><Toggle checked={a.enabled} label={'Show announcement ' + (i + 1)} onChange={v => update(d => { d.announcements[i].enabled = v; })} /><button type="button" className="mer-icon-action" aria-label={'Delete announcement ' + (i + 1)} onClick={() => update(d => { d.announcements.splice(i, 1); })}><Trash2 size={14} /></button></div><textarea aria-label={'Announcement ' + (i + 1)} rows={2} maxLength={160} placeholder="Write a short store message" value={a.text} onChange={e => update(d => { d.announcements[i].text = e.target.value; })} /><small>{a.text.length}/160</small></div>)}</div>
          <button type="button" className="mer-btn mer-btn-outline" disabled={draft.announcements.length >= MAX_ANNOUNCEMENTS} onClick={addAnnouncement}><Plus size={14} />Add announcement</button>
          {label('Seconds between messages', <input type="number" aria-label="Seconds between messages" min={3} max={30} step={1} value={draft.announcementSeconds} onChange={e => set('announcementSeconds', Number(e.target.value))} />, '3–30 seconds. Rotation pauses on hover, keyboard focus and when reduced motion is enabled.')}
          <p className="mer-editor-help">Visitors can also step through messages with the previous and next buttons. The first enabled message is used as a static fallback when scripts are unavailable.</p>
        </div>}
      </aside>
      <div className="mer-editor-preview">{loadError && <p className="mer-note" role="alert">Could not refresh the saved design: {loadError}</p>}{saveError && <p className="mer-note" role="alert">Could not publish: {saveError}. Your draft is still here; try again.</p>}<Preview state={state} draft={draft} device={device} /></div>
    </div>
  </div>;
}
