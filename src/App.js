import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Command, open } from '@tauri-apps/plugin-shell';
import { check as checkUpdate } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { getVersion } from '@tauri-apps/api/app';
import { getCurrentWindow } from '@tauri-apps/api/window';
import '@xterm/xterm/css/xterm.css';
import './App.css';

// ── Extracted components & constants ─────────────────────────────────────────
import { Card } from './components/Card';
import { CardHeader } from './components/Card';
import { DraggableCard } from './components/DraggableCard';
import { DuplicateDevicesModal } from './components/DuplicateDevicesModal';
import { AppConsole } from './components/AppConsole';
import { TerminalView } from './components/TerminalView';
import { ModuleHeader, useToast, Toast } from './components/ModuleKit';
import { SettingsView } from './components/SettingsView';
import { PrinterCardComponent, SelectPrinterCardComponent, PrinterIPCardComponent } from './components/PrinterCards';
import { StoreManagerView } from './components/StoreManagerView';
import { SnetView } from './components/SnetView';
import { UltraStorePauseView } from './components/UltraStorePauseView';
import { MerakiView } from './components/MerakiView';
import { StatusBoardView } from './components/StatusBoardView';
import { ExpandShareView } from './components/ExpandShareView';
import { EcobeeView } from './components/EcobeeView';
import { SmartIceView } from './components/SmartIceView';
import { OutlookView } from './components/OutlookView';
import { applyTheme, loadTheme, injectCustomThemes } from './constants/themes';

// Apply persisted theme as early as possible (before first render flashes wrong palette).
injectCustomThemes();
applyTheme(loadTheme());
import { LOG_COLORS } from './constants/logColors';
import { T } from './constants/theme';
import { getDisplayMode, setDisplayMode, DISPLAY_EVENT, getAppZoom, setAppZoom, APP_ZOOM_EVENT, getSidebarCollapsed, setSidebarCollapsed as saveSidebarCollapsed, getFooterCollapsed, setFooterCollapsed as saveFooterCollapsed, getKeybinds, comboFromEvent, KEYBINDS_EVENT } from './constants/prefs';
import { RealTimeClock } from './components/RealTimeClock';
import { ExtraLinksCard } from './components/ExtraLinksCard';
import { renderCard } from './components/HomeCards';
import { IntuneVNCView } from './components/IntuneVNCView';
import { CorporateVNCView } from './components/CorporateVNCView';
import { QuickLinks } from './components/QuickLinks';

// ── App shell pieces ─────────────────────────────────────────────────────────

const SIDEBAR_W = 64;
const HEADER_H = 52; // TopBar minHeight — collapse/reopen tabs align to its bottom
const FOOTER_H = 72; // bottom status bar minHeight — footer tab sits at its top

// Monochrome line-icon paths (24×24, stroke=currentColor) — uniform + theme-aware.
const ICON_PATHS = {
  Home:         <><path d="M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" /><path d="M9 21v-6h6v6" /></>,
  UltraStore:   <><path d="m3 9 1.5-5h15L21 9" /><path d="M4 9v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9" /><path d="M3 9h18" /><path d="m9.5 14.5 1.5 1.5 3.5-3.5" /></>,
  StatusBoard:  <><rect x="3" y="3" width="7" height="9" rx="1" /><rect x="14" y="3" width="7" height="5" rx="1" /><rect x="14" y="12" width="7" height="9" rx="1" /><rect x="3" y="16" width="7" height="5" rx="1" /></>,
  VNC:          <><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></>,
  IntuneVNC:    <><rect x="3" y="4" width="18" height="12" rx="1" /><path d="M2 20h20" /></>,
  Printer:      <><path d="M6 9V3h12v6" /><path d="M6 18H4a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="7" rx="1" /></>,
  Terminal:     <><path d="m5 17 6-6-6-6" /><path d="M13 19h7" /></>,
  StoreManager: <><path d="m3 9 1.5-5h15L21 9" /><path d="M4 9v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9" /><path d="M3 9h18" /></>,
  Snet:         <><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" /></>,
  Meraki:       <><circle cx="12" cy="5" r="2" /><circle cx="5" cy="19" r="2" /><circle cx="19" cy="19" r="2" /><path d="M12 7v3M11 11.5 6.5 17M13 11.5 17.5 17" /></>,
  ExpandShare:  <><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="m9 14 2 2 4-4" /></>,
  Ecobee:       <><path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z" /></>,
  SmartIce:     <><path d="M3 9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1a2 2 0 0 0 0 4v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1a2 2 0 0 0 0-4z" /><path d="M13 5v2M13 11v2M13 17v2" /></>,
  Outlook:      <><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m22 7-10 6L2 7" /></>,
};

// Per-item color so tiles aren't monotone. Stable hash → palette.
const TILE_PALETTE = ['#E8A838', '#3DCF8E', '#6E7AE6', '#56B6C2', '#C678DD', '#E05C6A', '#DB6D5A', '#4DD9CC', '#F0A35E', '#7CC4F0'];
function colorForKey(seed) {
  let h = 0;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return TILE_PALETTE[h % TILE_PALETTE.length];
}

function NavIcon({ name, size = 19 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICON_PATHS[name] || <circle cx="12" cy="12" r="2.5" />}
    </svg>
  );
}

// The three tabs that live inside the Ultimate VNC module.
const VNC_TAB_VIEWS = ['VNC', 'IntuneVNC', 'Corporate'];

