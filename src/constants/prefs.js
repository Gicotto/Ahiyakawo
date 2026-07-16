// User-tunable preferences persisted in localStorage.

export const REFRESH_KEY = 'status_refresh_min';
export const REFRESH_OPTIONS = [1, 2, 5, 10, 15, 30]; // minutes
export const DEFAULT_REFRESH_MIN = 10;
export const REFRESH_EVENT = 'status-refresh-changed';

export function getRefreshMin() {
  const v = parseInt(localStorage.getItem(REFRESH_KEY), 10);
  return REFRESH_OPTIONS.includes(v) ? v : DEFAULT_REFRESH_MIN;
}

export function setRefreshMin(min) {
  localStorage.setItem(REFRESH_KEY, String(min));
  window.dispatchEvent(new Event(REFRESH_EVENT));
}

// App-wide UI zoom (scales the whole interface), tracked SEPARATELY per window
// mode: 'normal' (windowed), 'fullscreen', and 'focus'. Applied via root CSS zoom.
export const APP_ZOOM_EVENT = 'app-zoom-changed';
export const APP_ZOOM_MIN = 0.5;
export const APP_ZOOM_MAX = 2.0;
export const DEFAULT_APP_ZOOM = 1.0;
export const APP_ZOOM_MODES = ['normal', 'fullscreen', 'focus'];
const APP_ZOOM_KEYS = { normal: 'app_zoom_normal', fullscreen: 'app_zoom_fullscreen', focus: 'app_zoom_focus' };

export function getAppZoom(mode = 'normal') {
  const key = APP_ZOOM_KEYS[mode] || APP_ZOOM_KEYS.normal;
  let v = parseFloat(localStorage.getItem(key));
  if (!Number.isFinite(v)) v = parseFloat(localStorage.getItem('app_zoom')); // migrate legacy single value
  return Number.isFinite(v) && v >= APP_ZOOM_MIN && v <= APP_ZOOM_MAX ? v : DEFAULT_APP_ZOOM;
}

export function setAppZoom(mode, zoom) {
  const key = APP_ZOOM_KEYS[mode] || APP_ZOOM_KEYS.normal;
  const clamped = Math.min(APP_ZOOM_MAX, Math.max(APP_ZOOM_MIN, Math.round(zoom * 20) / 20));
  localStorage.setItem(key, String(clamped));
  window.dispatchEvent(new Event(APP_ZOOM_EVENT));
  return clamped;
}

// Keyboard shortcuts — rebindable. Ctrl and Cmd are treated as the same "Ctrl".
export const KEYBINDS_EVENT = 'keybinds-changed';
export const KEYBIND_ACTIONS = [
  { id: 'focusMode',     label: 'Focus mode',        desc: 'Hide the sidebar + status bar and go fullscreen', def: 'F' },
  { id: 'fullscreen',    label: 'Fullscreen',        desc: 'Toggle windowed / fullscreen window',              def: 'F11' },
  { id: 'toggleSidebar', label: 'Toggle sidebar',    desc: 'Collapse / show the left navigation sidebar',      def: 'Ctrl+B' },
  { id: 'toggleFooter',  label: 'Toggle status bar', desc: 'Collapse / show the bottom status bar',            def: 'Ctrl+J' },
];
// Fixed (not rebindable) — shown for reference only.
export const KEYBIND_FIXED = [
  { keys: 'Ctrl +',  desc: 'Zoom in' },
  { keys: 'Ctrl -',  desc: 'Zoom out' },
  { keys: 'Ctrl 0',  desc: 'Reset zoom' },
  { keys: 'Esc',     desc: 'Exit focus mode' },
];
const KEYBINDS_KEY = 'keybinds';

export function getKeybinds() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEYBINDS_KEY) || '{}'); } catch { saved = {}; }
  const out = {};
  KEYBIND_ACTIONS.forEach(a => { out[a.id] = saved[a.id] || a.def; });
  return out;
}
export function setKeybind(id, combo) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEYBINDS_KEY) || '{}'); } catch { saved = {}; }
  saved[id] = combo;
  localStorage.setItem(KEYBINDS_KEY, JSON.stringify(saved));
  window.dispatchEvent(new Event(KEYBINDS_EVENT));
}
export function resetKeybinds() {
  localStorage.removeItem(KEYBINDS_KEY);
  window.dispatchEvent(new Event(KEYBINDS_EVENT));
}
// Normalize a keydown event to a combo string (Ctrl/Cmd → "Ctrl"). Returns null
// for a bare modifier press.
export function comboFromEvent(e) {
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) return null;
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let key = e.key;
  if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();
  parts.push(key);
  return parts.join('+');
}

// Chrome layout — persist whether the sidebar / footer are collapsed.
const SIDEBAR_COLLAPSED_KEY = 'sidebar_collapsed';
const FOOTER_COLLAPSED_KEY  = 'footer_collapsed';

export function getSidebarCollapsed() { return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'; }
export function setSidebarCollapsed(v) { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, v ? '1' : '0'); }
export function getFooterCollapsed() { return localStorage.getItem(FOOTER_COLLAPSED_KEY) === '1'; }
export function setFooterCollapsed(v) { localStorage.setItem(FOOTER_COLLAPSED_KEY, v ? '1' : '0'); }

// Window display mode — persists whether the app launches/stays fullscreen.
export const DISPLAY_MODE_KEY = 'display_mode';
export const DISPLAY_EVENT = 'display-mode-changed';

export function getDisplayMode() {
  return localStorage.getItem(DISPLAY_MODE_KEY) === 'fullscreen' ? 'fullscreen' : 'windowed';
}

export function setDisplayMode(mode) {
  localStorage.setItem(DISPLAY_MODE_KEY, mode === 'fullscreen' ? 'fullscreen' : 'windowed');
  window.dispatchEvent(new Event(DISPLAY_EVENT));
}
