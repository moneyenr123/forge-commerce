import test from 'node:test';
import assert from 'node:assert/strict';
import { website, normalizeSettings, previewSettings, validateWebsite, PALETTES, paletteColors, MAX_ANNOUNCEMENTS } from '../src/website.js';
import { seed } from '../src/engine.js';

test('legacy settings inherit the full storefront and retain their announcement', () => {
  const w = website({ announcement: 'Legacy offer' });
  assert.equal(w.announcements.length, 1);
  assert.equal(w.announcements[0].text, 'Legacy offer');
  assert.equal(w.heroHeadline, 'Flat hair? Start here.');
  assert.equal(w.logos.wordmark, '/forge/wordmark.png');
  assert.ok(w.sections.every(s => s.enabled));
  assert.equal(validateWebsite(w), '');
});
test('seed provides three distinct rotating announcements without changing store data', () => {
  const s = seed();
  assert.equal(s.settings.announcements.length, 3);
  assert.equal(new Set(s.settings.announcements.map(a => a.text)).size, 3);
  assert.equal(s.settings.announcementSeconds, 6);
  assert.equal(s.settings.logos.icon, '/forge/logo.png');
  assert.equal(s.products.length, 5);
  assert.equal(s.orders.length, 0);
});
test('preview does not mutate published settings and keeps commerce fields intact', () => {
  const s = seed();
  const draft = website(s.settings);
  draft.heroHeadline = 'Draft only';
  draft.theme = 'espresso';
  draft.colors = { ...PALETTES.espresso };
  draft.announcements[0].text = 'Preview offer';
  const next = previewSettings(s.settings, draft);
  assert.equal(next.heroHeadline, 'Draft only');
  assert.equal(next.theme, 'espresso');
  assert.equal(next.announcement, 'Preview offer');
  assert.equal(next.storeName, s.settings.storeName);
  assert.equal(s.settings.heroHeadline, 'Flat hair? Start here.');
  assert.deepEqual(s.settings.colors, website(s.settings).colors);
});
test('normalization bounds messages, colors, rotation and missing sections', () => {
  const w = website({ announcements: Array.from({ length: 9 }, (_, i) => ({ id: '', text: ` Offer ${i} `, enabled: i !== 0 })), announcementSeconds: 100, colors: { accent: 'bad', text: '#ABCDEF' }, sections: [{ id: 'hero', enabled: false }] });
  assert.equal(w.announcements.length, MAX_ANNOUNCEMENTS);
  assert.equal(w.announcements[0].id, 'message-0');
  assert.equal(w.announcements[0].text, 'Offer 0');
  assert.equal(w.announcements[0].enabled, false);
  assert.equal(w.announcementSeconds, 30);
  assert.equal(w.colors.accent, PALETTES.obsidian.accent);
  assert.equal(w.colors.text, '#abcdef');
  assert.equal(w.sections[0].enabled, false);
  assert.deepEqual(w.sections.map(s => s.id), ['hero']);
  assert.equal(website({}).sections.length, 7);
  const normalized = normalizeSettings({ announcement: 'Old', announcements: [{ text: 'First', enabled: false }, { text: 'Second' }] });
  assert.equal(normalized.announcement, 'Second');
});
test('editor validation catches empty hero, empty messages, bad colors and all-hidden sections', () => {
  const draft = website(seed().settings);
  assert.equal(validateWebsite(draft), '');
  draft.heroHeadline = ' ';
  assert.match(validateWebsite(draft), /hero headline/i);
  draft.heroHeadline = 'Valid';
  draft.announcements[1].text = ' ';
  assert.match(validateWebsite(draft), /announcement/i);
  draft.announcements[1].text = 'Valid';
  draft.announcementSeconds = 2;
  assert.match(validateWebsite(draft), /interval/i);
  draft.announcementSeconds = 6;
  draft.colors.ink = 'red';
  assert.match(validateWebsite(draft), /valid colors/i);
  draft.colors.ink = '#080808';
  draft.sections.forEach(s => { s.enabled = false; });
  assert.match(validateWebsite(draft), /at least one/i);
});
test('every palette selection and color reset produces publishable color-only drafts', () => {
  for (const [id, palette] of Object.entries(PALETTES)) {
    const draft = website(seed().settings);
    draft.theme = id;
    draft.colors = JSON.parse(JSON.stringify(paletteColors(palette)));
    assert.equal(validateWebsite(draft), '', id);
    assert.deepEqual(Object.keys(draft.colors), Object.keys(paletteColors(palette)));
    assert.deepEqual(website(previewSettings(seed().settings, draft)).colors, paletteColors(palette));
    draft.colors.bronze = '#cc8844';
    assert.equal(validateWebsite(draft), '');
    draft.colors = JSON.parse(JSON.stringify(paletteColors(PALETTES[draft.theme])));
    assert.equal(validateWebsite(draft), '');
    assert.equal(draft.colors.bronze, palette.bronze);
  }
});
test('hiding one section or reordering sections keeps the draft publishable', () => {
  const draft = website(seed().settings);
  draft.sections.find(s => s.id === 'faq').enabled = false;
  [draft.sections[0], draft.sections[1]] = [draft.sections[1], draft.sections[0]];
  assert.equal(validateWebsite(draft), '');
  assert.equal(draft.sections.filter(s => s.enabled).length, 6);
  assert.deepEqual(draft.sections.slice(0, 2).map(s => s.id), ['products', 'hero']);
  assert.equal(previewSettings(seed().settings, draft).sections.find(s => s.id === 'faq').enabled, false);
});
test('saved, previewed and normalized settings retain the chosen section order', () => {
  const draft = website(seed().settings);
  [draft.sections[0], draft.sections[1]] = [draft.sections[1], draft.sections[0]];
  for (const settings of [draft, previewSettings(seed().settings, draft), normalizeSettings(draft)]) {
    assert.deepEqual(website(settings).sections.slice(0, 2).map(s => s.id), ['products', 'hero']);
  }
});