// Header + tab selector shared across the Ultimate VNC sub-views.
function VncTabBar({ current, setActiveView }) {
  const accent = colorForKey('UltimateVNC');
  const tabs = [['VNC', 'Stores'], ['IntuneVNC', 'Intune'], ['Corporate', 'Corporate']];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '11px' }}>
        <span style={{ width: '4px', height: '22px', borderRadius: '3px', background: accent }} />
        <div>
          <div style={{ fontSize: '1.15rem', fontWeight: 800, color: T.text, letterSpacing: '-0.02em' }}>Ultimate VNC</div>
          <div style={{ fontSize: '0.78rem', color: T.muted }}>Store machines, Intune devices, and corporate offices — one place.</div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: '4px', background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '10px', padding: '4px', width: 'fit-content' }}>
        {tabs.map(([key, label]) => {
          const active = current === key;
          return (
            <button key={key} type="button" onClick={() => setActiveView(key)}
              style={{ padding: '7px 18px', borderRadius: '7px', fontSize: '0.84rem', fontWeight: 700, cursor: 'pointer', border: 'none',
                background: active ? accent : 'transparent', color: active ? '#05181A' : T.muted, transition: 'background 0.12s' }}>
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Sidebar({ views, activeView, setActiveView, onOpenSettings }) {
  return (
    <aside
      style={{
        width: `${SIDEBAR_W}px`,
        flexShrink: 0,
        background: T.surface,
        borderRight: `0.5px solid ${T.border}`,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: '4px',
        padding: '12px 0',
      }}
    >
      {/* Logo / mark */}
      <div
        style={{
          height: '40px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: T.accent,
          fontWeight: 800,
          fontSize: '1.1rem',
          letterSpacing: '-0.04em',
          marginBottom: '8px',
        }}
        title="Ahiyakawo"
      >
        A
      </div>

      {/* Main nav — scrolls when modules exceed the viewport height */}
      <nav style={{ display: 'flex', flexDirection: 'column', gap: '2px', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', scrollbarWidth: 'thin' }}>

        {views.map((v) => {
          const active = activeView === v.key || (v.key === 'VNC' && VNC_TAB_VIEWS.includes(activeView));
          return (
            <button
              key={v.key}
              type="button"
              onClick={() => setActiveView(v.key)}
              title={v.label}
              onMouseEnter={(e) => { if (!active) e.currentTarget.style.color = T.text; }}
              onMouseLeave={(e) => { if (!active) e.currentTarget.style.color = T.muted; }}
              style={{
                position: 'relative',
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                padding: '10px 0',
                color: active ? T.accent : T.muted,
                fontSize: '1.05rem',
                lineHeight: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '4px',
                fontWeight: active ? 700 : 500,
                transition: 'color 0.15s',
              }}
            >
              {/* Active rail */}
              {active && (
                <span
                  style={{
                    position: 'absolute', left: 0, top: '6px', bottom: '6px',
                    width: '2px', background: T.accent, borderRadius: '0 2px 2px 0',
                  }}
                />
              )}
              <NavIcon name={v.key} />
              <span style={{ fontSize: '0.55rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {v.label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Settings */}
      <button
        type="button"
        onClick={onOpenSettings}
        title="Settings"
        style={{
          background: 'transparent',
          border: 'none',
          color: T.muted,
          fontSize: '1.05rem',
          padding: '10px 0',
          cursor: 'pointer',
        }}
        onMouseEnter={(e) => { e.currentTarget.style.color = T.text; }}
        onMouseLeave={(e) => { e.currentTarget.style.color = T.muted; }}
      >
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
    </aside>
  );
}

// Small fixed tab that both collapses and re-opens a panel — it stays in one
// place and the glyph flips, so collapse & re-open "line up" in the same spot.
function EdgeTab({ pos, onClick, title, glyph }) {
  const base = {
    position: 'fixed', zIndex: 45, cursor: 'pointer',
    background: T.surface, border: `0.5px solid ${T.border}`,
    color: T.muted, display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontSize: '0.8rem', lineHeight: 1, opacity: 0.55, // translucent so content shows through
    transition: 'color 0.15s, opacity 0.15s',
  };
  return (
    <button type="button" onClick={onClick} title={title}
      onMouseEnter={(e) => { e.currentTarget.style.color = T.text; e.currentTarget.style.opacity = 1; }}
      onMouseLeave={(e) => { e.currentTarget.style.color = T.muted; e.currentTarget.style.opacity = 0.55; }}
      style={{ ...base, ...pos }}>
      {glyph}
    </button>
  );
}

function StatusDot({ ok }) {
  return (
    <span
      style={{
        display: 'inline-block',
        width: '6px',
        height: '6px',
        borderRadius: '50%',
        background: ok ? T.green : T.amber,
        boxShadow: ok ? `0 0 6px ${T.green}80` : `0 0 6px ${T.amber}80`,
      }}
    />
  );
}

// Home hero — time-aware greeting + live clock + at-a-glance chips. Isolated so
// the per-second clock re-renders only this, not the whole app.
function HomeHero({ storeCount, momsInSync, momsKnown, version, toolCount }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const hr = now.getHours();
  const greeting = hr < 5 ? 'Burning the midnight oil' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const date = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });

  const Chip = ({ dot, label, value }) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 14px', borderRadius: '10px', background: T.card, border: `0.5px solid ${T.border}` }}>
      {dot}
      <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
        <span style={{ fontSize: '0.92rem', fontWeight: 800, color: T.text }}>{value}</span>
        <span style={{ fontSize: '0.62rem', color: T.muted, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</span>
      </div>
    </div>
  );

  return (
    <div style={{ position: 'relative', overflow: 'hidden', borderRadius: '16px', border: `0.5px solid ${T.border}`, background: T.surface, padding: '26px 28px' }}>
      {/* ambient accent glow */}
      <span style={{ position: 'absolute', right: '-60px', top: '-80px', width: '320px', height: '320px', borderRadius: '50%', background: `radial-gradient(circle, ${T.accent}22, transparent 70%)`, pointerEvents: 'none' }} />
      <span style={{ position: 'absolute', left: '30%', bottom: '-120px', width: '260px', height: '260px', borderRadius: '50%', background: `radial-gradient(circle, ${T.accent}12, transparent 70%)`, pointerEvents: 'none' }} />

      <div style={{ position: 'relative', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '20px', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: '1.7rem', fontWeight: 800, color: T.text, letterSpacing: '-0.02em' }}>{greeting}</div>
          <div style={{ fontSize: '0.82rem', color: T.muted, marginTop: '4px' }}>{date} · Select a tool to get started.</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '1.9rem', fontWeight: 800, color: T.accent, fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.01em' }}>{time}</div>
        </div>
      </div>

      <div style={{ position: 'relative', display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '20px' }}>
        <Chip dot={<StatusDot ok />} label="Stores monitored" value={storeCount || '—'} />
        <Chip
          dot={<StatusDot ok={momsInSync} />}
          label={momsKnown ? (momsInSync ? 'MOMS in sync' : 'MOMS mismatch') : 'MOMS'}
          value={momsKnown ? (momsInSync ? 'Synced' : 'Check') : '—'}
        />
        <Chip dot={<span style={{ width: '6px', height: '6px', borderRadius: '50%', background: T.accent }} />} label="Tools available" value={toolCount} />
        <Chip dot={<span style={{ width: '6px', height: '6px', borderRadius: '50%', background: T.muted }} />} label="App version" value={`v${version || '—'}`} />
      </div>
    </div>
  );
}

const LOG_LEVEL_COLOR = {
  info:    'var(--text)',
  success: 'var(--green)',
  warn:    'var(--amber)',
  error:   'var(--rose)',
};

function ActivityTicker({ latest, onExpand }) {
  if (!latest) {
    return (
      <button
        onClick={onExpand}
        title="Open activity log"
        style={{
          display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0,
          background: 'transparent', border: 'none', cursor: 'pointer',
          padding: '4px 10px', borderRadius: '8px',
          color: T.dim, fontSize: '0.75rem', fontStyle: 'italic',
        }}
        onMouseEnter={(e) => { e.currentTarget.style.background = T.hover; }}
        onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
      >
        <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: T.dim }} />
        no activity yet
      </button>
    );
  }
  const color = LOG_LEVEL_COLOR[latest.level] || T.text;
  return (
    <button
      onClick={onExpand}
      title="Open activity log"
      style={{
        display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, maxWidth: '520px',
        background: 'transparent', border: 'none', cursor: 'pointer',
        padding: '4px 10px', borderRadius: '8px', transition: 'background 0.15s',
      }}
      onMouseEnter={(e) => { e.currentTarget.style.background = T.hover; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
    >
      <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: color, flexShrink: 0,
        boxShadow: `0 0 6px ${color}80` }} />
      <span style={{ color: T.dim, fontSize: '0.7rem', fontFamily: 'monospace', flexShrink: 0 }}>
        {latest.ts}
      </span>
      <span style={{
        color, fontSize: '0.75rem', fontFamily: 'monospace',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0,
      }}>
        {latest.msg}
      </span>
      <span style={{ color: T.dim, fontSize: '0.7rem', marginLeft: '2px', flexShrink: 0 }}>⤢</span>
    </button>
  );
}

function TopBar({
  viewLabel,
  appVersion,
  mversion,
  bversion,
  pendingDuplicates,
  latestLog,
  onOpenLog,
  onOpenDuplicates,
  onOpenSettings,
  focusMode,
  onToggleFocus,
  displayMode,
  onToggleFullscreen,
  updateAvailable,
  innerRef,
}) {
  const momsInSync = mversion && bversion && mversion === bversion;
  const isFull = displayMode === 'fullscreen';
  return (
    <header
      ref={innerRef}
      style={{
        background: T.surface,
        borderBottom: `0.5px solid ${T.border}`,
        padding: '6px 20px',
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        minHeight: '44px',
        flexShrink: 0,
      }}
    >
      {/* Breadcrumb / view name */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flexShrink: 0 }}>
        <span style={{ color: T.muted, fontSize: '0.78rem' }}>View</span>
        <span style={{ color: T.dim, fontSize: '0.78rem' }}>/</span>
        <span style={{ color: T.text, fontSize: '0.85rem', fontWeight: 700 }}>{viewLabel}</span>
      </div>

      {/* Activity ticker — takes available middle space */}
      <div style={{ flex: 1, display: 'flex', justifyContent: 'center', minWidth: 0 }}>
        <ActivityTicker latest={latestLog} onExpand={onOpenLog} />
      </div>

      {/* MOMS status */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          padding: '4px 10px',
          borderRadius: '8px',
          background: T.card2,
          border: `0.5px solid ${T.border}`,
        }}
        title={momsInSync ? 'MOMS PROD and BETA versions match' : 'MOMS PROD and BETA versions differ'}
      >
        <span style={{ color: T.muted, fontSize: '0.62rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
          MOMS
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <StatusDot ok={!!mversion && momsInSync} />
          <span style={{ color: T.muted, fontSize: '0.62rem', fontWeight: 700 }}>PROD</span>
          <span style={{ color: T.text, fontSize: '0.72rem', fontFamily: 'monospace' }}>{mversion || '—'}</span>
        </div>
        <span style={{ color: T.dim }}>·</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <StatusDot ok={!!bversion && momsInSync} />
          <span style={{ color: T.muted, fontSize: '0.62rem', fontWeight: 700 }}>BETA</span>
          <span style={{ color: T.text, fontSize: '0.72rem', fontFamily: 'monospace' }}>{bversion || '—'}</span>
        </div>
      </div>

      {/* App version */}
      <span
        style={{
          padding: '4px 10px',
          borderRadius: '8px',
          border: `0.5px solid ${T.border}`,
          fontSize: '0.7rem',
          color: T.navyHi,
          background: T.card2,
          fontFamily: 'monospace',
        }}
        title="App version"
      >
        v{appVersion || '—'}
      </span>

      {/* Duplicate devices banner — only when needed */}
      {pendingDuplicates > 0 && (
        <button
          type="button"
          onClick={onOpenDuplicates}
          title={`${pendingDuplicates} duplicate device group${pendingDuplicates !== 1 ? 's' : ''} need resolution`}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            padding: '4px 10px',
            borderRadius: '8px',
            border: `0.5px solid ${T.amber}`,
            background: T.amberSubtle,
            color: T.amber,
            fontSize: '0.72rem',
            fontWeight: 700,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          Fix Multiple Devices ({pendingDuplicates})
        </button>
      )}

      {/* Fullscreen vs windowed toggle (persisted; also bound to F11) */}
      <button
        type="button"
        onClick={onToggleFullscreen}
        title={isFull ? 'Switch to windowed (F11)' : 'Switch to fullscreen (F11)'}
        style={{
          background: isFull ? T.glow : 'none',
          border: `0.5px solid ${isFull ? T.accent : T.border}`,
          borderRadius: '50%',
          width: '28px',
          height: '28px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          color: isFull ? T.accent : T.muted,
          fontSize: '0.9rem',
          padding: 0,
        }}
      >
        {isFull ? '🗗' : '⛶'}
      </button>

      {/* Full-screen focus mode toggle (also bound to the 'F' key) */}
      <button
        type="button"
        onClick={onToggleFocus}
        title={focusMode ? 'Exit focus mode (F or Esc)' : 'Focus mode — hide sidebar & status bar (F)'}
        style={{
          background: focusMode ? T.glow : 'none',
          border: `0.5px solid ${focusMode ? T.accent : T.border}`,
          borderRadius: '50%',
          width: '28px',
          height: '28px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          color: focusMode ? T.accent : T.muted,
          fontSize: '0.95rem',
          padding: 0,
        }}
      >
        {focusMode ? '⤡' : '⤢'}
      </button>

      {/* Settings (also in sidebar; kept here for fast access) */}
      <div style={{ position: 'relative', display: 'inline-flex' }}>
        <button
          type="button"
          onClick={onOpenSettings}
          title={updateAvailable ? `Update available: v${updateAvailable} — open Settings to install` : 'Settings'}
          style={{
            background: updateAvailable ? T.glow : 'none',
            border: `0.5px solid ${updateAvailable ? T.accent : T.border}`,
            borderRadius: '50%',
            width: '28px',
            height: '28px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            color: updateAvailable ? T.accent : T.muted,
            fontSize: '0.95rem',
            padding: 0,
          }}
        >
          ⚙
        </button>
        {updateAvailable && (
          <span
            title={`Update available: v${updateAvailable}`}
            style={{
              position: 'absolute', top: '-5px', right: '-5px',
              minWidth: '15px', height: '15px', padding: '0 3px', boxSizing: 'border-box',
              borderRadius: '999px', background: T.accent, color: '#05181A',
              fontSize: '0.6rem', fontWeight: 800, lineHeight: '15px', textAlign: 'center',
              border: `1.5px solid ${T.surface}`, pointerEvents: 'none',
            }}
          >
            ↑
          </span>
        )}
      </div>
    </header>
  );
}

function App() {
  const [activeView, setActiveView] = useState('Home');
  const [updateInfo, setUpdateInfo] = useState(null);       // { version, update }
  const [updateDownloading, setUpdateDownloading] = useState(false);
  const [appVersion, setAppVersion] = useState('');
  const [showViewDropdown, setShowViewDropdown] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(getSidebarCollapsed); // Ctrl+B, persisted
  const [footerCollapsed, setFooterCollapsed]   = useState(getFooterCollapsed);  // Ctrl+J, persisted
  const headerRef = useRef(null);
  const [headerH, setHeaderH] = useState(HEADER_H); // measured header height for tab alignment
  const [displayMode, setDisplayModeState] = useState(getDisplayMode); // 'windowed' | 'fullscreen'
  const [cookiePrefetch, setCookiePrefetch] = useState(null); // { completed, total, failed }
  const prefetchStarted = useRef(false);

  // UWU store list — fetched at app start so Store view is ready immediately.
  const [uwuStores, setUwuStores] = useState([]);
  const [uwuStoresLoading, setUwuStoresLoading] = useState(false);
  const [uwuStoresError, setUwuStoresError] = useState('');

  const VIEW_LABELS = {
    Home: 'Home',
    Settings: 'Settings',
    UltraStore: 'Ultra Store',
    StatusBoard: 'Status Board',
    VNC: 'Ultimate VNC',
    IntuneVNC: 'Ultimate VNC',
    Corporate: 'Ultimate VNC',
    Printer: 'Printer',
    Terminal: 'Terminal',
    StoreManager: 'Store',
    Snet:         'SNET',
    Meraki:       'Meraki',
    ExpandShare:  'ExpandShare',
    Ecobee:       'ecobee',
    SmartIce:     'SmartICE',
    Outlook:      'Outlook',
  };

  const VIEWS = [
    { key: 'Home',         label: 'Home',       icon: '', description: 'Dashboard — navigate to any tool' },
    { key: 'UltraStore',   label: 'Ultra Store', icon: '', description: 'One store, every tool — VNC, printer, POS, and phones together' },
    { key: 'StatusBoard',  label: 'Status Board', icon: '', description: 'Network, phone pauses, and online ordering at a glance' },
    { key: 'VNC',          label: 'Ultimate VNC', icon: '', description: 'Store, Intune, and corporate remote desktop in one place' },
    { key: 'Printer',      label: 'Printer',     icon: '', description: 'Manage and troubleshoot store printers' },
    { key: 'Terminal',     label: 'Terminal',    icon: '', description: 'SSH terminal sessions' },
    { key: 'StoreManager', label: 'Store',       icon: '', description: 'POS hours, menu items, and availability' },
    { key: 'Snet',         label: 'SNET',        icon: '', description: 'Adjust phone times for the PBX' },
    { key: 'SmartIce',     label: 'SmartICE',    icon: '', description: 'Create and send ICE2U coupons' },
    { key: 'Outlook',      label: 'Outlook',     icon: '', description: 'M365 inbox rule detection and redirects' },
    { key: 'Meraki',       label: 'Meraki',      icon: '', description: 'Subnet & MAC lookups, uplink status' },
    { key: 'ExpandShare',  label: 'ExpandShare', icon: '', description: 'Checklists & learning tracks across region/district/store' },
    { key: 'Ecobee',       label: 'ecobee',      icon: '', description: 'View & set store thermostat temperatures' },
  ];

  const [vncPassword, setVncPassword] = useState('');
  const [vncResponse, setVncResponse] = useState('');
  const [storesLoading, setStoresLoading] = useState(false);
  const [storesFetchError, setStoresFetchError] = useState(null);
  const [vncLoading, setVncLoading] = useState(false);
  const [ultraVncLoading, setUltraVncLoading] = useState(false);
  const [codaByStore, setCodaByStore] = useState(new Map());

  const [ultraTab, setUltraTab] = useState('vnc'); // Ultra Store active submodule
  const [appToast, showAppToast] = useToast(); // VNC / Printer action toasts
  const [stores, setStores] = useState({});
  const [devices, setDevices] = useState({});
  const [vncText, setVncText] = useState('');
  const [selectedStore, setSelectedStore] = useState('');
  const [selectedStation, setSelectedStation] = useState('');
  const [mversion, setMVersion] = useState('');
  const [bversion, setBVersion] = useState('');

  const [searchTerm, setSearchTerm] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);
  const [isDropdownToggled, setIsDropdownToggled] = useState(false);
  const searchInputRef = useRef(null);

  const [pingStatus, setPingStatus] = useState('');
  const [pingLoading, setPingLoading] = useState(false);
  const [pingInterval, setPingInterval] = useState(null);
  const [pingHistory, setPingHistory] = useState([]);
  const [sequenceNumber, setSequenceNumber] = useState(1);
  const [pingTimeout, setPingTimeout] = useState(null);
  const [pingStartTime, setPingStartTime] = useState(null);

  const [printLoading, setPrintLoading] = useState(false);
  const [printStatus, setPrintStatus] = useState(null);
  const [printDetails, setPrintDetails] = useState(null);
  const [showPrintModal, setShowPrintModal] = useState(false);

  // Printer view states
  const [selectedPrinter, setSelectedPrinter] = useState('');
  const [printerIP, setPrinterIP] = useState('');
  const [printerPingStatus, setPrinterPingStatus] = useState('');
  const [printerPingLoading, setPrinterPingLoading] = useState(false);
  const [printerPingInterval, setPrinterPingInterval] = useState(null);
  const [printerPingHistory, setPrinterPingHistory] = useState([]);
  const [printerPingSequence, setPrinterPingSequence] = useState(1);
  const [printerPingTimeout, setPrinterPingTimeout] = useState(null);

  // Activity log
  const [appLogs, setAppLogs] = useState([]);

  // Duplicate device reconciliation
  // Each entry: { store_number, store_name, device_name, candidates: [{client_ip, mac, vlan}] }
  const [pendingDuplicates, setPendingDuplicates] = useState([]);
  const [showDuplicatesModal, setShowDuplicatesModal] = useState(false);
  // selections: { [store_number + '__' + device_name]: kept_mac }
  const [dupSelections, setDupSelections] = useState({});
  // pingResults: { [mac]: { loading, success, time } }
  const [dupPingResults, setDupPingResults] = useState({});
  const [dupResolving, setDupResolving] = useState(false);

  // Bottom status bar
  const [showBottomModal, setShowBottomModal] = useState(false);
  const bottomModalScrollRef = useRef(null);

  // Guard: prevents concurrent get_oms_clients invocations
  const isFetchingStoresRef = useRef(false);

  // ── Intune VNC state ────────────────────────────────────────────────────────
  // intuneNetworks: { [network_number]: { network_name, network_number, location, network_id, devices: [...] } }
  const [intuneNetworks, setIntuneNetworks] = useState({});
  const [intuneFetchLoading, setIntuneFetchLoading] = useState(false);
  const [intuneFetchError, setIntuneFetchError] = useState(null);
  const [selectedIntuneNetwork, setSelectedIntuneNetwork] = useState('');
  const [selectedIntuneDevice, setSelectedIntuneDevice] = useState(null);
  const [intunePassword, setIntunePassword] = useState('');
  const [intuneIpOverride, setIntuneIpOverride] = useState('');
  const [intuneVncLoading, setIntuneVncLoading] = useState(false);
  const [intuneUltraVncLoading, setIntuneUltraVncLoading] = useState(false);
  const [intuneVncResponse, setIntuneVncResponse] = useState('');
  const [intuneNetworkRefreshing, setIntuneNetworkRefreshing] = useState(false);
  // Intune ping
  const [intunePingHistory, setIntunePingHistory] = useState([]);
  const [intunePingStatus, setIntunePingStatus] = useState('');
  const [intunePingInterval, setIntunePingInterval] = useState(null);
  const [intunePingTimeout, setIntunePingTimeout] = useState(null);
  const intunePingSeqRef = useRef(1);
  // ───────────────────────────────────────────────────────────────────────────

  // Settings modal

  // Config State
  const [ahiyakawoKey, setAhiyakawoKey] = useState('');
  const [ahiyakawoUser, setAhiyakawoUser] = useState('');
  const [rememberKey, setRememberKey] = useState(true);
  const [configStatus, setConfigStatus] = useState('loading'); // 'loading' | 'idle' | 'success' | 'error' | 'reconnecting'
  const [configMessage, setConfigMessage] = useState('');
  const [showManualEntry, setShowManualEntry] = useState(false); // fallback to the key form from reconnect
  const reconnectTriesRef = useRef(0);
  const [hasSavedKey, setHasSavedKey] = useState(false);

  // Card layout state
  const [draggedCard, setDraggedCard] = useState(null);
  const [dragOverCard, setDragOverCard] = useState(null);
  const [cardOrder, setCardOrder] = useState({
    vnc: ['storeSearch', 'stationTiles', 'connect', 'connection', 'vncResponse', 'appliances'],
    printer: ['storeSearch', 'printer']
  });

  // Default password by station type
  const getDefaultPassword = (stationNumber) => {
    if (stationNumber === 'admin') {
      return 'storesales';
    } if (stationNumber == 'Admin'){
      return 'storesales';
    } else {
      return 'AdoraVNC';
    }
  };

   const openExternalLink = async (url) => {
     if (!url) return;
     try {
       await open(url);
     } catch (error) {
       console.error('Failed to open link:', error);
       window.open(url, '_blank');
     }
   };

  const getEffectivePassword = (stationNumber) => {
    if (vncPassword.trim()) {
      return vncPassword.trim();
    }
    return getDefaultPassword(stationNumber);
  };

  const pingIP = async (ipAddress) => {
    if (!ipAddress) return;

    try {
      setPingLoading(true);
      setPingStatus('Pinging...');

      const result = await invoke('ping_ip', { ipAddress });
      setPingStatus(
        result.success
          ? `${ipAddress} is reachable (${result.time})`
          : `${ipAddress} is unreachable`
      );
    } catch (error) {
      setPingStatus(`Ping failed: ${error.message}`);
    } finally {
      setPingLoading(false);
    }
  };

  const addPingToHistory = (result, ipAddress) => {
    const timestamp = new Date().toLocaleTimeString();
    const pingEntry = {
      sequence: sequenceNumber,
      timestamp,
      ipAddress,
      success: result.success,
      time: result.time,
      error: result.error,
    };

    setPingHistory((prev) => {
      const newHistory = [...prev, pingEntry];
      return newHistory.slice(-4);
    });

    setSequenceNumber((prev) => prev + 1);
  };

  const startPingStatusUpdates = (ipAddress) => {
    if (pingInterval) {
      clearInterval(pingInterval);
    }
    if (pingTimeout) {
      clearTimeout(pingTimeout);
    }

    setSequenceNumber(1);
    setPingHistory([]);
    const start = Date.now();
    setPingStartTime(start);

    const interval = setInterval(async () => {
      try {
        const result = await invoke('ping_ip', { ipAddress });

        addPingToHistory(result, ipAddress);

        const elapsed = Math.floor((Date.now() - start) / 1000);
        const remaining = Math.max(0, 60 - elapsed);

        setPingStatus(
          result.success
            ? `Continuous ping active - Connected (${remaining}s remaining)`
            : `Continuous ping active - Connection failed (${remaining}s remaining)`
        );
      } catch (error) {
        addPingToHistory(
          { success: false, time: null, error: error.message },
          ipAddress
        );
        const elapsed = Math.floor((Date.now() - start) / 1000);
        const remaining = Math.max(0, 60 - elapsed);
        setPingStatus(
          `Continuous ping active - Error: ${error.message} (${remaining}s remaining)`
        );
      }
    }, 2000);

    const timeout = setTimeout(() => {
      console.log('Ping timeout reached (60 seconds), stopping continuous ping');
      stopContinuousPing();
      setPingStatus('Ping stopped - 60 second timeout reached');
      addPingToHistory(
        {
          success: false,
          time: null,
          error: 'Ping stopped after 60 seconds',
        },
        ipAddress
      );
    }, 60000);

    setPingInterval(interval);
    setPingTimeout(timeout);
    return interval;
  };

  const startContinuousPing = async (ipAddress) => {
    if (!ipAddress) return;

    try {
      setPingStatus('Starting continuous ping...');
      startPingStatusUpdates(ipAddress);
    } catch (error) {
      setPingStatus(`Failed to start continuous ping: ${error.message}`);
    }
  };

  const stopContinuousPing = () => {
    if (pingInterval) {
      clearInterval(pingInterval);
      setPingInterval(null);
    }
    if (pingTimeout) {
      clearTimeout(pingTimeout);
      setPingTimeout(null);
    }
    setPingStatus('');
    setPingHistory([]);
    setSequenceNumber(1);
    setPingStartTime(null);
  };

  const stopPrinterPing = () => {
    if (printerPingInterval) {
      clearInterval(printerPingInterval);
      setPrinterPingInterval(null);
    }
    if (printerPingTimeout) {
      clearTimeout(printerPingTimeout);
      setPrinterPingTimeout(null);
    }
    setPrinterPingStatus('');
    setPrinterPingHistory([]);
    setPrinterPingSequence(1);
  };

  const addPrinterPingToHistory = (result, ipAddress) => {
    const timestamp = new Date().toLocaleTimeString();
    const pingEntry = {
      sequence: printerPingSequence,
      timestamp,
      ipAddress,
      success: result.success,
      time: result.time,
      error: result.error,
    };

    setPrinterPingHistory((prev) => {
      const newHistory = [...prev, pingEntry];
      return newHistory.slice(-4);
    });

    setPrinterPingSequence((prev) => prev + 1);
  };

  const startPrinterPing = async (ipAddress) => {
    if (!ipAddress) return;

    if (printerPingInterval) {
      clearInterval(printerPingInterval);
    }
    if (printerPingTimeout) {
      clearTimeout(printerPingTimeout);
    }

    setPrinterPingSequence(1);
    setPrinterPingHistory([]);
    const start = Date.now();

    setPrinterPingStatus('Starting continuous ping...');

    const interval = setInterval(async () => {
      try {
        const result = await invoke('ping_ip', { ipAddress });
        addPrinterPingToHistory(result, ipAddress);

        const elapsed = Math.floor((Date.now() - start) / 1000);
        const remaining = Math.max(0, 60 - elapsed);

        setPrinterPingStatus(
          result.success
            ? `Continuous ping active - Connected (${remaining}s remaining)`
            : `Continuous ping active - Connection failed (${remaining}s remaining)`
        );
      } catch (error) {
        addPrinterPingToHistory(
          { success: false, time: null, error: error.message },
          ipAddress
        );
        const elapsed = Math.floor((Date.now() - start) / 1000);
        const remaining = Math.max(0, 60 - elapsed);
        setPrinterPingStatus(
          `Continuous ping active - Error: ${error.message} (${remaining}s remaining)`
        );
      }
    }, 2000);

    const timeout = setTimeout(() => {
      console.log('Printer ping timeout reached (60 seconds)');
      stopPrinterPing();
      setPrinterPingStatus('Ping stopped - 60 second timeout reached');
      addPrinterPingToHistory(
        {
          success: false,
          time: null,
          error: 'Ping stopped after 60 seconds',
        },
        ipAddress
      );
    }, 60000);

    setPrinterPingInterval(interval);
    setPrinterPingTimeout(timeout);
  };

  const sendTestPage = async (printerIpAddress) => {
    console.log('Invoking test page for IP:', printerIpAddress);
  
    if (!printerIpAddress) {
      setPrintStatus('error');
      setPrintDetails({
        action: 'send_test_page',
        success: false,
        error: 'No printer IP address provided',
        timestamp: new Date().toISOString(),
      });
      showAppToast('No printer IP address', 'error');
      return;
    }

    try {
      setPrintLoading(true);
      setPrintStatus('sending');
      setPrintDetails(null);
  
      const result = await invoke('send_test_page', { 
        printerIp: printerIpAddress 
      });
  
      const payload = {
        action: 'send_test_page',
        success: true,
        result,
        printerIp: printerIpAddress,
        timestamp: new Date().toISOString(),
      };
  
      console.log('Test Page Sent OK', result);
      setPrintStatus('success');
      setPrintDetails(payload);
      showAppToast(`Test page sent to ${printerIpAddress}`, 'success');
    } catch (error) {
      console.error('Error in send_test_page:', error);
      const payload = {
        action: 'send_test_page',
        success: false,
        error: String(error?.message || error),
        printerIp: printerIpAddress,
        timestamp: new Date().toISOString(),
      };

      setPrintStatus('error');
      setPrintDetails(payload);
      showAppToast(`Test page failed: ${String(error?.message || error)}`, 'error');
    } finally {
      setPrintLoading(false);
    }
  };

  // Build a single store + devices entry from one network payload (used by streaming listener)
  const buildSingleStoreEntry = (store) => {
    const storeId = store.store_number;
    const networkBaseURL = store.network_base_url ?? store.networkBaseURL ?? null;

    const storeInfo = {
      name: store.store_name,
      store_ip: '',
      secure_ip: '',
      network_name: store.network_name,
      old_store_number: store.old_store_number,
      networkBaseURL,
      firewallUrl: store.firewall_dashboard_url,
      firewallOnline: store.firewall_online,
      switchUrl: store.switch_dashboard_url,
      switchOnline: store.switch_online,
    };

    const devicesArr = (store.devices || [])
      .map((device) => {
        const clientId = device.client_id ?? device.clientId ?? null;
        const dashboardUrl =
          networkBaseURL && clientId
            ? `${networkBaseURL}/manage/clients/${clientId}/overview?eventsIncluded=authentication%2Cdhcp%2Cdns%2Capplication`
            : null;
        return {
          name: device.device_name,
          deviceName: device.device_name,
          deviceIP: device.client_ip,
          vlan: device.vlan,
          mac: device.mac,
          clientId,
          dashboardUrl,
        };
      })
      .sort((a, b) => {
        const isAdminA = /admin/i.test(a.name);
        const isAdminB = /admin/i.test(b.name);
        if (isAdminA && !isAdminB) return 1;
        if (!isAdminA && isAdminB) return -1;
        const numA = parseInt(a.name.match(/\d+/)?.[0] || '0', 10);
        const numB = parseInt(b.name.match(/\d+/)?.[0] || '0', 10);
        return numA - numB;
      });

    return { storeId, storeInfo, devicesArr };
  };

  const buildStoresFromRaw = (storesData) => {
    const storesMap = {};
    const devicesMap = {};
    const newDuplicates = [];

    storesData.forEach((store) => {
      const storeId = store.store_number;
      const networkBaseURL =
        store.network_base_url ?? store.networkBaseURL ?? null;

      storesMap[storeId] = {
        name: store.store_name,
        store_ip: '',
        secure_ip: '',
        network_name: store.network_name,
        old_store_number: store.old_store_number,
        networkBaseURL,
        firewallUrl: store.firewall_dashboard_url,
        firewallOnline: store.firewall_online,
        switchUrl: store.switch_dashboard_url,
        switchOnline: store.switch_online,
      };

      // Collect any duplicate device groups from the backend
      if (Array.isArray(store.duplicate_devices) && store.duplicate_devices.length > 0) {
        store.duplicate_devices.forEach((group) => {
          newDuplicates.push({
            store_number: storeId,
            store_name: store.store_name,
            device_name: group.name,
            candidates: group.candidates ?? [],
          });
        });
      }

      const devicesArr = (store.devices || []).map((device) => {
        const clientId = device.client_id ?? device.clientId ?? null;
        const baseUrl = networkBaseURL;

        let dashboardUrl = null;
        if (baseUrl && clientId) {
          dashboardUrl = `${baseUrl}/manage/clients/${clientId}/overview?eventsIncluded=authentication%2Cdhcp%2Cdns%2Capplication`;
        }

        return {
          name: device.device_name,
          deviceName: device.device_name,
          deviceIP: device.client_ip,
          vlan: device.vlan,
          mac: device.mac,
          clientId,
          dashboardUrl,
        };
      });

      devicesArr.sort((a, b) => {
        const isAdminA = /admin/i.test(a.name);
        const isAdminB = /admin/i.test(b.name);

        if (isAdminA && !isAdminB) return 1;
        if (!isAdminA && isAdminB) return -1;

        const numA = parseInt(a.name.match(/\d+/)?.[0] || '0', 10);
        const numB = parseInt(b.name.match(/\d+/)?.[0] || '0', 10);

        return numA - numB;
      });

      devicesMap[storeId] = devicesArr;
    });

    setStores(storesMap);
    setDevices(devicesMap);

    if (newDuplicates.length > 0) {
      setPendingDuplicates((prev) => {
        // Merge: replace existing groups for the same store+device_name, append new ones
        const next = prev.filter(
          (p) => !newDuplicates.some(
            (d) => d.store_number === p.store_number && d.device_name === p.device_name
          )
        );
        return [...next, ...newDuplicates];
      });
    }

    const count = Object.keys(storesMap).length;
    if (count === 0) {
      const msg = 'API returned 0 stores — verify MERAKI_API_KEY and ORG_ID are set and valid';
      setStoresFetchError(msg);
      setVncResponse(JSON.stringify({ success: false, message: msg }, null, 2));
    } else {
      setVncResponse(
        JSON.stringify({ success: true, message: `Loaded ${count} stores with devices` }, null, 2)
      );
    }
  };

  const fetchStores = async () => {
    // Guard: skip if a fetch is already in flight (prevents duplicate invocations
    // from React Strict Mode double-firing or rapid config reloads).
    if (isFetchingStoresRef.current) {
      addLog('Store fetch already in progress — skipping duplicate call.', 'warn');
      return;
    }
    isFetchingStoresRef.current = true;
    setStoresLoading(true);
    setStoresFetchError(null);
    addLog('Fetching stores from Meraki API (live refresh)…');

    // Register listeners BEFORE invoking so we don't miss early events.
    let unlistenReady, unlistenDone;
    let unlistenIntuneReady, unlistenIntuneDone;
    try {
      unlistenIntuneReady = await listen('intune-network-ready', (event) => {
        const net = event.payload;
        setIntuneNetworks((prev) => ({
          ...prev,
          [net.network_number]: {
            network_name:           net.network_name,
            network_number:         net.network_number,
            location:               net.location,
            network_id:             net.network_id,
            network_base_url:       net.network_base_url ?? null,
            firewall_dashboard_url: net.firewall_dashboard_url ?? null,
            firewall_online:        net.firewall_online ?? false,
            switch_dashboard_url:   net.switch_dashboard_url ?? null,
            switch_online:          net.switch_online ?? false,
            devices:                net.devices || [],
          },
        }));
        const dc = net.devices?.length ?? 0;
        addLog(`Intune ${net.network_number} — ${net.location} (${dc} Windows device${dc !== 1 ? 's' : ''})`);
      });

      unlistenIntuneDone = await listen('intune-fetch-complete', (event) => {
        const newly = event.payload?.newly_fetched ?? 0;
        addLog(`Intune fetch complete — ${newly} network${newly !== 1 ? 's' : ''} fetched.`, 'success');
        setIntuneFetchLoading(false);
      });
    } catch (listenErr) {
      addLog(`Could not register Intune stream listener: ${listenErr}`, 'warn');
    }

    try {
      unlistenReady = await listen('oms-network-ready', (event) => {
        const store = event.payload;
        const devCount = store.devices?.length ?? 0;
        addLog(`Store ${store.store_number} — ${store.store_name} (${devCount} device${devCount !== 1 ? 's' : ''})`);
        const { storeId, storeInfo, devicesArr } = buildSingleStoreEntry(store);
        setStores((prev) => ({ ...prev, [storeId]: storeInfo }));
        setDevices((prev) => ({ ...prev, [storeId]: devicesArr }));

        // Collect duplicate device groups from this individual store event
        if (Array.isArray(store.duplicate_devices) && store.duplicate_devices.length > 0) {
          const newGroups = store.duplicate_devices.map((group) => ({
            store_number: store.store_number,
            store_name: store.store_name,
            device_name: group.name,
            candidates: group.candidates ?? [],
          }));
          setPendingDuplicates((prev) => {
            const filtered = prev.filter(
              (p) => !newGroups.some(
                (g) => g.store_number === p.store_number && g.device_name === p.device_name
              )
            );
            return [...filtered, ...newGroups];
          });
        }
      });

      // Clear loading as soon as all Rust tasks finish — before cache write completes.
      unlistenDone = await listen('oms-fetch-complete', (event) => {
        const newly = event.payload?.newly_fetched ?? 0;
        addLog(`Store fetch complete — ${newly} store${newly !== 1 ? 's' : ''} newly fetched.`, 'success');
        setStoresLoading(false);
        isFetchingStoresRef.current = false;
      });
    } catch (listenErr) {
      addLog(`Could not register store stream listener: ${listenErr}`, 'warn');
    }

    try {
      // Invoke triggers the Rust fetch; results stream in via events above.
      // The return value is the full merged array after cache write.
      const storesData = await invoke('get_oms_clients');
      const count = Array.isArray(storesData) ? storesData.length : Object.keys(storesData ?? {}).length;
      if (count === 0) {
        const msg = 'API returned 0 stores — verify MERAKI_API_KEY and ORG_ID are set and valid';
        addLog(msg, 'error');
        setStoresFetchError(msg);
      } else {
        addLog(`Cache updated — ${count} store${count !== 1 ? 's' : ''} total.`, 'success');
      }
    } catch (error) {
      const msg = error?.message || String(error) || 'Unknown error';
      addLog(`Error fetching stores: ${msg}`, 'error');
      setStoresFetchError(msg);
    } finally {
      if (unlistenReady) unlistenReady();
      if (unlistenDone) unlistenDone();
      if (unlistenIntuneReady) unlistenIntuneReady();
      if (unlistenIntuneDone) unlistenIntuneDone();
      // Ensure loading is always cleared even if the done event never arrived.
      setStoresLoading(false);
      isFetchingStoresRef.current = false;
    }
  };

  // Refresh only the currently-selected store — faster and cheaper on the API.
  const [storeRefreshing, setStoreRefreshing] = useState(false);

  const refreshSingleStore = async () => {
    if (!selectedStore) return;
    setStoreRefreshing(true);
    addLog(`Refreshing store ${selectedStore}…`);
    try {
      const updated = await invoke('refresh_single_store', { storeNumber: selectedStore });
      const devCount = updated?.devices?.length ?? 0;
      addLog(`Store ${selectedStore} refreshed — ${devCount} device${devCount !== 1 ? 's' : ''}`, 'success');
    } catch (err) {
      const msg = err?.message || String(err) || 'Unknown error';
      addLog(`Error refreshing store ${selectedStore}: ${msg}`, 'error');
    } finally {
      setStoreRefreshing(false);
    }
  };

  const fetchVersion = async () => {
    try {
      addLog('Fetching PROD MOMS version…');
      const momsVersion = await invoke('find_moms_version');
      setMVersion(momsVersion);
      if (momsVersion === 'UNKNOWN') {
        addLog('PROD MOMS version: regex did not match — check the URL or version format in Settings', 'warn');
      } else {
        addLog(`PROD MOMS version: ${momsVersion}`, 'success');
      }
    } catch (error) {
      const msg = error?.message || String(error);
      addLog(`Failed to fetch PROD MOMS version: ${msg}`, 'error');
    }
  };

  // Returns true if cache had data (live fetch can be skipped),
  // false if cache was empty or errored (live fetch is needed).
  const loadStoresFromCache = async () => {
    try {
      addLog('Checking disk cache for store data…');

      const cachedStores = await invoke('get_oms_clients_cache');

      if (!cachedStores || !Array.isArray(cachedStores) || cachedStores.length === 0) {
        addLog('Disk cache is empty — starting live fetch', 'warn');
        return false;
      }

      addLog(`Cache hit — loaded ${cachedStores.length} store${cachedStores.length !== 1 ? 's' : ''} from disk`, 'info');
      buildStoresFromRaw(cachedStores);
      return true;
    } catch (error) {
      addLog(`Cache read failed, starting live fetch: ${error?.message ?? error}`, 'warn');
      return false;
    }
  };

  const loadIntuneFromCache = async () => {
    try {
      const cached = await invoke('get_intune_clients_cache');
      if (!cached || !Array.isArray(cached) || cached.length === 0) return;
      const map = {};
      for (const net of cached) {
        map[net.network_number] = {
          network_name:           net.network_name,
          network_number:         net.network_number,
          location:               net.location,
          network_id:             net.network_id,
          network_base_url:       net.network_base_url ?? null,
          firewall_dashboard_url: net.firewall_dashboard_url ?? null,
          firewall_online:        net.firewall_online ?? false,
          switch_dashboard_url:   net.switch_dashboard_url ?? null,
          switch_online:          net.switch_online ?? false,
          devices:                net.devices || [],
        };
      }
      setIntuneNetworks(map);
      addLog(`Intune cache hit — loaded ${cached.length} network${cached.length !== 1 ? 's' : ''} from disk`, 'info');
    } catch {
      // No Intune cache yet — silently skip; data arrives on next full fetch.
    }
  };

  const refreshSingleIntuneNetwork = async () => {
    if (!selectedIntuneNetwork) return;
    setIntuneNetworkRefreshing(true);
    addLog(`Refreshing Intune network ${selectedIntuneNetwork}…`);
    try {
      const updated = await invoke('refresh_single_intune_network', { networkNumber: selectedIntuneNetwork });
      const devCount = updated?.devices?.length ?? 0;
      addLog(`Intune ${selectedIntuneNetwork} refreshed — ${devCount} Windows device${devCount !== 1 ? 's' : ''}`, 'success');
    } catch (err) {
      const msg = err?.message || String(err);
      addLog(`Error refreshing Intune network ${selectedIntuneNetwork}: ${msg}`, 'error');
    } finally {
      setIntuneNetworkRefreshing(false);
    }
  };

  const fetchBVersion = async () => {
    try {
      addLog('Fetching BETA MOMS version…');
      const momsBVersion = await invoke('find_moms_beta_version');
      setBVersion(momsBVersion);
      if (momsBVersion === 'UNKNOWN') {
        addLog('BETA MOMS version: regex did not match — check the URL or version format in Settings', 'warn');
      } else {
        addLog(`BETA MOMS version: ${momsBVersion}`, 'success');
      }
    } catch (error) {
      const msg = error?.message || String(error);
      addLog(`Failed to fetch BETA MOMS version: ${msg}`, 'error');
    }
  };

  const sendVNC = async () => {
    try {
      setVncLoading(true);
      const ipToUse = vncText.trim();

      if (!ipToUse) {
        throw new Error('IP address is required');
      }

      const ipRegex = /^(\d{1,3}\.){3}\d{1,3}$/;
      if (!ipRegex.test(ipToUse)) {
        throw new Error('Invalid IP address format');
      }

      const effectivePassword = getEffectivePassword(selectedStation);
      const stationType = selectedStation === 'admin' ? 'Admin' : 'Regular';
      addLog(`Launching VNC → ${ipToUse}:5900 (${stationType} station)`);

      const result = await invoke('launch_vnc_client', {
        ipAddress: ipToUse,
        port: 5900,
        password: effectivePassword,
      });

      addLog(`✅ VNC client launched for ${ipToUse}`, 'success');
      showAppToast(`VNC launched → ${ipToUse}`, 'success');
      setVncResponse(
        JSON.stringify(
          {
            success: true,
            message: 'VNC client launched successfully',
            ip: ipToUse,
            port: 5900,
            passwordUsed: vncPassword.trim()
              ? 'Custom password'
              : `Default (${stationType} station)`,
            details: result,
          },
          null,
          2
        )
      );
    } catch (error) {
      addLog(`❌ VNC launch failed: ${error.message}`, 'error');
      showAppToast(`VNC launch failed: ${error.message}`, 'error');
      setVncResponse(
        JSON.stringify(
          {
            error: error.message,
            ip: vncText,
            timestamp: new Date().toISOString(),
          },
          null,
          2
        )
      );
    } finally {
      setVncLoading(false);
    }
  };

  const sendUConnect = async () => {
    const ipToUse = vncText.trim();
    if (!ipToUse) return;
    const effectivePassword = getEffectivePassword(selectedStation);
    try {
      setUltraVncLoading(true);
      addLog(`Launching UltraVNC → ${ipToUse}:5900`);
      const result = await invoke('launch_ultravnc_client', { ipAddress: ipToUse, port: 5900, password: effectivePassword, dsmPlugin: null });
      addLog(`✅ UltraVNC launched for ${ipToUse}`, 'success');
      showAppToast(`UltraVNC launched → ${ipToUse}`, 'success');
      setVncResponse(JSON.stringify({ success: true, ip: ipToUse, port: 5900, client: 'UltraVNC', details: result }, null, 2));
    } catch (error) {
      addLog(`❌ UltraVNC launch failed: ${error.message ?? error}`, 'error');
      showAppToast(`UltraVNC launch failed: ${String(error.message ?? error)}`, 'error');
      setVncResponse(JSON.stringify({ error: String(error.message ?? error), ip: ipToUse, client: 'UltraVNC' }, null, 2));
    } finally {
      setUltraVncLoading(false);
    }
  };

  const stopIntunePing = () => {
    if (intunePingInterval) { clearInterval(intunePingInterval); setIntunePingInterval(null); }
    if (intunePingTimeout)  { clearTimeout(intunePingTimeout);   setIntunePingTimeout(null); }
    setIntunePingHistory([]);
    setIntunePingStatus('');
    intunePingSeqRef.current = 1;
  };

  const startIntunePing = (ipAddress) => {
    stopIntunePing();
    if (!ipAddress) return;
    setIntunePingStatus('Starting ping…');
    intunePingSeqRef.current = 1;
    const start = Date.now();

    const interval = setInterval(async () => {
      const seq = intunePingSeqRef.current++;
      try {
        const result = await invoke('ping_ip', { ipAddress });
        const elapsed = Math.floor((Date.now() - start) / 1000);
        const remaining = Math.max(0, 60 - elapsed);
        setIntunePingHistory((prev) => [...prev, {
          sequence: seq, ipAddress, success: result.success, time: result.time,
        }].slice(-6));
        setIntunePingStatus(
          result.success
            ? `Connected (${remaining}s remaining)`
            : `Unreachable (${remaining}s remaining)`
        );
      } catch (err) {
        setIntunePingHistory((prev) => [...prev, {
          sequence: seq, ipAddress, success: false, time: null,
        }].slice(-6));
      }
    }, 2000);

    const timeout = setTimeout(() => {
      stopIntunePing();
      setIntunePingStatus('Ping stopped — 60s timeout reached');
    }, 60000);

    setIntunePingInterval(interval);
    setIntunePingTimeout(timeout);
  };

  const handleIntuneDeviceSelection = (dev) => {
    stopIntunePing();
    setIntuneVncResponse('');
    if (selectedIntuneDevice?.mac === dev.mac && selectedIntuneDevice?.ip === dev.ip) {
      // Toggle off
      setSelectedIntuneDevice(null);
      return;
    }
    setSelectedIntuneDevice(dev);
    startIntunePing(dev.ip);
  };

  const sendIntuneVNC = async () => {
    const ip = (intuneIpOverride.trim() || selectedIntuneDevice?.ip?.trim());
    if (!ip) return;
    const password = intunePassword.trim() || 'storesales';
    try {
      setIntuneVncLoading(true);
      addLog(`Launching VNC → ${ip}:5900 (Intune device)`);
      const result = await invoke('launch_vnc_client', { ipAddress: ip, port: 5900, password });
      addLog(`✅ VNC client launched for ${ip}`, 'success');
      setIntuneVncResponse(JSON.stringify({ success: true, ip, port: 5900, details: result }, null, 2));
    } catch (error) {
      addLog(`❌ VNC launch failed: ${error.message}`, 'error');
      setIntuneVncResponse(JSON.stringify({ error: error.message, ip }, null, 2));
    } finally {
      setIntuneVncLoading(false);
    }
  };

  const sendIntuneUltraVNC = async () => {
    const ip = (intuneIpOverride.trim() || selectedIntuneDevice?.ip?.trim());
    if (!ip) return;
    const password = intunePassword.trim() || 'storesales';
    try {
      setIntuneUltraVncLoading(true);
      addLog(`Launching UltraVNC → ${ip}:5900 (Intune device)`);
      const result = await invoke('launch_ultravnc_client', { ipAddress: ip, port: 5900, password, dsmPlugin: null });
      addLog(`✅ UltraVNC launched for ${ip}`, 'success');
      setIntuneVncResponse(JSON.stringify({ success: true, ip, port: 5900, client: 'UltraVNC', details: result }, null, 2));
    } catch (error) {
      addLog(`❌ UltraVNC launch failed: ${error.message ?? error}`, 'error');
      setIntuneVncResponse(JSON.stringify({ error: String(error.message ?? error), ip, client: 'UltraVNC' }, null, 2));
    } finally {
      setIntuneUltraVncLoading(false);
    }
  };

  const launchVNCClientFallback = async (ipAddress, password) => {
    try {
      const vncClients = [
        { cmd: 'vncviewer.exe', args: [`${ipAddress}:5900`] },
        { cmd: 'open', args: [`vnc://${ipAddress}:5900`] },
        { cmd: 'vncviewer', args: [`${ipAddress}:5900`] },
        { cmd: 'realvnc-vncviewer', args: [`${ipAddress}:5900`] },
        { cmd: 'tigervnc', args: [`${ipAddress}:5900`] },
      ];

      let launched = false;

      for (const client of vncClients) {
        try {
          console.log(`Trying to launch: ${client.cmd} ${client.args.join(' ')}`);

          const command = new Command(client.cmd, client.args);
          await command.spawn();

          launched = true;
          console.log(`Successfully launched VNC client: ${client.cmd}`);
          return { success: true, client: client.cmd };
        } catch (error) {
          console.log(`Failed to launch ${client.cmd}:`, error.message);
          continue;
        }
      }

      if (!launched) {
        throw new Error('No VNC client found on system');
      }
    } catch (error) {
      console.error('All VNC client launch attempts failed:', error);
      throw error;
    }
  };

  const handleStoreSelection = (storeId, storeName) => {
    stopContinuousPing();

    setSelectedStore(storeId);
    setSelectedStation('');
    setVncText('');
    setSearchTerm(`${storeId} - ${storeName}`);
    setShowDropdown(false);
  };

  const handleStationSelection = (stationNumber) => {
    if (!selectedStore || !devices[selectedStore]) {
      alert('Please select a store first');
      return;
    }

    setSelectedStation(stationNumber);

    const device = devices[selectedStore].find(
      (d) =>
        d.name === stationNumber ||
        (stationNumber === 'admin' && d.name === 'Admin')
    );

    const finalIp = device ? device.deviceIP : '';
    setVncText(finalIp);

    if (finalIp) {
      startContinuousPing(finalIp);
    }
  };

  const filteredStores = Object.entries(stores).filter(
    ([storeId, storeData]) => {
      if (isDropdownToggled && showDropdown) return true;

      if (!searchTerm) return true;

      const searchLower = searchTerm.toLowerCase();
      return (
        storeId.toLowerCase().includes(searchLower) ||
        storeData.name.toLowerCase().includes(searchLower)
      );
    }
  );

  const hasStores = Object.keys(stores).length > 0;

  const handleSearchChange = (e) => {
    const value = e.target.value;
    const cursorPosition = e.target.selectionStart; // Save cursor position
    
    setSearchTerm(value);
    setShowDropdown(true);
    setIsDropdownToggled(false);

    if (value === '') {
      setSelectedStore('');
      setSelectedStation('');
      setVncText('');
    }
  };

  const handleInputFocus = () => {
    setShowDropdown(true);
    setIsDropdownToggled(true);
  };

  // ── Activity log helper ──────────────────────────────────────────────────
  const addLog = useCallback((msg, level = 'info') => {
    const now = new Date();
    const ts = now.toLocaleTimeString('en-US', {
      hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
    }) + '.' + String(now.getMilliseconds()).padStart(3, '0');
    setAppLogs((prev) => {
      const next = [...prev, { id: `${now.getTime()}-${Math.random()}`, ts, level, msg }];
      // Keep max 500 entries to avoid unbounded growth
      return next.length > 500 ? next.slice(next.length - 500) : next;
    });
    // Mirror every entry to <temp_dir>/ahiyakawo_vnc.log (fire-and-forget)
    invoke('write_app_log', { msg, level }).catch(() => {});
  }, []);

  const loadUwuStores = useCallback(async () => {
    setUwuStoresLoading(true);
    setUwuStoresError('');
    addLog('Fetching UWU store list…');
    try {
      const list = await invoke('pos_get_uwu_stores');
      const stores = Array.isArray(list) ? list : [];
      setUwuStores(stores);
      addLog(`UWU store list loaded — ${stores.length} store${stores.length !== 1 ? 's' : ''}`, 'success');
    } catch (e) {
      const msg = String(e);
      setUwuStoresError(msg);
      addLog(`UWU store fetch failed: ${msg}`, 'error');
    } finally {
      setUwuStoresLoading(false);
    }
  }, [addLog]);

  const clearSelection = () => {
    stopContinuousPing();

    setSearchTerm('');
    setSelectedStore('');
    setSelectedStation('');
    setVncText('');
    setShowDropdown(false);
  };

  // Drag and drop handlers
  const handleDragStart = (e, cardId) => {
    setDraggedCard(cardId);
    setDragOverCard(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', cardId);
    console.log('Drag started:', cardId);
  };

  const handleDragEnd = () => {
    console.log('Drag ended');
    setDraggedCard(null);
    setDragOverCard(null);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleDragEnter = (e, cardId) => {
    e.preventDefault();
    if (draggedCard && draggedCard !== cardId) {
      console.log('Drag entering:', cardId);
      setDragOverCard(cardId);
    }
  };

  const handleDragLeave = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX;
    const y = e.clientY;
    
    if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) {
      setDragOverCard(null);
    }
  };

  const handleDrop = (e, targetCardId) => {
    e.preventDefault();
    e.stopPropagation();
    
    console.log('Drop on:', targetCardId, 'Dragged:', draggedCard);
    
    if (!draggedCard || draggedCard === targetCardId) {
      setDraggedCard(null);
      setDragOverCard(null);
      return;
    }
  
    const viewKey = activeView.toLowerCase();
    
    if (viewKey === 'vnc') {
      const currentOrder = { ...cardOrder.vnc };
      let sourceColumn = null;
      let targetColumn = null;
      let draggedIndex = -1;
      let targetIndex = -1;
  
      // Find which column the dragged card is in
      if (currentOrder.fullWidth.includes(draggedCard)) {
        sourceColumn = 'fullWidth';
        draggedIndex = currentOrder.fullWidth.indexOf(draggedCard);
      } else if (currentOrder.left.includes(draggedCard)) {
        sourceColumn = 'left';
        draggedIndex = currentOrder.left.indexOf(draggedCard);
      } else if (currentOrder.right.includes(draggedCard)) {
        sourceColumn = 'right';
        draggedIndex = currentOrder.right.indexOf(draggedCard);
      }
  
      // Find which column the target card is in
      if (currentOrder.fullWidth.includes(targetCardId)) {
        targetColumn = 'fullWidth';
        targetIndex = currentOrder.fullWidth.indexOf(targetCardId);
      } else if (currentOrder.left.includes(targetCardId)) {
        targetColumn = 'left';
        targetIndex = currentOrder.left.indexOf(targetCardId);
      } else if (currentOrder.right.includes(targetCardId)) {
        targetColumn = 'right';
        targetIndex = currentOrder.right.indexOf(targetCardId);
      }
  
      if (draggedIndex === -1 || targetIndex === -1 || !sourceColumn || !targetColumn) {
        setDraggedCard(null);
        setDragOverCard(null);
        return;
      }
  
      // Remove from source column
      const newSourceArray = [...currentOrder[sourceColumn]];
      const [removed] = newSourceArray.splice(draggedIndex, 1);
  
      // Add to target column
      const newTargetArray = sourceColumn === targetColumn 
        ? newSourceArray 
        : [...currentOrder[targetColumn]];
      newTargetArray.splice(targetIndex, 0, removed);
  
      // Update state
      const newOrder = {
        ...currentOrder,
        [sourceColumn]: newSourceArray,
      };
      
      if (sourceColumn !== targetColumn) {
        newOrder[targetColumn] = newTargetArray;
      } else {
        newOrder[targetColumn] = newTargetArray;
      }
  
      setCardOrder({
        ...cardOrder,
        vnc: newOrder
      });
    } else {
      // Printer view (simpler, single column)
      const currentOrder = [...cardOrder.printer];
      const draggedIndex = currentOrder.indexOf(draggedCard);
      const targetIndex = currentOrder.indexOf(targetCardId);
  
      if (draggedIndex === -1 || targetIndex === -1) {
        setDraggedCard(null);
        setDragOverCard(null);
        return;
      }
  
      const [removed] = currentOrder.splice(draggedIndex, 1);
      currentOrder.splice(targetIndex, 0, removed);
  
      setCardOrder({
        ...cardOrder,
        printer: currentOrder
      });
    }
  
    setDraggedCard(null);
    setDragOverCard(null);
  };

  const resetLayout = () => {
    setCardOrder({
      vnc: ['storeSearch', 'stationTiles', 'connect', 'connection', 'vncResponse', 'appliances'],
      printer: ['storeSearch', 'printer']
    });
  };

  const checkForSavedKey = async (username) => {
    try {
      const result = await invoke('has_ahiyakawo_key', {
        username: username || 'default',
      });
      setHasSavedKey(result.success);
      return result.success;
    } catch (err) {
      console.error('Error checking for saved key:', err);
      setHasSavedKey(false);
      return false;
    }
  };

  // Update the forgetCredentials function to match Rust command name
  const forgetCredentials = async () => {
    const confirmLogout = window.confirm(
      'Are you sure you want to logout and remove saved credentials from this device?'
    );
    
    if (!confirmLogout) return;

    try {
      setConfigMessage('Removing saved credentials...');
      
      // Clear from keyring
      const result = await invoke('clear_ahiyakawo_key', {
        username: ahiyakawoUser.trim() || 'default',
      });

      // Also clear username from localStorage
      localStorage.removeItem('ahiyakawo_user');
      
      setAhiyakawoUser('');
      setAhiyakawoKey('');
      setConfigStatus('idle');
      
      if (result.success) {
        setConfigMessage('Logged out successfully. Credentials removed from secure storage.');
      } else {
        setConfigMessage('Logged out (Note: ' + result.message + ')');
      }
      
      console.log('Credentials forgotten');
      
      // Clear message after 3 seconds
      setTimeout(() => {
        setConfigMessage('');
      }, 3000);
    } catch (err) {
      console.error('Error removing credentials:', err);
      localStorage.removeItem('ahiyakawo_user');
      setAhiyakawoUser('');
      setAhiyakawoKey('');
      setConfigStatus('idle');
      setConfigMessage('Logged out (with errors: ' + (err.message || err) + ')');
    }
  };


  




  // Background / overflow is now handled entirely in index.css (html, body, #root)
  // so no JS patching of document.body.style is needed here.

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (!event.target.closest('.search-container')) {
        setShowDropdown(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  // UPDATED: Auto-config on mount
  useEffect(() => {
    const savedUser = localStorage.getItem('ahiyakawo_user') || '';

    if (savedUser) setAhiyakawoUser(savedUser);

    const tryAutoConfig = async () => {
      const user = savedUser || 'default';
      setConfigStatus('loading');
      setConfigMessage('Checking for saved credentials...');

      // 1. Instant LOCAL check — is there a saved key in the keyring? (no webhook)
      let keyExists = false;
      try {
        const has = await Promise.race([
          invoke('has_ahiyakawo_key', { username: user }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('t')), 6000)),
        ]);
        keyExists = !!has?.success;
      } catch { keyExists = false; }
      setHasSavedKey(keyExists);

      // 2. No saved key → show the manual key-entry form.
      if (!keyExists) {
        setConfigStatus('idle');
        setConfigMessage('');
        console.log('No saved credentials in keyring');
        return;
      }

      // 3. Key exists → load config from the webhook. If that fails/times out we
      //    stay in "reconnecting" (Retry + auto-retry) rather than dumping the
      //    user back to the login form for a key they already have saved.
      attemptReconnectRef.current();
    };

    tryAutoConfig();
  }, []); // eslint-disable-line

  // Load config from the webhook using the SAVED keyring key (no manual entry).
  const attemptReconnect = useCallback(async () => {
    const user = (localStorage.getItem('ahiyakawo_user') || '').trim() || 'default';
    setConfigStatus('loading');
    setConfigMessage('Reconnecting…');
    try {
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('timed out')), 12000));
      const result = await Promise.race([
        invoke('load_config_from_webhook', { ahiyakawoKey: '', user }),
        timeout,
      ]);
      if (result.success) {
        setConfigStatus('success');
        setConfigMessage(result.message || 'Configuration loaded from secure storage.');
      } else {
        setConfigStatus('reconnecting');
        setConfigMessage(result.message || 'Could not load configuration — will keep retrying.');
      }
    } catch {
      setConfigStatus('reconnecting');
      setConfigMessage('Reconnect failed — your saved key is still stored. Retrying…');
    }
  }, []);
  const attemptReconnectRef = useRef(attemptReconnect);
  attemptReconnectRef.current = attemptReconnect;

  // Auto-retry the webhook a few times while reconnecting; the manual Retry
  // button remains after that.
  useEffect(() => {
    if (configStatus !== 'reconnecting') { reconnectTriesRef.current = 0; return; }
    if (reconnectTriesRef.current >= 4) return;
    const id = setTimeout(() => { reconnectTriesRef.current += 1; attemptReconnect(); }, 5000);
    return () => clearTimeout(id);
  }, [configStatus, attemptReconnect]);

  // UPDATED: Config load function with proper parameter naming
  const runConfigLoad = async () => {
    if (!ahiyakawoKey.trim()) {
      setConfigStatus('error');
      setConfigMessage('Please enter your Ahiyakawo key.');
      return;
    }

    setConfigStatus('loading');
    setConfigMessage('Validating credentials...');

    try {
      // Timeout guard so a slow/unreachable webhook (or a backend mid-restart)
      // can't leave this stuck on "Validating credentials…" forever.
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Validation timed out — check your connection and try again.')), 15000));

      // First, test if the key is valid
      const result = await Promise.race([
        invoke('load_config_from_webhook', {
          ahiyakawoKey: ahiyakawoKey.trim(),
          user: ahiyakawoUser.trim() || 'default',
        }),
        timeout,
      ]);

      if (!result.success) {
        setConfigStatus('error');
        setConfigMessage(result.message || 'Failed to validate credentials.');
        return;
      }

      // If valid and user wants to remember, save to KEYRING ONLY
      if (rememberKey) {
        setConfigMessage('Saving credentials to secure storage...');
        
        try {
          const saveResult = await invoke('save_ahiyakawo_key', {
            username: ahiyakawoUser.trim() || 'default',
            key: ahiyakawoKey.trim(),
          });

          if (saveResult.success) {
            console.log('Credentials saved to keyring');
          } else {
            console.warn('Failed to save to keyring:', saveResult.message);
          }
        } catch (saveErr) {
          console.error('Error saving to keyring:', saveErr);
        }
      }

      // Only save username to localStorage (not sensitive)
      if (ahiyakawoUser.trim()) {
        localStorage.setItem('ahiyakawo_user', ahiyakawoUser.trim());
      }

      // Success!
      setConfigStatus('success');
      setConfigMessage(result.message || 'Configuration loaded successfully!');
      
      // Clear the key from memory for security
      setAhiyakawoKey('');

    } catch (err) {
      console.error('Configuration error:', err);
      setConfigStatus('error');
      setConfigMessage(String(err?.message || err));
    }
  };

  useEffect(() => {
    if (configStatus !== 'success') return;

    const initializeApp = async () => {
      addLog('Initializing Ahiyakawo VNC Manager…');
      loadUwuStores(); // start in background — no await, Store view will be ready by the time user navigates there
      loadIntuneFromCache(); // populate Intune view from cache while live fetch runs
      const cacheHit = await loadStoresFromCache();

      // Only go live if the cache was empty or unreadable.
      // If cache had data, the user can trigger a live refresh manually via the ⌄ menu.
      if (!cacheHit) {
        fetchStores();
      }

      fetchVersion();
      fetchBVersion();

      // Validate POS session in the background. If the cached cookies have
      // expired, trigger a silent headless re-fetch so the Store view is ready
      // by the time the user navigates to it.
      invoke('pos_validate_session').then(r => {
        if (r.success) {
          addLog(' POS session active');
        } else {
          addLog(`POS session expired — select a store in Store Manager to refresh`, 'warn');
        }
      }).catch(() => {
        addLog('Could not validate POS session — select a store in Store Manager to refresh', 'warn');
      });
    };

    initializeApp();

    // Forward Rust-emitted app-log events into the activity log.
    let unlistenAppLog;
    listen('app-log', (ev) => {
      const { msg, level } = ev.payload ?? {};
      if (msg) addLog(msg, level ?? 'info');
    }).then(fn => { unlistenAppLog = fn; });

    const THIRTY_MIN = 30 * 60 * 1000;

    const intervalId = setInterval(() => {
      console.log('Auto-refreshing MOMS versions...');
      fetchVersion();
      fetchBVersion();
    }, THIRTY_MIN);

    return () => {
      clearInterval(intervalId);
      if (unlistenAppLog) unlistenAppLog();
    };
  }, [configStatus]);

  useEffect(() => {
    if (configStatus !== 'success') return;

    const loadCodaLinks = async () => {
      try {
        const links = await invoke('get_coda_store_links');
        const map = new Map(links.map((row) => [String(row.store).trim(), row]));
        setCodaByStore(map);
        console.log('Loaded Coda store links:', map);
      } catch (error) {
        console.error('Failed to load Coda store links:', error);
      }
    };

    loadCodaLinks();
  }, [configStatus]);

  // Auto-scroll activity log to bottom when modal opens
  useEffect(() => {
    if (showBottomModal && bottomModalScrollRef.current) {
      bottomModalScrollRef.current.scrollTop = bottomModalScrollRef.current.scrollHeight;
    }
  }, [showBottomModal]);

  useEffect(() => {
    return () => {
      if (pingInterval) {
        clearInterval(pingInterval);
      }
      if (pingTimeout) {
        clearTimeout(pingTimeout);
      }
      if (printerPingInterval) {
        clearInterval(printerPingInterval);
      }
      if (printerPingTimeout) {
        clearTimeout(printerPingTimeout);
      }
    };
  }, [pingInterval, pingTimeout, printerPingInterval, printerPingTimeout]);

  // Run cookie prefetch once after successful login — never again.
  useEffect(() => {
    if (configStatus !== 'success' || prefetchStarted.current) return;

    let unlisten;
    let active = true;

    (async () => {
      try {
        // Yield to the event loop so React StrictMode can fire cleanup before we
        // register the listener or set prefetchStarted — preventing a double-invoke.
        await new Promise(resolve => setTimeout(resolve, 0));
        if (!active) return;

        let failedCount = 0;
        unlisten = await listen('pos-prefetch-progress', (ev) => {
          if (!active) return;
          const { completed, total, success } = ev.payload;
          if (!success) failedCount++;
          setCookiePrefetch(prev => ({
            completed,
            total,
            failed: (prev?.failed ?? 0) + (success ? 0 : 1),
          }));
          if (completed === total && total > 0) {
            const level = failedCount > 0 ? 'warn' : 'success';
            addLog(
              `Cookie prefetch complete — ${completed - failedCount}/${total} succeeded${failedCount > 0 ? `, ${failedCount} failed` : ''}`,
              level,
            );
          }
        });

        if (!active) { unlisten(); return; }
        prefetchStarted.current = true;

        addLog('Starting POS cookie prefetch for all stores…');
        invoke('pos_prefetch_all_cookies').catch((e) => {
          addLog(`Cookie prefetch failed: ${String(e)}`, 'error');
        });
      } catch (e) {
        addLog(`Cookie prefetch setup failed: ${String(e)}`, 'error');
      }
    })();

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [configStatus, addLog]); // eslint-disable-line

  // Fetch app version, then check for updates on mount and silently every 6 hours.
  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => {});

    let lastSeen = null; // only log/notify when a *new* version appears
    const runCheck = (silent) => {
      checkUpdate()
        .then((update) => {
          if (update) {
            setUpdateInfo({ available: update.version, update });
            if (update.version !== lastSeen) {
              lastSeen = update.version;
              addLog(`Update available: v${update.version}`, 'success');
            }
          } else {
            setUpdateInfo(null);
            lastSeen = null;
          }
        })
        .catch((err) => { if (!silent) addLog(`Update check failed: ${String(err)}`, 'warn'); });
    };

    runCheck(false);
    const t = setInterval(() => runCheck(true), 6 * 60 * 60 * 1000); // 6h
    return () => clearInterval(t);
  }, []); // eslint-disable-line

  // Keep the live keybind map in a ref so the (once-registered) key handler reads
  // the latest bindings without re-subscribing.
  const keybindsRef = useRef(getKeybinds());
  useEffect(() => {
    const sync = () => { keybindsRef.current = getKeybinds(); };
    window.addEventListener(KEYBINDS_EVENT, sync);
    return () => window.removeEventListener(KEYBINDS_EVENT, sync);
  }, []);

  // Keyboard shortcuts. Zoom (Ctrl +/-/0) and Esc are fixed; the rest are
  // user-rebindable via Settings → Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e) => {
      // App-wide zoom for the CURRENT mode (fixed; works even while typing).
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const m = modeRef.current;
        if (e.key === '=' || e.key === '+') { e.preventDefault(); setAppZoom(m, getAppZoom(m) + 0.1); return; }
        if (e.key === '-' || e.key === '_') { e.preventDefault(); setAppZoom(m, getAppZoom(m) - 0.1); return; }
        if (e.key === '0') { e.preventDefault(); setAppZoom(m, 1.0); return; }
      }

      const combo = comboFromEvent(e);
      if (combo) {
        const b = keybindsRef.current;
        const el = e.target;
        const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
        const hasMod = e.ctrlKey || e.metaKey || e.altKey;
        // Bare-key shortcuts (e.g. "F") are ignored while typing; modifier ones fire.
        if (!typing || hasMod) {
          if (combo === b.focusMode)     { e.preventDefault(); setFocusMode(v => !v); return; }
          if (combo === b.fullscreen)    { e.preventDefault(); setDisplayMode(getDisplayMode() === 'fullscreen' ? 'windowed' : 'fullscreen'); return; }
          if (combo === b.toggleSidebar) { e.preventDefault(); setSidebarCollapsed(v => !v); return; }
          if (combo === b.toggleFooter)  { e.preventDefault(); setFooterCollapsed(v => !v); return; }
        }
      }

      if (e.key === 'Escape') setFocusMode(false); // fixed
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Keep displayMode in sync when changed from Settings (or another listener).
  useEffect(() => {
    const onChange = () => setDisplayModeState(getDisplayMode());
    window.addEventListener(DISPLAY_EVENT, onChange);
    return () => window.removeEventListener(DISPLAY_EVENT, onChange);
  }, []);

  // Persist the collapse layout so it's remembered across launches.
  useEffect(() => { saveSidebarCollapsed(sidebarCollapsed); }, [sidebarCollapsed]);
  useEffect(() => { saveFooterCollapsed(footerCollapsed); }, [footerCollapsed]);

  // Prewarm the SNET DID + IVR caches in the background once authenticated, so the
  // first DID lookup (SNET tab / Ultra Store) is instant. No-ops without SNET creds.
  useEffect(() => {
    if (configStatus !== 'success') return;
    invoke('snet_prewarm').catch(() => {});
  }, [configStatus]);

  // Measure the real header height so the sidebar tab aligns to its actual bottom.
  useEffect(() => {
    const measure = () => { if (headerRef.current) setHeaderH(headerRef.current.offsetHeight); };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [activeView, focusMode, sidebarCollapsed]);

  // Current window mode drives which app-zoom value is active.
  const zoomMode = focusMode ? 'focus' : (displayMode === 'fullscreen' ? 'fullscreen' : 'normal');
  const modeRef = useRef(zoomMode);
  modeRef.current = zoomMode;

  // Apply the active mode's zoom to the whole UI (root CSS zoom). Re-applies when
  // the mode changes or when its value is edited (Settings/hotkeys → event).
  useEffect(() => {
    const apply = () => { document.documentElement.style.zoom = String(getAppZoom(modeRef.current)); };
    apply();
    window.addEventListener(APP_ZOOM_EVENT, apply);
    return () => window.removeEventListener(APP_ZOOM_EVENT, apply);
  }, [zoomMode]);

  // Actual OS fullscreen = the persisted display mode OR focus mode (kiosk) while active.
  useEffect(() => {
    getCurrentWindow().setFullscreen(displayMode === 'fullscreen' || focusMode).catch(() => {});
  }, [displayMode, focusMode]);

  const toggleFullscreen = () => setDisplayMode(displayMode === 'fullscreen' ? 'windowed' : 'fullscreen');

  const handleInstallUpdate = async () => {
    if (!updateInfo?.update) return;
    setUpdateDownloading(true);
    try {
      addLog(`Downloading update v${updateInfo.available}…`);
      await updateInfo.update.downloadAndInstall();
      addLog('Update installed — relaunching…', 'success');
      await relaunch();
    } catch (err) {
      addLog(`Update install failed: ${String(err)}`, 'error');
      setUpdateDownloading(false);
    }
  };

  // Login screen when not authenticated
  if (configStatus !== 'success') {
    const isError = configStatus === 'error';
    const isLoading = configStatus === 'loading';

    // Fast path: a key is already saved → never dump the user back to the key
    // form on a webhook hiccup. Show a Reconnecting card (auto-retries + Retry).
    const showReconnect = hasSavedKey && !showManualEntry
      && (configStatus === 'reconnecting' || configStatus === 'loading');
    if (showReconnect) {
      return (
        <div style={{ minHeight: '100vh', background: T.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px', boxSizing: 'border-box' }}>
          <div style={{ maxWidth: '420px', width: '100%', boxSizing: 'border-box' }}>
            <Card>
              <CardHeader title="Reconnecting…" subtitle="Your key is saved on this device — restoring your environment." />
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%', boxSizing: 'border-box' }}>
                {configMessage && (
                  <pre style={{ margin: 0, padding: '8px 10px', borderRadius: '10px', backgroundColor: T.bg, border: `0.5px solid ${T.border}`, fontFamily: 'monospace', fontSize: '0.8rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: T.soft, boxSizing: 'border-box', width: '100%' }}>
                    {configMessage}
                  </pre>
                )}
                <button
                  type="button"
                  onClick={attemptReconnect}
                  disabled={configStatus === 'loading'}
                  style={{ marginTop: '4px', width: '100%', padding: '10px 14px', borderRadius: '999px', border: 'none', backgroundColor: configStatus === 'loading' ? T.dim : T.accent, color: configStatus === 'loading' ? T.muted : '#05181A', fontSize: '0.9rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', cursor: configStatus === 'loading' ? 'not-allowed' : 'pointer', boxSizing: 'border-box' }}
                >
                  {configStatus === 'loading' ? 'Reconnecting…' : 'Retry'}
                </button>
                <button
                  type="button"
                  onClick={() => { setShowManualEntry(true); setConfigStatus('idle'); setConfigMessage(''); }}
                  style={{ background: 'none', border: 'none', color: T.muted, fontSize: '0.78rem', cursor: 'pointer', textDecoration: 'underline', alignSelf: 'center' }}
                >
                  Enter a different key manually
                </button>
              </div>
            </Card>
          </div>
        </div>
      );
    }

    return (
      <div
        style={{
          minHeight: '100vh',
          background: T.bg,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          boxSizing: 'border-box',
        }}
      >
        {/* ADD max-width and ensure proper box-sizing */}
        <div style={{ 
          maxWidth: '420px', 
          width: '100%',
          boxSizing: 'border-box',  // <-- IMPORTANT
        }}>
          <Card>
            <CardHeader
              title={isError ? 'Configuration Failed' : isLoading ? 'Loading...' : 'Configure Ahiyakawo VNC'}
              subtitle={
                isError
                  ? 'Unable to load environment from webhook. Fix the issue and retry.'
                  : isLoading
                  ? 'Please wait while we check for saved credentials...'
                  : 'Enter your Ahiyakawo key to load your environment.'
              }
            />
  
            {/* WRAP inputs in a container with proper sizing */}
            <div style={{ 
              display: 'flex', 
              flexDirection: 'column', 
              gap: '10px',
              width: '100%',  // <-- IMPORTANT
              boxSizing: 'border-box',  // <-- IMPORTANT
            }}>
              {/* Key input */}
              <div style={{ 
                width: '100%',  // <-- IMPORTANT
                boxSizing: 'border-box'  // <-- IMPORTANT
              }}>
                <label
                  style={{
                    display: 'block',
                    fontSize: '0.8rem',
                    color: T.text,
                    marginBottom: '4px',
                  }}
                >
                  Ahiyakawo Key
                </label>
                <input
                  type="password"
                  value={ahiyakawoKey}
                  onChange={(e) => setAhiyakawoKey(e.target.value)}
                  placeholder="Paste your key here"
                  disabled={isLoading}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: `1px solid ${T.border}`,
                    backgroundColor: T.bg,
                    color: T.text,
                    fontSize: '0.9rem',
                    outline: 'none',
                    opacity: isLoading ? 0.5 : 1,
                    boxSizing: 'border-box',
                  }}
                  onFocus={(e) => (e.target.style.borderColor = T.borderHi)}
                  onBlur={(e) => (e.target.style.borderColor = T.border)}
                />
              </div>

              {/* Optional user input */}
              <div style={{ 
                width: '100%',  // <-- IMPORTANT
                boxSizing: 'border-box'  // <-- IMPORTANT
              }}>
                <label
                  style={{
                    display: 'block',
                    fontSize: '0.8rem',
                    color: T.text,
                    marginBottom: '4px',
                  }}
                >
                  User (optional)
                </label>
                <input
                  type="text"
                  value={ahiyakawoUser}
                  onChange={(e) => setAhiyakawoUser(e.target.value)}
                  placeholder="e.g. user@company.com"
                  disabled={isLoading}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: `1px solid ${T.border}`,
                    backgroundColor: T.bg,
                    color: T.text,
                    fontSize: '0.9rem',
                    outline: 'none',
                    opacity: isLoading ? 0.5 : 1,
                    boxSizing: 'border-box',
                  }}
                  onFocus={(e) => (e.target.style.borderColor = T.borderHi)}
                  onBlur={(e) => (e.target.style.borderColor = T.border)}
                />
              </div>
  
              {/* Remember key checkbox */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '0.8rem',
                  color: T.muted,
                  marginTop: '4px',
                  opacity: isLoading ? 0.5 : 1,
                }}
              >
                <input
                  type="checkbox"
                  checked={rememberKey}
                  onChange={(e) => setRememberKey(e.target.checked)}
                  disabled={isLoading}
                />
                Remember this key on this device (secure storage)
              </label>
  
              {/* Message panel */}
              {configMessage && (
                <pre
                  style={{
                    margin: 0,
                    marginTop: '6px',
                    padding: '8px 10px',
                    borderRadius: '10px',
                    backgroundColor: T.bg,
                    border: `0.5px solid ${T.border}`,
                    fontFamily: 'monospace',
                    fontSize: '0.8rem',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    color: configStatus === 'error' ? T.rose : T.soft,
                    boxSizing: 'border-box',  // <-- ADD THIS
                    width: '100%',  // <-- ADD THIS
                    overflowWrap: 'break-word',  // <-- ADD THIS
                  }}
                >
                  {configMessage}
                </pre>
              )}
  
              {/* Button */}
              <button
                type="button"
                onClick={runConfigLoad}
                disabled={isLoading}
                style={{
                  marginTop: '12px',
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '999px',
                  border: 'none',
                  backgroundColor: isLoading ? T.dim : T.accent,
                  color: isLoading ? T.muted : '#05181A',
                  fontSize: '0.9rem',
                  fontWeight: 700,
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                  cursor: isLoading ? 'not-allowed' : 'pointer',
                  boxSizing: 'border-box',  // <-- ADD THIS
                }}
              >
                {isLoading ? 'Loading…' : 'Load Configuration'}
              </button>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  // Props bundle for renderCard — avoids repeating all state at every call site
  const cardProps = {
    draggedCard, dragOverCard,
    handleDragStart, handleDragEnd, handleDragOver, handleDragEnter, handleDragLeave, handleDrop,
    fetchStores, loadStoresFromCache, storesLoading, storesFetchError, setStoresFetchError,
    searchTerm, setSearchTerm, showDropdown, setShowDropdown,
    isDropdownToggled, setIsDropdownToggled,
    selectedStore, setSelectedStore, setSelectedStation, setVncText,
    clearSelection, filteredStores, handleStoreSelection, stores, hasStores,
    handleInputFocus, refreshSingleStore, storeRefreshing,
    devices, selectedStation, vncText,
    handleStationSelection, stopContinuousPing, openExternalLink,
    vncPassword, setVncPassword, vncLoading, vncResponse, sendVNC,
    ultraVncLoading, sendUConnect,
    pingLoading, pingHistory, pingStatus,
    codaByStore, uwuStores,
    sendTestPage, printerIP, printLoading,
  };

  // Ultra Store: derive the SNET store shape ({newNum, oldNum, name}) for the
  // currently-selected store from the VNC/Meraki roster.
  const ultraSnetStore = selectedStore
    ? { newNum: String(selectedStore), oldNum: stores[selectedStore]?.old_store_number || null, name: stores[selectedStore]?.store_name || String(selectedStore) }
    : null;
  // POS store_key for the selected Ultra Store store (via the UWU roster).
  const ultraStoreKey = selectedStore
    ? (uwuStores.find(s => String(s.pos_store_number) === String(selectedStore))?.store_key || null)
    : null;

  // Main app when authenticated
  return (
    <div
      style={{
        height: '100vh',
        width: '100%',
        maxWidth: '100vw',
        background: T.bg,
        margin: 0,
        padding: 0,
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
        overflow: 'hidden',
      }}
    >
      {/* App-level action toasts (VNC launch, printer test) */}
      <Toast toast={appToast} />

      {/* Auto-update banner */}
      {updateInfo && (
        <div
          style={{
            position: 'fixed',
            bottom: '16px',
            right: '16px',
            zIndex: 9999,
            background: T.surface,
            border: `0.5px solid ${T.borderMed}`,
            borderRadius: '12px',
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
            color: 'white',
            fontSize: '0.85rem',
            maxWidth: '340px',
          }}
        >
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 600, marginBottom: '2px', color: T.text }}>Update available</div>
            <div style={{ color: T.muted }}>v{updateInfo.available} is ready to install</div>
          </div>
          <button
            onClick={handleInstallUpdate}
            disabled={updateDownloading}
            style={{
              background: updateDownloading ? T.hover : T.accent,
              color: updateDownloading ? T.muted : '#05181A',
              border: 'none',
              borderRadius: '8px',
              padding: '6px 14px',
              cursor: updateDownloading ? 'default' : 'pointer',
              fontWeight: 600,
              fontSize: '0.8rem',
              whiteSpace: 'nowrap',
            }}
          >
            {updateDownloading ? 'Installing...' : 'Update Now'}
          </button>
          {!updateDownloading && (
            <button
              onClick={() => setUpdateInfo(null)}
              style={{
                background: 'transparent',
                border: 'none',
                color: T.muted,
                cursor: 'pointer',
                fontSize: '1rem',
                lineHeight: 1,
                padding: '2px 4px',
              }}
            >
              ×
            </button>
          )}
        </div>
      )}

      {/* Shell: sidebar + content column */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        {!focusMode && !sidebarCollapsed && (
          <Sidebar
            views={VIEWS}
            activeView={activeView}
            setActiveView={setActiveView}
            onOpenSettings={() => setActiveView('Settings')}
          />
        )}
        {/* Sidebar collapse/reopen tab — sits at the content's left edge, aligned to
            the header bottom; glyph flips so both actions share the one spot. */}
        {!focusMode && (
          <EdgeTab
            pos={{ left: sidebarCollapsed ? 0 : `${SIDEBAR_W}px`, top: `${headerH}px`, width: '15px', height: '46px', borderLeft: 'none', borderRadius: '0 8px 8px 0' }}
            glyph={sidebarCollapsed ? '›' : '‹'}
            title={sidebarCollapsed ? 'Show sidebar (Ctrl+B)' : 'Hide sidebar (Ctrl+B)'}
            onClick={() => setSidebarCollapsed(v => !v)}
          />
        )}
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
          <TopBar
            viewLabel={VIEW_LABELS[activeView]}
            appVersion={appVersion}
            mversion={mversion}
            bversion={bversion}
            pendingDuplicates={pendingDuplicates.length}
            latestLog={appLogs.length ? appLogs[appLogs.length - 1] : null}
            onOpenLog={() => setShowBottomModal(true)}
            onOpenDuplicates={() => setShowDuplicatesModal(true)}
            onOpenSettings={() => setActiveView('Settings')}
            focusMode={focusMode}
            onToggleFocus={() => setFocusMode(v => !v)}
            displayMode={displayMode}
            onToggleFullscreen={toggleFullscreen}
            updateAvailable={updateInfo?.available || null}
            innerRef={headerRef}
          />
          {/* Main Layout */}
          <main
            style={{
              flex: 1,
              // Ultra Store is data-dense and has its own inner sidebar — give it
              // a tighter page padding so content sits closer to the nav rail.
              padding: activeView === 'UltraStore' ? 'clamp(10px, 1.4vw, 14px)' : 'clamp(16px, 3vw, 28px)',
              paddingBottom: (focusMode || footerCollapsed) ? 'clamp(16px, 3vw, 28px)' : '96px',
              boxSizing: 'border-box',
              width: '100%',
              overflowY: 'auto',
              overflowX: 'hidden',
            }}
          >
        {/* HOME VIEW */}
        {activeView === 'Home' && (() => {
          const HOME_GROUPS = [
            {
              label: 'Field Ops',
              keys: ['UltraStore', 'StoreManager', 'VNC', 'Meraki'],
            },
            {
              label: 'Monitoring',
              keys: ['StatusBoard', 'ExpandShare', 'Ecobee'],
            },
            {
              label: 'Diagnostics',
              keys: ['Printer', 'Terminal', 'Snet'],
            },
            {
              label: 'Comms',
              keys: ['SmartIce', 'Outlook'],
            },
          ];
          const TileCard = ({ v }) => {
            const color = colorForKey(v.key);
            return (
            <button
              key={v.key}
              type="button"
              onClick={() => setActiveView(v.key)}
              style={{
                position: 'relative',
                background: T.card,
                border: `0.5px solid ${T.border}`,
                borderRadius: '12px',
                padding: '16px 16px 14px',
                cursor: 'pointer',
                textAlign: 'left',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                transition: 'border-color 0.18s, background 0.18s, transform 0.12s, box-shadow 0.18s',
                overflow: 'hidden',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.borderColor = color;
                e.currentTarget.style.background = `${color}14`;
                e.currentTarget.style.transform = 'translateY(-2px)';
                e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = T.border;
                e.currentTarget.style.background = T.card;
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.boxShadow = 'none';
              }}
            >
              {/* Subtle gradient glow */}
              <span style={{
                position: 'absolute', right: '-20px', top: '-20px',
                width: '70px', height: '70px', borderRadius: '50%',
                background: `radial-gradient(circle, ${color}30, transparent 70%)`,
                pointerEvents: 'none',
              }} />
              <div style={{
                width: '36px', height: '36px', borderRadius: '8px',
                background: `${color}22`, border: `0.5px solid ${color}55`,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                color, fontSize: '1.05rem', position: 'relative',
              }}>
                <NavIcon name={v.key} size={20} />
              </div>
              <div style={{ position: 'relative' }}>
                <div style={{ fontSize: '0.9rem', fontWeight: 700, color: T.text, marginBottom: '3px', letterSpacing: '-0.01em' }}>
                  {v.label}
                </div>
                <div style={{ fontSize: '0.72rem', color: T.muted, lineHeight: 1.4 }}>
                  {v.description}
                </div>
              </div>
            </button>
            );
          };
          const viewsByKey = Object.fromEntries(VIEWS.map(v => [v.key, v]));
          return (
            <div style={{ minHeight: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
            <div style={{
              display: 'flex', flexDirection: 'column', gap: '24px',
              width: '100%', maxWidth: '1040px', margin: '0 auto', padding: '24px 0',
            }}>
              <HomeHero
                storeCount={uwuStores.length}
                momsInSync={!!(mversion && bversion && mversion === bversion)}
                momsKnown={!!(mversion && bversion)}
                version={appVersion}
                toolCount={VIEWS.length - 1}
              />
              {HOME_GROUPS.map(group => (
                <div key={group.label} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{
                    fontSize: '0.66rem', fontWeight: 700, color: T.muted,
                    textTransform: 'uppercase', letterSpacing: '0.1em',
                    display: 'flex', alignItems: 'center', gap: '10px',
                  }}>
                    <span>{group.label}</span>
                    <span style={{ flex: 1, height: '0.5px', background: T.border }} />
                  </div>
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                    gap: '10px',
                  }}>
                    {group.keys.map(k => viewsByKey[k] && <TileCard key={k} v={viewsByKey[k]} />)}
                  </div>
                </div>
              ))}
              <QuickLinks />
            </div>
            </div>
          );
        })()}

        {activeView === 'VNC' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>
          <VncTabBar current="VNC" setActiveView={setActiveView} />
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: window.innerWidth < 768 ? '1fr' : '1fr 1fr',
              gap: '20px',
              alignItems: 'start',
              width: '100%',
              maxWidth: '100%',
              boxSizing: 'border-box',
            }}
          >
            {/* LEFT COLUMN — selection flow */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
              {renderCard('storeSearch', cardProps)}
              {renderCard('stationTiles', cardProps)}
              {renderCard('connect', cardProps)}
            </div>

            {/* RIGHT COLUMN — connection details */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
              {renderCard('connection', cardProps)}
              {renderCard('appliances', cardProps)}
              {renderCard('extraLinks', cardProps)}
            </div>
          </div>
          </div>
        ) : activeView === 'Corporate' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>
          <VncTabBar current="Corporate" setActiveView={setActiveView} />
          <CorporateVNCView addLog={addLog} />
          </div>
        ) : activeView === 'IntuneVNC' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>
          <VncTabBar current="IntuneVNC" setActiveView={setActiveView} />
          <IntuneVNCView
            intuneNetworks={intuneNetworks}
            fetchLoading={intuneFetchLoading}
            fetchError={intuneFetchError}
            selectedNetwork={selectedIntuneNetwork}
            setSelectedNetwork={(n) => {
              stopIntunePing();
              setSelectedIntuneDevice(null);
              setIntuneVncResponse('');
              setSelectedIntuneNetwork(n);
            }}
            selectedDevice={selectedIntuneDevice}
            onDeviceSelect={handleIntuneDeviceSelection}
            password={intunePassword}
            setPassword={setIntunePassword}
            ipOverride={intuneIpOverride}
            setIpOverride={setIntuneIpOverride}
            vncLoading={intuneVncLoading}
            sendVNC={sendIntuneVNC}
            uConnectLoading={intuneUltraVncLoading}
            sendUConnect={sendIntuneUltraVNC}
            networkRefreshing={intuneNetworkRefreshing}
            refreshNetwork={refreshSingleIntuneNetwork}
            openExternalLink={openExternalLink}
            onFullRefresh={() => {
              setIntuneFetchLoading(true);
              setIntuneFetchError(null);
              fetchStores();
            }}
          />
          </div>
        ) : activeView === 'Printer' ? (
          // PRINTER VIEW
          <div
            style={{
              maxWidth: '1600px',
              margin: '0 auto',
              width: '100%',
            }}
          >
            <ModuleHeader color={colorForKey('Printer')} title="Printer" subtitle="Manage and troubleshoot store printers" />
            <div style={{ height: '16px' }} />
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: window.innerWidth < 768 ? '1fr' : '1fr 1fr',
                gap: '20px',
                alignItems: 'start',
                width: '100%',
                maxWidth: '100%',
                boxSizing: 'border-box',
                marginBottom: '20px',
              }}
            >
              {/* LEFT COLUMN */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
                {renderCard('storeSearch', cardProps)}
                {selectedStore && (
                  <PrinterIPCardComponent
                    selectedPrinter={selectedPrinter}
                    printerIP={printerIP}
                    setPrinterIP={setPrinterIP}
                    printerPingInterval={printerPingInterval}
                    stopPrinterPing={stopPrinterPing}
                    startPrinterPing={startPrinterPing}
                  />
                )}
              </div>

              {/* RIGHT COLUMN */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', width: '100%', maxWidth: '100%', boxSizing: 'border-box' }}>
                {selectedStore && (
                  <>
                    <SelectPrinterCardComponent
                      selectedStore={selectedStore}
                      devices={devices}
                      selectedPrinter={selectedPrinter}
                      setSelectedPrinter={setSelectedPrinter}
                      setPrinterIP={setPrinterIP}
                      startPrinterPing={startPrinterPing}
                      printerIP={printerIP}
                    />
                    {renderCard('printer', cardProps)}
                  </>
                )}
              </div>
            </div>

          </div>
        ) : null}

        {/* TERMINAL VIEW — always mounted so PTY sessions survive view switches */}
        <div style={{ display: activeView === 'Terminal' ? 'flex' : 'none', flexDirection: 'column', gap: '16px', width: '100%' }}>
          <ModuleHeader color={colorForKey('Terminal')} title="Terminal" subtitle="SSH terminal sessions" />
          <TerminalView isVisible={activeView === 'Terminal'} />
        </div>

        {/* STATUS BOARD VIEW */}
        {activeView === 'StatusBoard' && (
          <div style={{ width: '100%', boxSizing: 'border-box' }}>
            <StatusBoardView addLog={addLog} uwuStores={uwuStores} />
          </div>
        )}

        {/* SMARTICE VIEW */}
        {activeView === 'SmartIce' && (
          <div style={{ width: '100%', boxSizing: 'border-box' }}>
            <SmartIceView addLog={addLog} />
          </div>
        )}

        {/* OUTLOOK VIEW */}
        {activeView === 'Outlook' && (
          <div style={{ width: '100%', boxSizing: 'border-box' }}>
            <OutlookView addLog={addLog} />
          </div>
        )}

        {/* SNET VIEW */}
        {activeView === 'Snet' && (
          <div style={{ width: '100%', boxSizing: 'border-box' }}>
            <SnetView addLog={addLog} stores={stores} />
          </div>
        )}

        {/* ULTRA STORE — one store drives VNC, Printer, POS, and SNET together */}
        {activeView === 'UltraStore' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>
            <ModuleHeader color={colorForKey('UltraStore')} title="Ultra Store" subtitle="Select a store — VNC, printer, POS, and phones all populate for it" />

            <div style={{ width: '100%' }}>
              {renderCard('storeSearch', cardProps, { compact: true })}
            </div>

            {!selectedStore ? (
              <div style={{ padding: '40px', textAlign: 'center', color: T.muted, fontSize: '0.9rem', border: `0.5px dashed ${T.border}`, borderRadius: '14px' }}>
                Pick a store above to load its VNC stations, printers, POS settings, and phone lines.
              </div>
            ) : (
              <>
                {/* Submodule selector — each tab gets the full width below */}
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {[['pause', 'Pause / Close', 'Snet'], ['vnc', 'VNC', 'VNC'], ['printer', 'Printer', 'Printer'], ['store', 'Store', 'StoreManager'], ['snet', 'SNET', 'Snet']].map(([key, label, colorKey]) => {
                    const active = ultraTab === key;
                    const c = colorForKey(colorKey);
                    return (
                      <button key={key} onClick={() => setUltraTab(key)} className="es-press"
                        style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 16px', borderRadius: '9px', cursor: 'pointer',
                          fontSize: '0.85rem', fontWeight: 700,
                          background: active ? `${c}22` : T.card2, border: `1px solid ${active ? c : T.border}`, color: active ? c : T.muted }}>
                        <span style={{ width: '8px', height: '8px', borderRadius: '2px', background: c }} />
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="es-in" key={ultraTab} style={{ width: '100%' }}>
                  {ultraTab === 'pause' && (
                    <UltraStorePauseView
                      storeNumber={selectedStore}
                      storeKey={ultraStoreKey}
                      snetStore={ultraSnetStore}
                      addLog={addLog}
                    />
                  )}

                  {ultraTab === 'vnc' && (
                    <div style={{ display: 'grid', gridTemplateColumns: window.innerWidth < 900 ? '1fr' : '1fr 1fr', gap: '20px', alignItems: 'start' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                        {renderCard('stationTiles', cardProps)}
                        {renderCard('connect', cardProps)}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                        {renderCard('connection', cardProps)}
                        {renderCard('appliances', cardProps)}
                      </div>
                    </div>
                  )}

                  {ultraTab === 'printer' && (
                    <div style={{ maxWidth: '760px' }}>{renderCard('printer', cardProps)}</div>
                  )}

                  {ultraTab === 'store' && (
                    <StoreManagerView
                      addLog={addLog}
                      cookiePrefetch={cookiePrefetch}
                      stores={uwuStores}
                      storesLoading={uwuStoresLoading}
                      storesError={uwuStoresError}
                      reloadStores={loadUwuStores}
                      autoStoreNumber={selectedStore}
                      embedded
                    />
                  )}

                  {ultraTab === 'snet' && (
                    <SnetView addLog={addLog} stores={stores} autoStore={ultraSnetStore} embedded />
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* STORE VIEW */}
        {activeView === 'StoreManager' && (
          <div style={{ width: '100%', boxSizing: 'border-box' }}>
            <StoreManagerView
              addLog={addLog}
              cookiePrefetch={cookiePrefetch}
              stores={uwuStores}
              storesLoading={uwuStoresLoading}
              storesError={uwuStoresError}
              reloadStores={loadUwuStores}
            />
          </div>
        )}

        {/* MERAKI VIEW */}
        {activeView === 'Meraki' && (
          <div style={{ width: '100%', boxSizing: 'border-box' }}>
            <MerakiView addLog={addLog} />
          </div>
        )}

        {activeView === 'ExpandShare' && (
          <div style={{ width: '100%', boxSizing: 'border-box' }}>
            <ExpandShareView addLog={addLog} onExit={() => setActiveView('Home')} />
          </div>
        )}

        {activeView === 'Ecobee' && (
          <div style={{ width: '100%', boxSizing: 'border-box' }}>
            <EcobeeView addLog={addLog} onExit={() => setActiveView('Home')} />
          </div>
        )}

        {/* SETTINGS — its own page: compact header + one centered panel */}
        {activeView === 'Settings' && (
          <div style={{ width: '100%', maxWidth: '1020px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <ModuleHeader color={colorForKey('Settings')} title="Settings" subtitle="App preferences, appearance, data, and credentials." />
            <SettingsView
              stores={stores}
              devices={devices}
              setStores={setStores}
              setDevices={setDevices}
              ahiyakawoUser={ahiyakawoUser}
              setAhiyakawoUser={setAhiyakawoUser}
              setConfigStatus={setConfigStatus}
              setConfigMessage={setConfigMessage}
              clearSelection={clearSelection}
              addLog={addLog}
              onLogout={forgetCredentials}
            />
          </div>
        )}
          </main>
        </div> {/* /content column */}
      </div> {/* /shell flex row */}

      {/* ── BOTTOM BAR EXPANDED MODAL ────────────────────────────────── */}
      {showBottomModal && (
        <div
          style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000 }}
          onMouseDown={e => { if (e.target === e.currentTarget) e.currentTarget._closeOnUp = true; }}
          onMouseUp={e => { if (e.currentTarget._closeOnUp && e.target === e.currentTarget) setShowBottomModal(false); e.currentTarget._closeOnUp = false; }}
        >
          <div
            style={{ backgroundColor: T.card, borderRadius: '16px', border: `0.5px solid ${T.border}`, width: 'min(92vw, 1100px)', height: '70vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.8)' }}
            onMouseDown={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', borderBottom: `0.5px solid ${T.border}`, flexShrink: 0 }}>
              <span style={{ fontSize: '0.9rem', fontWeight: 600, color: T.text }}>Status &amp; Activity</span>
              <button onClick={() => setShowBottomModal(false)} style={{ background: 'none', border: 'none', color: T.muted, fontSize: '1rem', cursor: 'pointer' }}>✕</button>
            </div>
            {/* Body — 50/50 */}
            <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
              {/* Left: Activity Log */}
              <div style={{ flex: 1, borderRight: `0.5px solid ${T.border}`, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                <div style={{ padding: '8px 14px', borderBottom: `0.5px solid ${T.border}`, fontSize: '0.65rem', fontWeight: 700, color: T.muted, textTransform: 'uppercase', letterSpacing: '0.06em', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Activity Log</span>
                  <button onClick={() => setAppLogs([])} style={{ background: 'none', border: `0.5px solid ${T.roseBorder}`, borderRadius: '6px', color: T.rose, fontSize: '0.7rem', padding: '1px 8px', cursor: 'pointer' }}>Clear</button>
                </div>
                <div ref={bottomModalScrollRef} style={{ flex: 1, overflowY: 'auto', padding: '10px 14px', fontFamily: 'monospace', fontSize: '0.75rem', lineHeight: 1.65 }}>
                  {appLogs.length === 0 ? (
                    <span style={{ color: T.dim, fontStyle: 'italic' }}>No activity yet…</span>
                  ) : (
                    appLogs.map((entry) => (
                      <div key={entry.id} style={{ display: 'flex', gap: '8px', flexWrap: 'nowrap' }}>
                        <span style={{ color: T.dim, flexShrink: 0 }}>[{entry.ts}]</span>
                        <span style={{ color: LOG_COLORS[entry.level] ?? LOG_COLORS.info, wordBreak: 'break-word' }}>{entry.msg}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
              {/* Right: Status */}
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                <div style={{ padding: '8px 14px', borderBottom: `0.5px solid ${T.border}`, fontSize: '0.65rem', fontWeight: 700, color: T.muted, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Status</div>
                <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px', fontFamily: 'monospace', fontSize: '0.78rem', lineHeight: 1.55 }}>
                  {activeView === 'Printer' ? (
                    printerIP ? (
                      <>
                        <div style={{ color: T.text, fontWeight: 600, marginBottom: '6px' }}>ping {printerIP}</div>
                        {printerPingHistory.length > 0 ? (
                          printerPingHistory.map((ping, i) => (
                            <div key={i} style={{ color: ping.success ? T.green : T.rose, marginBottom: '2px' }}>
                              {ping.success
                                ? `${new Date().toLocaleTimeString()}: 64 bytes from ${ping.ipAddress}: icmp_seq=${ping.sequence} ttl=125 time=${ping.time}`
                                : `Request timeout for icmp_seq ${ping.sequence}`}
                            </div>
                          ))
                        ) : (
                          <div style={{ color: T.muted, fontStyle: 'italic' }}>{printerPingStatus || 'Waiting for ping results…'}</div>
                        )}
                        {printerPingHistory.length > 0 && (
                          <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: `0.5px solid ${T.border}`, color: T.muted, fontSize: '0.72rem' }}>{printerPingStatus}</div>
                        )}
                        {printStatus !== null && (
                          <div style={{ marginTop: '12px', paddingTop: '10px', borderTop: `0.5px solid ${T.border}` }}>
                            <div style={{ color: T.muted, fontSize: '0.65rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '4px' }}>Test Print</div>
                            <div style={{ color: printStatus === 'success' ? T.green : printStatus === 'error' ? T.rose : T.amber }}>
                              {printStatus === 'sending' && 'Sending test page…'}
                              {printStatus === 'success' && 'Test page sent successfully'}
                              {printStatus === 'error' && 'Test page failed'}
                            </div>
                            {printDetails && (
                              <button
                                type="button"
                                onClick={() => { setShowBottomModal(false); setShowPrintModal(true); }}
                                style={{ background: 'none', border: 'none', padding: 0, marginTop: '6px', fontSize: '0.75rem', color: T.soft, cursor: 'pointer', textDecoration: 'underline' }}
                              >
                                View details
                              </button>
                            )}
                          </div>
                        )}
                      </>
                    ) : (
                      <div style={{ color: T.dim, fontStyle: 'italic' }}>Select a printer to start pinging</div>
                    )
                  ) : activeView === 'IntuneVNC' && selectedIntuneDevice ? (
                    <>
                      <div style={{ color: T.text, fontWeight: 600, marginBottom: '6px' }}>ping {selectedIntuneDevice.ip}</div>
                      {intunePingHistory.length > 0 ? (
                        intunePingHistory.map((ping, i) => (
                          <div key={i} style={{ color: ping.success ? T.green : T.rose, marginBottom: '2px' }}>
                            {ping.success
                              ? `${new Date().toLocaleTimeString()}: 64 bytes from ${ping.ipAddress}: icmp_seq=${ping.sequence} ttl=125 time=${ping.time}`
                              : `Request timeout for icmp_seq ${ping.sequence}`}
                          </div>
                        ))
                      ) : (
                        <div style={{ color: T.muted, fontStyle: 'italic' }}>{intunePingStatus || 'Waiting for ping results…'}</div>
                      )}
                      {intunePingHistory.length > 0 && (
                        <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: `0.5px solid ${T.border}`, color: T.muted, fontSize: '0.72rem' }}>{intunePingStatus}</div>
                      )}
                    </>
                  ) : selectedStation && vncText ? (
                    <>
                      <div style={{ color: T.text, fontWeight: 600, marginBottom: '6px' }}>ping {vncText}</div>
                      {pingHistory.length > 0 ? (
                        pingHistory.map((ping, i) => (
                          <div key={i} style={{ color: ping.success ? T.green : T.rose, marginBottom: '2px' }}>
                            {ping.success
                              ? `${new Date().toLocaleTimeString()}: 64 bytes from ${ping.ipAddress}: icmp_seq=${ping.sequence} ttl=125 time=${ping.time}`
                              : `Request timeout for icmp_seq ${ping.sequence}`}
                          </div>
                        ))
                      ) : (
                        <div style={{ color: T.muted, fontStyle: 'italic' }}>{pingStatus || 'Waiting for ping results…'}</div>
                      )}
                      {pingHistory.length > 0 && (
                        <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: `0.5px solid ${T.border}`, color: T.muted, fontSize: '0.72rem' }}>{pingStatus}</div>
                      )}
                    </>
                  ) : vncResponse ? (
                    <div style={{ color: T.text, whiteSpace: 'pre-wrap' }}>{vncResponse}</div>
                  ) : (
                    <div style={{ color: T.dim, fontStyle: 'italic' }}>No status yet. Select a store and station.</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── DUPLICATE DEVICE RECONCILIATION MODAL ────────────────────── */}
      {showDuplicatesModal && (
        <DuplicateDevicesModal
          groups={pendingDuplicates}
          selections={dupSelections}
          setSelections={setDupSelections}
          pingResults={dupPingResults}
          setPingResults={setDupPingResults}
          resolving={dupResolving}
          onClose={() => setShowDuplicatesModal(false)}
          onConfirm={async () => {
            setDupResolving(true);
            try {
              // Group resolutions by store_number
              const byStore = {};
              pendingDuplicates.forEach((group) => {
                const key = `${group.store_number}__${group.device_name}`;
                const keptMac = dupSelections[key];
                if (!keptMac) return; // skip unresolved groups
                if (!byStore[group.store_number]) byStore[group.store_number] = [];
                byStore[group.store_number].push({ device_name: group.device_name, kept_mac: keptMac });
              });

              for (const [storeNum, resolutions] of Object.entries(byStore)) {
                await invoke('resolve_duplicate_devices', {
                  storeNumber: storeNum,
                  resolutions,
                });
                addLog(`Resolved ${resolutions.length} duplicate(s) for store ${storeNum}`, 'success');
              }

              // Remove resolved groups from pendingDuplicates
              const resolvedKeys = new Set(
                Object.entries(dupSelections)
                  .filter(([, mac]) => mac)
                  .map(([key]) => key)
              );
              setPendingDuplicates((prev) =>
                prev.filter((g) => !resolvedKeys.has(`${g.store_number}__${g.device_name}`))
              );
              setDupSelections({});
              setDupPingResults({});
              setShowDuplicatesModal(false);
            } catch (err) {
              addLog(`Failed to resolve duplicates: ${err}`, 'error');
            } finally {
              setDupResolving(false);
            }
          }}
        />
      )}

      {/* Printer details modal */}
      {showPrintModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.75)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
          }}
          onClick={() => setShowPrintModal(false)}
        >
          <div
            style={{
              backgroundColor: T.card,
              borderRadius: '16px',
              border: `0.5px solid ${T.border}`,
              padding: '16px 18px',
              width: 'min(90vw, 520px)',
              maxHeight: '70vh',
              overflowY: 'auto',
              color: T.text,
              boxShadow: '0 20px 50px rgba(0,0,0,0.7)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '8px',
              }}
            >
              <h2 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 600 }}>Printer Test Details</h2>
              <button
                type="button"
                onClick={() => setShowPrintModal(false)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: T.muted,
                  fontSize: '1rem',
                  cursor: 'pointer',
                }}
              >
                ✕
              </button>
            </div>

            <pre
              style={{
                fontFamily: 'monospace',
                fontSize: '0.8rem',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                margin: 0,
              }}
            >
              {printDetails ? JSON.stringify(printDetails, null, 2) : 'No details available.'}
            </pre>
          </div>
        </div>
      )}

      {/* Footer collapse/reopen tab — right side. When open it sits at the TOP of
          the footer; when collapsed it drops to the bottom-right to reopen. */}
      {!focusMode && (
        <EdgeTab
          pos={{ right: 0, bottom: footerCollapsed ? 0 : `${FOOTER_H}px`, width: '46px', height: '15px', borderBottom: 'none', borderRight: 'none', borderRadius: '8px 0 0 0' }}
          glyph={footerCollapsed ? '▴' : '▾'}
          title={footerCollapsed ? 'Show status bar (Ctrl+J)' : 'Hide status bar (Ctrl+J)'}
          onClick={() => setFooterCollapsed(v => !v)}
        />
      )}

      {/* ── FIXED BOTTOM STATUS BAR ──────────────────────────────────── */}
      <div
        style={{
          position: 'fixed',
          bottom: 0,
          left: (focusMode || sidebarCollapsed) ? 0 : `${SIDEBAR_W}px`,
          right: 0,
          backgroundColor: T.surface,
          borderTop: `0.5px solid ${T.border}`,
          zIndex: 40,
          display: (focusMode || footerCollapsed) ? 'none' : 'flex',
          alignItems: 'stretch',
          minHeight: '72px',
        }}
      >
        {/* Left: Activity Log */}
        <div style={{ flex: 1, borderRight: `0.5px solid ${T.border}`, padding: '8px 14px', overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: '3px' }}>
          <div style={{ fontSize: '0.6rem', fontWeight: 700, color: T.muted, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Activity Log</div>
          <div style={{ fontFamily: 'monospace', fontSize: '0.72rem', lineHeight: 1.55, overflow: 'hidden', maxHeight: 'calc(2 * 0.72rem * 1.55)' }}>
            {appLogs.length === 0 ? (
              <div style={{ color: T.dim, fontStyle: 'italic' }}>No activity yet…</div>
            ) : (
              appLogs.slice(-2).map((entry) => (
                <div key={entry.id} style={{ display: 'flex', gap: '6px', whiteSpace: 'nowrap', overflow: 'hidden' }}>
                  <span style={{ color: T.dim, flexShrink: 0 }}>[{entry.ts}]</span>
                  <span style={{ color: LOG_COLORS[entry.level] ?? LOG_COLORS.info, overflow: 'hidden', textOverflow: 'ellipsis' }}>{entry.msg}</span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Right: Status */}
        <div style={{ flex: 1, padding: '8px 14px', overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: '3px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ fontSize: '0.6rem', fontWeight: 700, color: T.muted, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Status</div>
            <button
              onClick={() => setShowBottomModal(true)}
              title="Expand"
              style={{ background: 'none', border: 'none', color: T.muted, padding: 0, fontSize: '0.85rem', cursor: 'pointer', lineHeight: 1, display: 'flex', alignItems: 'center' }}
            >
              ⤢
            </button>
          </div>
          <div style={{ fontFamily: 'monospace', fontSize: '0.72rem', lineHeight: 1.55, overflow: 'hidden', maxHeight: 'calc(2 * 0.72rem * 1.55)' }}>
            {activeView === 'Printer' ? (
              printerIP ? (
                printerPingHistory.length > 0 ? (
                  printerPingHistory.slice(-2).map((ping, i) => (
                    <div key={i} style={{ color: ping.success ? T.green : T.rose, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {ping.success
                        ? `${new Date().toLocaleTimeString()}: 64 bytes from ${ping.ipAddress}: icmp_seq=${ping.sequence} ttl=125 time=${ping.time}`
                        : `Request timeout for icmp_seq ${ping.sequence}`}
                    </div>
                  ))
                ) : (
                  <div style={{ color: T.muted, fontStyle: 'italic', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {printerPingStatus || 'Waiting for ping results…'}
                  </div>
                )
              ) : (
                <div style={{ color: T.dim, fontStyle: 'italic' }}>Select a printer to start pinging</div>
              )
            ) : activeView === 'IntuneVNC' && selectedIntuneDevice ? (
              intunePingHistory.length > 0 ? (
                intunePingHistory.slice(-2).map((ping, i) => (
                  <div key={i} style={{ color: ping.success ? T.green : T.rose, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {ping.success
                      ? `${new Date().toLocaleTimeString()}: 64 bytes from ${ping.ipAddress}: icmp_seq=${ping.sequence} ttl=125 time=${ping.time}`
                      : `Request timeout for icmp_seq ${ping.sequence}`}
                  </div>
                ))
              ) : (
                <div style={{ color: T.muted, fontStyle: 'italic', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{intunePingStatus || 'Waiting for ping results…'}</div>
              )
            ) : selectedStation && vncText ? (
              pingHistory.length > 0 ? (
                pingHistory.slice(-2).map((ping, i) => (
                  <div key={i} style={{ color: ping.success ? T.green : T.rose, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {ping.success
                      ? `${new Date().toLocaleTimeString()}: 64 bytes from ${ping.ipAddress}: icmp_seq=${ping.sequence} ttl=125 time=${ping.time}`
                      : `Request timeout for icmp_seq ${ping.sequence}`}
                  </div>
                ))
              ) : (
                <div style={{ color: T.muted, fontStyle: 'italic', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{pingStatus || 'Waiting for ping results…'}</div>
              )
            ) : (
              <div style={{ color: T.dim, fontStyle: 'italic' }}>No status</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
