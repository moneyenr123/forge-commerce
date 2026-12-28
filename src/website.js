// Storefront presentation only. Existing stores inherit these defaults when a field is missing.
export const SECTION_DEFAULTS = [
  { id: 'hero', label: 'Hero', enabled: true },
  { id: 'products', label: 'Product collection', enabled: true },
  { id: 'routine', label: 'Three-step routine', enabled: true },
  { id: 'bundle', label: 'Featured bundle', enabled: true },
  { id: 'quiz', label: 'Routine quiz', enabled: true },
  { id: 'faq', label: 'FAQ', enabled: true },
  { id: 'newsletter', label: 'Email signup', enabled: true }
];
export const PALETTES = {
  obsidian: { name: 'Obsidian', ink: '#080808', surface: '#121212', raised: '#1a1a1a', line: '#2c2c2c', text: '#f7f7f5', muted: '#a9a9a5', accent: '#e9e3d5', bronze: '#b6a48c' },
  graphite: { name: 'Graphite', ink: '#101418', surface: '#171d23', raised: '#202830', line: '#35414d', text: '#f4f7fa', muted: '#b2bfcc', accent: '#e7edf4', bronze: '#a5bdd3' },
  espresso: { name: 'Espresso', ink: '#100d0b', surface: '#1b1612', raised: '#261e18', line: '#3e3229', text: '#faf4ed', muted: '#c3b5a6', accent: '#f2e2cd', bronze: '#c6a17f' }
};
export const paletteColors = palette => Object.fromEntries(Object.entries(palette).filter(([key]) => key !== 'name'));
export const LOGO_SLOTS = [
  { id: 'wordmark', label: 'Header & footer wordmark', hint: 'Wide logo on a transparent background. PNG, WebP or JPG, up to 3 MB.' },
  { id: 'icon', label: 'Square brand mark', hint: 'Square logo or monogram. Used in the admin and as the favicon.' }
];
export const LOGO_TYPES = ['image/png', 'image/webp', 'image/jpeg'];
export const MAX_LOGO_BYTES = 3 * 1024 * 1024;
export const MAX_ANNOUNCEMENTS = 6;
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value || '') ? value.toLowerCase() : fallback;
export function website(settings = {}) {
  const s = settings;
  const palette = PALETTES[s.theme] || PALETTES.obsidian;
  const announcements = (Array.isArray(s.announcements) ? s.announcements : [{ id: 'shipping', text: s.announcement || 'Free U.S. ground shipping on orders $70+', enabled: true }])
    .slice(0, MAX_ANNOUNCEMENTS).map((a, i) => ({ id: clean(a.id, 48) || 'message-' + i, text: clean(a.text, 160), enabled: a.enabled !== false }));
  const supplied = Array.isArray(s.sections) ? s.sections : [];
  const known = supplied.filter(x => SECTION_DEFAULTS.some(d => d.id === x.id));
  const custom = supplied.filter(x => !SECTION_DEFAULTS.some(d => d.id === x.id));
  const sections = [
    ...(known.length ? known : SECTION_DEFAULTS).map(x => ({ ...SECTION_DEFAULTS.find(d => d.id === x.id), enabled: x.enabled !== false })),
    ...custom.map(x => ({ ...x, enabled: x.enabled !== false }))
  ];
  return {
    announcements,
    announcementSeconds: Math.min(30, Math.max(3, Number.isFinite(Number(s.announcementSeconds)) ? Number(s.announcementSeconds) : 6)),
    logos: { wordmark: s.logos?.wordmark || '/forge/wordmark.png', icon: s.logos?.icon || '/forge/logo.png' },
    theme: PALETTES[s.theme] ? s.theme : 'obsidian',
    colors: Object.fromEntries(Object.entries(paletteColors(palette)).map(([k, fallback]) => [k, color(s.colors?.[k], fallback)])),
    sections,
    heroHeadline: clean(s.heroHeadline, 100) || 'Flat hair? Start here.',
    heroCopy: clean(s.heroCopy, 350) || 'A three-step kit for lift and matte texture on short hair. Spray for grip, powder for lift, clay for hold.',
    heroCta: clean(s.heroCta, 60) || 'Shop the 3-Piece Kit',
    heroProduct: s.heroProduct || 'forge-routine-3'
  };
}
export function normalizeSettings(settings) {
  const w = website(settings);
  const integrations = { stripe: false, shipping: false, email: false, ...settings.integrations };
  const parcel = { ...(settings.parcel || {}) };
  for (const key of ['length', 'width', 'height']) parcel[key] = Number.isFinite(Number(parcel[key])) && Number(parcel[key]) > 0 ? Number(parcel[key]) : { length: 8, width: 6, height: 4 }[key];
  parcel.weightOz = Number.isFinite(Number(parcel.weightOz)) && Number(parcel.weightOz) > 0 ? Number(parcel.weightOz) : 12;
  if (parcel.street1 && parcel.city && parcel.state && parcel.zip) parcel.street1 = clean(parcel.street1, 100); else parcel.street1 = '1 Test Street';
  parcel.city = clean(parcel.city, 80) || 'Monroe'; parcel.state = clean(parcel.state, 2).toUpperCase() || 'CT'; parcel.zip = clean(parcel.zip, 10) || '06468';
  return { ...settings, ...w, integrations, parcel, affiliateVenmo: clean(settings.affiliateVenmo, 31) || '@Matthew-Lanziero', announcement: w.announcements.find(a => a.enabled && a.text)?.text || w.announcements[0]?.text || '' };
}
export function previewSettings(settings, draft) {
  return normalizeSettings({ ...settings, ...draft, theme: draft.theme, colors: draft.colors, logos: draft.logos, announcements: draft.announcements, sections: draft.sections, announcementSeconds: draft.announcementSeconds });
}
export function validateWebsite(draft) {
  const w = website(draft);
  if (!draft.heroHeadline?.trim() || !draft.heroCopy?.trim() || !draft.heroCta?.trim()) return 'Add a hero headline, description and button label.';
  if (draft.heroHeadline.trim().length > 100 || draft.heroCopy.trim().length > 350 || draft.heroCta.trim().length > 60) return 'Hero text is too long. Use up to 100 headline, 350 description and 60 button characters.';
  if (!Number.isFinite(Number(draft.announcementSeconds)) || Number(draft.announcementSeconds) < 3 || Number(draft.announcementSeconds) > 30) return 'Choose an announcement interval from 3 to 30 seconds.';
  if (draft.announcements.length > MAX_ANNOUNCEMENTS || draft.announcements.some(a => !clean(a.text, 160) || clean(a.text, 160).length > 160)) return 'Each announcement needs 1–160 characters. Up to 6 announcements are allowed.';
  if (!draft.sections.some(s => s.enabled)) return 'Keep at least one homepage section visible.';
  if (Object.values(draft.colors).some(v => !/^#[0-9a-f]{6}$/i.test(v))) return 'Choose valid colors for the storefront.';
  if (Object.values(draft.logos).some(v => !/^\/(?!\/)[a-z0-9/_.-]+$/i.test(v))) return 'Choose a valid logo image.';
  return '';
}
