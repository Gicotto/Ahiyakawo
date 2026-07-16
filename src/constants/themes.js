/**
 * Theme registry + apply/persist helpers.
 *
 * Each theme has a `key` (used as `data-theme` attribute value) and a
 * `swatches` array of representative hex values for preview chips.
 *
 * The default theme has `key: null` so no attribute is set and the
 * `:root` rules in index.css apply.
 */

export const THEMES = [
  {
    key:     null,
    name:    'Ocean',
    blurb:   'Teal accent on near-black navy. The original.',
    swatches: ['#080E18', '#162035', '#00C4B4', '#D6EEF0'],
  },
  {
    key:     'jira-dark',
    name:    'Jira Dark',
    blurb:   'Atlassian Design System dark tokens. Cool gray surfaces, brand blue.',
    swatches: ['#1F1F21', '#2B2C2F', '#669DF1', '#CECFD2'],
  },
  {
    key:     'helpdesk-dark',
    name:    'Helpdesk Dark',
    blurb:   'Helpdesk brand purple on deep navy. Derived from Syncfusion tokens.',
    swatches: ['#0c111d', '#161B26', '#7e56d8', '#ffffff'],
  },
];

const STORAGE_KEY = 'app.theme';
const CUSTOM_KEY = 'app.custom_themes';

// The full set of CSS variables a theme defines (in index.css :root order), with
// the default "Ocean" values used to seed a downloadable skeleton.
export const THEME_VARS = [
  { v: '--bg',          def: '#080E18', c: 'page background' },
  { v: '--surface',     def: '#0F1826', c: 'bars / panels' },
  { v: '--card',        def: '#162035', c: 'card background' },
  { v: '--card2',       def: '#1C2A42', c: 'nested card / inputs' },
  { v: '--accent',      def: '#00C4B4', c: 'primary accent' },
  { v: '--soft',        def: '#4DD9CC', c: 'lighter accent' },
  { v: '--glow',        def: 'rgba(0, 196, 180, 0.15)', c: 'accent tint (active chips)' },
  { v: '--text',        def: '#D6EEF0', c: 'primary text' },
  { v: '--muted',       def: '#5A7A8A', c: 'secondary text' },
  { v: '--dim',         def: '#2A3D50', c: 'faint text' },
  { v: '--navy-hi',     def: '#A8C4D4', c: 'high-contrast secondary' },
  { v: '--green',       def: '#3DCF8E', c: 'success' },
  { v: '--amber',       def: '#E8A838', c: 'warning' },
  { v: '--rose',        def: '#E05C6A', c: 'error / danger' },
  { v: '--border',      def: 'rgba(0, 196, 180, 0.10)', c: 'default border' },
  { v: '--border-med',  def: 'rgba(0, 196, 180, 0.20)', c: 'medium border' },
  { v: '--border-hi',   def: 'rgba(0, 196, 180, 0.30)', c: 'strong border' },
  { v: '--rose-subtle', def: 'rgba(224, 92, 106, 0.13)', c: 'error bg' },
  { v: '--rose-border', def: 'rgba(224, 92, 106, 0.25)', c: 'error border' },
  { v: '--green-subtle', def: 'rgba(61, 207, 142, 0.12)', c: 'success bg' },
  { v: '--amber-subtle', def: 'rgba(232, 168, 56, 0.14)', c: 'warning bg' },
  { v: '--dim-subtle',  def: 'rgba(42, 61, 80, 0.60)', c: 'faint bg' },
  { v: '--hover',       def: 'rgba(0, 196, 180, 0.08)', c: 'hover bg' },
  { v: '--hover-med',   def: 'rgba(0, 196, 180, 0.12)', c: 'hover bg (stronger)' },
];

export function slugify(name) {
  return 'custom-' + String(name || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function getCustomThemes() {
  try { return JSON.parse(localStorage.getItem(CUSTOM_KEY) || '[]'); } catch { return []; }
}

// Render all stored custom themes into a single injected <style> so their
// html[data-theme="custom-…"] rules exist at runtime.
export function injectCustomThemes() {
  const css = getCustomThemes().map((t) => {
    const body = THEME_VARS
      .filter(({ v }) => t.vars && t.vars[v])
      .map(({ v }) => `  ${v}: ${t.vars[v]};`)
      .join('\n');
    return `html[data-theme="${t.key}"] {\n${body}\n}`;
  }).join('\n\n');
  let el = document.getElementById('custom-themes-style');
  if (!el) { el = document.createElement('style'); el.id = 'custom-themes-style'; document.head.appendChild(el); }
  el.textContent = css;
}

export function saveCustomTheme(name, vars) {
  const key = slugify(name);
  const list = getCustomThemes().filter((t) => t.key !== key);
  list.push({ key, name: String(name).trim(), vars });
  try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(list)); } catch {}
  injectCustomThemes();
  return key;
}

export function deleteCustomTheme(key) {
  const list = getCustomThemes().filter((t) => t.key !== key);
  try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(list)); } catch {}
  injectCustomThemes();
}

// Build a downloadable skeleton CSS file seeded with the default values.
export function generateSkeletonCss(name) {
  const key = slugify(name || 'My Theme');
  const lines = THEME_VARS.map(({ v, def, c }) => `  ${v}: ${def};  /* ${c} */`);
  return `/* Custom theme: ${String(name || 'My Theme').trim()}\n`
    + `   Edit the color values below, then upload this file in Settings → Theme.\n`
    + `   Keep the selector and the variable names exactly as-is. */\n`
    + `html[data-theme="${key}"] {\n${lines.join('\n')}\n}\n`;
}

// Pull --var: value; pairs (and an optional "Custom theme: NAME" comment) from text.
export function parseThemeCss(text) {
  const vars = {};
  const re = /(--[\w-]+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(text))) vars[m[1].trim()] = m[2].trim();
  const nameMatch = text.match(/Custom theme:\s*(.+)/);
  return { vars, name: nameMatch ? nameMatch[1].trim() : null };
}

export function applyTheme(key) {
  if (key) {
    document.documentElement.setAttribute('data-theme', key);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  try { localStorage.setItem(STORAGE_KEY, key || ''); } catch {}
}

export function loadTheme() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v && v.length ? v : null;
  } catch { return null; }
}

export function currentThemeKey() {
  const attr = document.documentElement.getAttribute('data-theme');
  return attr || null;
}
