import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { check as checkUpdate } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { getVersion } from '@tauri-apps/api/app';
import { Card } from './Card';
import { CardHeader } from './Card';
import { T } from '../constants/theme';
import { THEMES, applyTheme, currentThemeKey, getCustomThemes, saveCustomTheme, deleteCustomTheme, generateSkeletonCss, parseThemeCss, slugify } from '../constants/themes';
import { REFRESH_OPTIONS, getRefreshMin, setRefreshMin, getDisplayMode, setDisplayMode, getAppZoom, setAppZoom, APP_ZOOM_MIN, APP_ZOOM_MAX, DEFAULT_APP_ZOOM, APP_ZOOM_MODES } from '../constants/prefs';
import { KeybindsPanel } from './KeybindsPanel';
import { FeedbackModal } from './FeedbackModal';

export function SettingsView({ stores, devices, setStores, setDevices, ahiyakawoUser, setAhiyakawoUser, setConfigStatus, setConfigMessage, clearSelection, addLog, onLogout }) {
  const [cacheStatus, setCacheStatus] = useState({});
  const [hoveredBtn, setHoveredBtn] = useState(null);
  const [showFeedback, setShowFeedback] = useState(false);

  // ── Keyring credentials (one row per stored login) ───────────────────
  // Each service normalizes its has/clear command into { check → identity|null, clear }.
  const keyringServices = [
    { id: 'ahiyakawo', name: 'Ahiyakawo API Key', detail: 'Ahiyakawo API key (per username).',
      check: async () => { const u = (ahiyakawoUser || '').trim() || 'default'; const r = await invoke('has_ahiyakawo_key', { username: u }); return r.success ? u : null; },
      clear: () => { const u = (ahiyakawoUser || '').trim() || 'default'; return invoke('clear_ahiyakawo_key', { username: u }); } },
    { id: 'moms', name: 'Cloud Oms', detail: 'cloud.example-oms.com login.',
      check: async () => { const r = await invoke('pos_has_moms_credentials'); return r.has_credentials ? (r.username || '(saved)') : null; },
      clear: () => invoke('pos_clear_moms_credentials') },
    { id: 'pbx', name: 'PBX (SNET)', detail: 'pbx.example.net login.',
      check: async () => { const r = await invoke('snet_has_credentials'); return r.success ? r.message : null; },
      clear: () => invoke('snet_clear_credentials') },
    { id: 'smartice', name: 'SmartICE', detail: 'mysmartice.com login.',
      check: async () => { const r = await invoke('smartice_has_credentials'); return r.has_credentials ? (r.username || '(saved)') : null; },
      clear: () => invoke('smartice_clear_credentials') },
    { id: 'expandshare', name: 'ExpandShare', detail: 'app.expandshare.com login.',
      check: async () => { const r = await invoke('expandshare_has_credentials'); return r.success ? r.message : null; },
      clear: () => invoke('expandshare_clear_credentials') },
    { id: 'ecobee', name: 'ecobee SmartBuildings', detail: 'sb.ecobee.com login.',
      check: async () => { const r = await invoke('ecobee_has_credentials'); return r.success ? r.message : null; },
      clear: () => invoke('ecobee_clear_credentials') },
  ];
  const [keyring, setKeyring] = useState({}); // id -> { identity, status }

  const refreshKeyring = useCallback(async () => {
    const entries = await Promise.all(keyringServices.map(async (s) => {
      try { return [s.id, { identity: await s.check() }]; }
      catch { return [s.id, { identity: null }]; }
    }));
    setKeyring(Object.fromEntries(entries));
  }, [ahiyakawoUser]); // eslint-disable-line

  useEffect(() => { refreshKeyring(); }, [refreshKeyring]);

  const clearKeyringService = async (s) => {
    try {
      const r = await s.clear();
      const ok = r?.success !== false;
      setKeyring((k) => ({ ...k, [s.id]: { identity: ok ? null : k[s.id]?.identity, status: { ok, msg: ok ? 'Cleared' : (r?.message || 'Failed') } } }));
      addLog?.(ok ? `${s.name} credentials cleared` : `${s.name} clear failed: ${r?.message}`, ok ? 'success' : 'error');
    } catch (e) {
      setKeyring((k) => ({ ...k, [s.id]: { ...k[s.id], status: { ok: false, msg: String(e?.message ?? e) } } }));
    }
  };

  const clearAllKeyrings = async () => {
    for (const s of keyringServices) { await clearKeyringService(s); }
  };
  const [themeKey, setThemeKey] = useState(() => currentThemeKey());
  const [refreshMin, setRefreshMinState] = useState(() => getRefreshMin());

  const chooseRefresh = (min) => {
    setRefreshMin(min);
    setRefreshMinState(min);
    addLog?.(`Status Board refresh set to ${min} min`, 'success');
  };

  const [displayMode, setDisplayModeState] = useState(() => getDisplayMode());
  const chooseDisplay = (m) => { setDisplayMode(m); setDisplayModeState(m); addLog?.(`Display mode: ${m}`, 'success'); };

  const [appZooms, setAppZooms] = useState(() => ({
    normal: getAppZoom('normal'), fullscreen: getAppZoom('fullscreen'), focus: getAppZoom('focus'),
  }));
  const chooseAppZoom = (mode, z) => { const c = setAppZoom(mode, z); setAppZooms((s) => ({ ...s, [mode]: c })); };
  const ZOOM_MODE_LABELS = { normal: 'Normal (windowed)', fullscreen: 'Fullscreen', focus: 'Focus mode' };

  // ── Application updates ──────────────────────────────────────────────
  const [appVersion, setAppVersion] = useState('');
  const [upd, setUpd] = useState({ state: 'idle' }); // idle|checking|uptodate|available|downloading|error
  useEffect(() => { getVersion().then(setAppVersion).catch(() => {}); }, []);

  const checkForUpdate = async () => {
    setUpd({ state: 'checking' });
    try {
      const update = await checkUpdate();
      if (update) {
        setUpd({ state: 'available', version: update.version, update });
        addLog?.(`Update available: v${update.version}`, 'success');
      } else {
        setUpd({ state: 'uptodate' });
        addLog?.('App is up to date', 'success');
      }
    } catch (e) {
      const msg = String(e?.message ?? e);
      setUpd({ state: 'error', message: msg });
      addLog?.(`Update check failed: ${msg}`, 'error');
    }
  };

  const installUpdate = async () => {
    if (!upd.update) return;
    setUpd((p) => ({ ...p, state: 'downloading' }));
    try {
      addLog?.(`Downloading update v${upd.version}…`);
      await upd.update.downloadAndInstall();
      addLog?.('Update installed — relaunching…', 'success');
      await relaunch();
    } catch (e) {
      const msg = String(e?.message ?? e);
      setUpd({ state: 'error', message: msg });
      addLog?.(`Update install failed: ${msg}`, 'error');
    }
  };

  const [customThemes, setCustomThemes] = useState(() => getCustomThemes());
  const [customName, setCustomName] = useState('');
  const [themeMsg, setThemeMsg] = useState(null);

  const allThemes = [
    ...THEMES,
    ...customThemes.map((t) => ({
      key: t.key, name: t.name, blurb: 'Custom theme', custom: true,
      swatches: [t.vars['--bg'], t.vars['--card'], t.vars['--accent'], t.vars['--text']].filter(Boolean),
    })),
  ];

  const chooseTheme = (key) => {
    applyTheme(key);
    setThemeKey(key);
    addLog?.(`Theme set to ${allThemes.find(t => t.key === key)?.name || 'default'}`, 'success');
  };

  const downloadSkeleton = () => {
    const name = customName.trim() || 'My Theme';
    const blob = new Blob([generateSkeletonCss(name)], { type: 'text/css' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${slugify(name).replace(/^custom-/, '') || 'theme'}.css`; a.click();
    URL.revokeObjectURL(url);
    setThemeMsg({ ok: true, text: `Skeleton for “${name}” downloaded — edit the colors and upload it.` });
  };

  const uploadTheme = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const { vars, name } = parseThemeCss(text);
      if (Object.keys(vars).length < 5) {
        setThemeMsg({ ok: false, text: 'No theme variables found in that file.' });
      } else {
        const themeName = name || file.name.replace(/\.css$/i, '');
        const key = saveCustomTheme(themeName, vars);
        setCustomThemes(getCustomThemes());
        chooseTheme(key);
        setThemeMsg({ ok: true, text: `Custom theme “${themeName}” added and applied.` });
      }
    } catch (err) {
      setThemeMsg({ ok: false, text: String(err) });
    }
    e.target.value = '';
  };

  const removeCustomTheme = (key) => {
    deleteCustomTheme(key);
    setCustomThemes(getCustomThemes());
    if (themeKey === key) chooseTheme(null);
  };

  const descStyle   = { fontSize: '0.78rem', color: T.muted, lineHeight: 1.5, margin: 0 };
  const ghostBtn    = { padding: '7px 15px', borderRadius: '7px', background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, color: T.rose, fontWeight: 500, fontSize: '0.8rem', cursor: 'pointer', alignSelf: 'flex-start', transition: 'filter 0.15s, transform 0.15s, box-shadow 0.15s' };
  const primaryBtn  = { padding: '7px 15px', borderRadius: '7px', background: T.rose, border: 'none', color: '#fff', fontWeight: 600, fontSize: '0.8rem', cursor: 'pointer', alignSelf: 'flex-start', transition: 'filter 0.15s, transform 0.15s, box-shadow 0.15s' };
  const hoverStyle  = { filter: 'brightness(0.85)', transform: 'translateY(-1px)', boxShadow: '0 4px 12px rgba(0,0,0,0.35)' };
  const btnProps    = (key) => ({ onMouseEnter: () => setHoveredBtn(key), onMouseLeave: () => setHoveredBtn(null) });
  const statusText  = (key) => cacheStatus[key] ? (
    <span style={{ fontSize: '0.78rem', color: cacheStatus[key].ok ? T.green : T.rose, marginTop: '2px' }}>
      {cacheStatus[key].msg}
    </span>
  ) : null;
  const setStatus   = (key, ok, msg) => setCacheStatus((prev) => ({ ...prev, [key]: { ok, msg } }));

  const clearDiskCache = async () => {
    try {
      addLog?.('Clearing disk cache…');
      const result = await invoke('clear_disk_cache');
      setStatus('disk', result.success, result.message);
      addLog?.(result.success ? 'Disk cache cleared' : `Disk cache clear failed: ${result.message}`, result.success ? 'success' : 'error');
    } catch (e) {
      const msg = String(e?.message ?? e);
      setStatus('disk', false, msg);
      addLog?.(`Disk cache clear error: ${msg}`, 'error');
    }
  };

  const clearMemoryCache = () => {
    setStores({});
    setDevices({});
    if (clearSelection) clearSelection();
    setStatus('memory', true, 'In-memory store and device data cleared.');
    addLog?.('In-memory store & device data cleared', 'success');
  };

  const clearLocalStorage = () => {
    localStorage.removeItem('ahiyakawo_user');
    setAhiyakawoUser('');
    setStatus('local', true, 'Username removed from localStorage.');
    addLog?.('Saved username removed from localStorage', 'success');
  };

  const clearAll = async () => {
    addLog?.('Clearing all caches and logging out…', 'warn');
    await clearDiskCache();
    clearMemoryCache();
    await clearAllKeyrings();
    clearLocalStorage();
    setConfigStatus('idle');
    setConfigMessage('');
    addLog?.('All caches cleared — app reset to logged-out state', 'success');
  };

  const [section, setSection] = useState('appearance');
  const CATEGORIES = [
    { id: 'appearance', label: 'Appearance' },
    { id: 'interface',  label: 'Interface' },
    { id: 'data',       label: 'Data & Cache' },
    { id: 'account',    label: 'Account' },
    { id: 'about',      label: 'About & Updates' },
  ];

  return (
    <div style={{ width: '100%', display: 'flex', alignItems: 'stretch', border: `0.5px solid ${T.border}`, borderRadius: '14px', overflow: 'hidden', background: T.surface }}>
      {/* Category rail — a real sidebar inside the panel */}
      <aside style={{ width: '176px', flexShrink: 0, display: 'flex', flexDirection: 'column', gap: '2px', background: T.bg, borderRight: `0.5px solid ${T.border}`, padding: '14px 10px' }}>
        {CATEGORIES.map(c => {
          const active = section === c.id;
          return (
            <button key={c.id} onClick={() => setSection(c.id)}
              style={{ position: 'relative', textAlign: 'left', padding: '9px 12px 9px 14px', borderRadius: '8px', border: 'none', cursor: 'pointer',
                background: active ? `${T.accent}1f` : 'transparent', color: active ? T.accent : T.muted,
                fontWeight: active ? 700 : 500, fontSize: '0.85rem', transition: 'background 0.15s, color 0.15s' }}
              onMouseEnter={e => { if (!active) e.currentTarget.style.background = T.hover; }}
              onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}>
              {active && <span style={{ position: 'absolute', left: 0, top: '8px', bottom: '8px', width: '2px', borderRadius: '0 2px 2px 0', background: T.accent }} />}
              {c.label}
            </button>
          );
        })}
      </aside>

      {/* Content */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '16px', padding: '18px', boxSizing: 'border-box' }}>
      {section === 'about' && (<>
      <Card>
        <CardHeader title="Application Updates" subtitle="Checks GitHub Releases for a newer signed build and installs it." />
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginTop: '4px' }}>
          <span style={{ fontFamily: 'monospace', fontSize: '0.85rem', color: T.text, padding: '5px 10px', borderRadius: '7px', background: T.card2, border: `0.5px solid ${T.border}` }}>
            Current: v{appVersion || '—'}
          </span>
          {upd.state === 'available' ? (
            <button
              style={{ ...primaryBtn, background: T.accent, color: '#05181A', ...(hoveredBtn === 'upd' ? hoverStyle : {}) }}
              {...btnProps('upd')}
              onClick={installUpdate}
            >
              Install v{upd.version} &amp; Relaunch
            </button>
          ) : upd.state === 'downloading' ? (
            <button style={{ ...primaryBtn, opacity: 0.6, cursor: 'default' }} disabled>Installing…</button>
          ) : (
            <button
              style={{ ...ghostBtn, background: T.hover, border: `0.5px solid ${T.borderMed}`, color: T.navyHi, ...(hoveredBtn === 'upd' ? hoverStyle : {}) }}
              {...btnProps('upd')}
              onClick={checkForUpdate}
              disabled={upd.state === 'checking'}
            >
              {upd.state === 'checking' ? 'Checking…' : 'Check for Updates'}
            </button>
          )}
        </div>
        {upd.state === 'uptodate' && <span style={{ fontSize: '0.78rem', color: T.green, marginTop: '2px' }}>You're on the latest version.</span>}
        {upd.state === 'available' && <span style={{ fontSize: '0.78rem', color: T.accent, marginTop: '2px' }}>v{upd.version} is available.</span>}
        {upd.state === 'error' && <span style={{ fontSize: '0.78rem', color: T.rose, marginTop: '2px' }}>{upd.message}</span>}
        <p style={{ ...descStyle, marginTop: '4px' }}>Updates only work in the installed app (not <code>tauri dev</code>) and require a release whose version is higher than the current one.</p>
      </Card>
      </>)}
      {section === 'appearance' && (<>
      <Card>
        <CardHeader title="Theme" subtitle="Color palette — applies app-wide. Persists across restarts." />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '10px', marginTop: '8px' }}>
          {allThemes.map(t => {
            const active = (themeKey || null) === (t.key || null);
            return (
              <div
                key={t.key || '__default'}
                onClick={() => chooseTheme(t.key)}
                style={{
                  position: 'relative', textAlign: 'left', cursor: 'pointer',
                  background: active ? T.glow : T.card2,
                  border: `1px solid ${active ? T.accent : T.border}`,
                  borderRadius: '10px', padding: '10px 12px',
                  display: 'flex', flexDirection: 'column', gap: '8px',
                  transition: 'filter 0.15s, border-color 0.15s',
                }}
                onMouseEnter={e => { if (!active) e.currentTarget.style.filter = 'brightness(1.15)'; }}
                onMouseLeave={e => { e.currentTarget.style.filter = ''; }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '6px' }}>
                  <span style={{ color: T.text, fontWeight: 700, fontSize: '0.88rem' }}>{t.name}</span>
                  {active && <span style={{ color: T.accent, fontSize: '0.7rem', fontWeight: 700 }}>● ACTIVE</span>}
                </div>
                <div style={{ color: T.muted, fontSize: '0.74rem', lineHeight: 1.4 }}>{t.blurb}</div>
                <div style={{ display: 'flex', gap: '4px' }}>
                  {t.swatches.map((c, i) => (
                    <span key={i} style={{ width: '22px', height: '22px', borderRadius: '5px', background: c, border: `0.5px solid rgba(255,255,255,0.08)` }} />
                  ))}
                </div>
                {t.custom && (
                  <button
                    onClick={(e) => { e.stopPropagation(); removeCustomTheme(t.key); }}
                    title="Delete custom theme"
                    style={{ position: 'absolute', top: '6px', right: '6px', width: '18px', height: '18px', borderRadius: '50%', border: 'none', background: T.card, color: T.muted, cursor: 'pointer', fontSize: '0.8rem', lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </Card>
      <Card>
        <CardHeader title="Custom Theme" subtitle="Download a CSS skeleton, edit the colors, then upload it to add your own theme." />
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginTop: '4px' }}>
          <input
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder="Theme name (e.g. Sunset)"
            style={{ flex: '1 1 200px', minWidth: 0, padding: '8px 12px', borderRadius: '8px', background: T.card2, border: `0.5px solid ${T.border}`, color: T.text, fontSize: '0.85rem', boxSizing: 'border-box' }}
          />
          <button
            style={{ ...ghostBtn, background: T.hover, border: `0.5px solid ${T.borderMed}`, color: T.navyHi, alignSelf: 'auto', ...(hoveredBtn === 'skel' ? hoverStyle : {}) }}
            {...btnProps('skel')}
            onClick={downloadSkeleton}
          >
            Download Skeleton
          </button>
          <label style={{ ...ghostBtn, background: T.card2, border: `0.5px solid ${T.border}`, color: T.text, alignSelf: 'auto', cursor: 'pointer', ...(hoveredBtn === 'upl' ? hoverStyle : {}) }} {...btnProps('upl')}>
            Upload Theme…
            <input type="file" accept=".css,text/css" onChange={uploadTheme} style={{ display: 'none' }} />
          </label>
        </div>
        <p style={descStyle}>The skeleton lists every color variable with the default values and a comment for each. Keep the <code>html[data-theme=…]</code> selector and variable names intact; just change the values. Uploaded themes appear above and persist on this machine.</p>
        {themeMsg && <span style={{ fontSize: '0.78rem', color: themeMsg.ok ? T.green : T.rose }}>{themeMsg.text}</span>}
      </Card>
      </>)}
      {section === 'interface' && (<>
      <Card>
        <CardHeader title="Status Board Refresh" subtitle="How often the Status Board auto-refreshes its network, phone, and ordering data." />
        <p style={descStyle}>Also controls how long fetched data is cached before a refresh re-scans. Applies immediately.</p>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '4px' }}>
          {REFRESH_OPTIONS.map((min) => {
            const active = refreshMin === min;
            return (
              <button
                key={min}
                onClick={() => chooseRefresh(min)}
                style={{
                  padding: '7px 16px', borderRadius: '8px', cursor: 'pointer',
                  fontSize: '0.82rem', fontWeight: 700,
                  background: active ? T.glow : T.card2,
                  border: `1px solid ${active ? T.accent : T.border}`,
                  color: active ? T.accent : T.muted,
                  transition: 'filter 0.15s, border-color 0.15s',
                }}
                onMouseEnter={e => { if (!active) e.currentTarget.style.filter = 'brightness(1.15)'; }}
                onMouseLeave={e => { e.currentTarget.style.filter = ''; }}
              >
                {min} min
              </button>
            );
          })}
        </div>
      </Card>
      <Card>
        <CardHeader title="App Zoom" subtitle="Scales the entire interface — tracked separately for each window mode. Persists across restarts." />
        <p style={descStyle}><code>Ctrl</code>+<code>+</code> / <code>Ctrl</code>+<code>−</code> adjusts whichever mode you're currently in (<code>Ctrl</code>+<code>0</code> resets it).</p>
        {APP_ZOOM_MODES.map((mode) => (
          <div key={mode} style={{ display: 'flex', alignItems: 'center', gap: '14px', marginTop: '6px' }}>
            <span style={{ width: '140px', fontSize: '0.8rem', color: T.text, fontWeight: 600 }}>{ZOOM_MODE_LABELS[mode]}</span>
            <input type="range" min={APP_ZOOM_MIN} max={APP_ZOOM_MAX} step={0.05} value={appZooms[mode]}
              onChange={(e) => chooseAppZoom(mode, parseFloat(e.target.value))}
              style={{ flex: 1, accentColor: T.accent, cursor: 'pointer' }} />
            <span style={{ fontFamily: 'monospace', fontSize: '0.85rem', fontWeight: 700, color: T.text, minWidth: '46px', textAlign: 'right' }}>
              {Math.round(appZooms[mode] * 100)}%
            </span>
            <button onClick={() => chooseAppZoom(mode, DEFAULT_APP_ZOOM)}
              style={{ ...ghostBtn, background: T.card2, border: `0.5px solid ${T.border}`, color: T.muted, alignSelf: 'auto', padding: '5px 11px' }}>
              Reset
            </button>
          </div>
        ))}
      </Card>
      <Card>
        <CardHeader title="Display Mode" subtitle="Fullscreen (borderless, covers the taskbar) or a normal window. Persists across restarts." />
        <p style={descStyle}>Toggle anytime with <code>F11</code> or the ⛶ button in the top bar. Focus mode (<code>F</code>) always goes fullscreen while active, then returns to this setting.</p>
        <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
          {[['windowed', 'Windowed'], ['fullscreen', 'Fullscreen']].map(([k, lbl]) => {
            const active = displayMode === k;
            return (
              <button key={k} onClick={() => chooseDisplay(k)}
                style={{ padding: '7px 18px', borderRadius: '8px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 700,
                  background: active ? T.glow : T.card2, border: `1px solid ${active ? T.accent : T.border}`, color: active ? T.accent : T.muted }}>
                {lbl}
              </button>
            );
          })}
        </div>
      </Card>
      <Card>
        <CardHeader title="Keyboard Shortcuts" subtitle="View what each shortcut does and rebind them. Click Rebind, then press the new keys." />
        <div style={{ marginTop: '6px' }}>
          <KeybindsPanel />
        </div>
      </Card>
      </>)}
      {section === 'data' && (<>
      <Card>
        <CardHeader title="Reload App" subtitle="Hard-refreshes the UI without clearing any saved data or credentials." />
        <p style={descStyle}>Useful if the UI gets into a bad state. Equivalent to pressing F5 — all in-memory state resets but disk/keyring data is untouched.</p>
        <button
          style={{ ...ghostBtn, background: T.hover, border: `0.5px solid ${T.borderMed}`, color: T.navyHi, ...(hoveredBtn === 'reload' ? hoverStyle : {}) }}
          {...btnProps('reload')}
          onClick={() => window.location.reload()}
        >
          Reload App
        </button>
      </Card>
      <Card>
        <CardHeader title="Disk File Cache" subtitle="Stores, stations, and IPs persisted to disk. Survives app restarts." />
        <p style={descStyle}>Cached in <code>oms_clients_frontend.json</code> and <code>oms_clients_live.json</code>. Used to pre-populate the UI instantly on next launch.</p>
        <button style={{ ...ghostBtn, ...(hoveredBtn === 'disk' ? hoverStyle : {}) }} {...btnProps('disk')} onClick={clearDiskCache}>Clear Disk Cache</button>
        {statusText('disk')}
      </Card>
      <Card>
        <CardHeader title="In-Memory Store Data" subtitle="Live store and device data held in React state for this session." />
        <p style={descStyle}>Clearing this will blank out the store list and station tiles until the next fetch.</p>
        <button style={{ ...ghostBtn, ...(hoveredBtn === 'memory' ? hoverStyle : {}) }} {...btnProps('memory')} onClick={clearMemoryCache}>Clear In-Memory Data</button>
        {statusText('memory')}
      </Card>
      </>)}
      {section === 'account' && (<>
      <Card>
        <CardHeader title="Keyring Credentials" subtitle="All logins stored in the OS keychain (service AhiyakawoVNC). Clear any one, or all at once." />
        <div style={{ display: 'flex', flexDirection: 'column', marginTop: '4px' }}>
          {keyringServices.map((s, i) => {
            const entry = keyring[s.id] || {};
            const present = !!entry.identity;
            return (
              <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 0', borderTop: i ? `0.5px solid ${T.border}` : 'none' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ color: T.text, fontWeight: 700, fontSize: '0.85rem' }}>{s.name}</span>
                    {present
                      ? <code style={{ fontSize: '0.72rem', color: T.green }}>{entry.identity}</code>
                      : <span style={{ fontSize: '0.72rem', color: T.dim }}>not stored</span>}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: T.muted }}>{s.detail}</div>
                  {entry.status && <span style={{ fontSize: '0.72rem', color: entry.status.ok ? T.green : T.rose }}>{entry.status.msg}</span>}
                </div>
                <button
                  onClick={present ? () => clearKeyringService(s) : undefined}
                  style={{ ...ghostBtn, alignSelf: 'auto', padding: '6px 13px', ...(hoveredBtn === `kr-${s.id}` ? hoverStyle : {}), ...(!present ? { opacity: 0.4, cursor: 'not-allowed' } : {}) }}
                  {...btnProps(`kr-${s.id}`)}
                >
                  Clear
                </button>
              </div>
            );
          })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '10px' }}>
          <button style={{ ...primaryBtn, ...(hoveredBtn === 'kr-all' ? hoverStyle : {}) }} {...btnProps('kr-all')} onClick={clearAllKeyrings}>Clear All Keyrings</button>
          <button style={{ ...ghostBtn, background: T.card2, border: `0.5px solid ${T.border}`, color: T.muted, alignSelf: 'auto' }} onClick={refreshKeyring}>Refresh</button>
        </div>
      </Card>
      <Card>
        <CardHeader title="Saved Username (localStorage)" subtitle="Username stored in browser localStorage — non-sensitive, never the key." />
        <p style={descStyle}>Stored under <code>ahiyakawo_user</code>. Clearing this removes the remembered username only.</p>
        <button style={{ ...ghostBtn, ...(hoveredBtn === 'local' ? hoverStyle : {}) }} {...btnProps('local')} onClick={clearLocalStorage}>Clear Saved Username</button>
        {statusText('local')}
      </Card>
      {onLogout && (
        <Card>
          <CardHeader title="Session" subtitle="Sign out and clear the loaded environment for this session." />
          <button onClick={onLogout}
            style={{ alignSelf: 'flex-start', padding: '7px 16px', borderRadius: '8px', border: `0.5px solid ${T.roseBorder}`, background: 'transparent', color: T.rose, fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer' }}
            onMouseEnter={e => { e.currentTarget.style.background = T.roseSubtle; }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}>
            Logout
          </button>
        </Card>
      )}
      </>)}
      {section === 'about' && (<>
      <Card>
        <CardHeader title="Submit Feedback" subtitle="Report a bug or request a feature — submitted directly to GitHub Issues." />
        <button
          style={{ ...ghostBtn, background: T.hover, border: `0.5px solid ${T.borderMed}`, color: T.navyHi, ...(hoveredBtn === 'fb-open' ? hoverStyle : {}) }}
          {...btnProps('fb-open')}
          onClick={() => setShowFeedback(true)}
        >
          Open Feedback Form
        </button>
      </Card>
      {showFeedback && <FeedbackModal onClose={() => setShowFeedback(false)} />}
      </>)}
      {section === 'data' && (<>
      <Card>
        <CardHeader title="Clear Everything" subtitle="Wipes all five cache layers and returns the app to a logged-out state." />
        <button style={{ ...primaryBtn, ...(hoveredBtn === 'all' ? hoverStyle : {}) }} {...btnProps('all')} onClick={clearAll}>Clear All Caches &amp; Logout</button>
      </Card>
      </>)}
      </div>
    </div>
  );
}
