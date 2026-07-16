import React, { useState, useEffect } from 'react';
import { open } from '@tauri-apps/plugin-shell';
import { T } from '../constants/theme';
import { SM_BORDER, SM_BTN, SM_INPUT_BG, HOVER_BTN } from '../constants/storeManagerStyles';

const OLD_KEY  = 'home.quickLinks.v1';       // legacy mixed list (defaults + user)
const USER_KEY = 'home.quickLinks.user.v2';  // user-added links ONLY

// Always-present defaults, owned by code. These render on every launch and can't
// be deleted; editing DEFAULT_LINKS here updates them immediately for everyone.
// Only user-added links live in localStorage.
const DEFAULT_LINKS = [
  // Operations
  { label: 'Meraki Dashboard', url: 'https://dashboard.meraki.com',  icon: '📡', category: 'Operations' },
  { label: 'MOMS Cloud',       url: 'https://cloud.example-oms.com',   icon: '☁',  category: 'Operations' },
  { label: 'Store PBX', url: 'https://pbx.example.net',                  icon: '☎',  category: 'Operations' },
  { label: 'Corporate PBX', url: 'https://pbx2.example.net',                  icon: '☎',  category: 'Operations' },

  // Workflow
  { label: 'Coda',             url: 'https://coda.io',               icon: '📋', category: 'Workflow' },
  { label: 'Helpdesk Tickets', url: 'https://support.example.com', icon: '🎫', category: 'Workflow' },
  { label: 'Bitwarden Vault',  url: 'https://vault.bitwarden.com',   icon: '🔐', category: 'Workflow' },

  // Microsoft Admin
  { label: 'Microsoft 365 Admin', url: 'https://admin.microsoft.com',  icon: 'M', category: 'Microsoft Admin' },
  { label: 'Intune (Endpoint)',   url: 'https://intune.microsoft.com', icon: 'I', category: 'Microsoft Admin' },
  { label: 'Entra (Azure AD)',    url: 'https://entra.microsoft.com',  icon: 'E', category: 'Microsoft Admin' },
];

// User-added links only. Migrates the old mixed list once: keeps entries that
// aren't code defaults (the user's own additions), drops the old seeded defaults.
function loadUserLinks() {
  try {
    const v2 = localStorage.getItem(USER_KEY);
    if (v2 != null) {
      const parsed = JSON.parse(v2);
      return Array.isArray(parsed) ? parsed : [];
    }
    const oldRaw = localStorage.getItem(OLD_KEY);
    if (oldRaw) {
      const old = JSON.parse(oldRaw);
      const defUrls = new Set(DEFAULT_LINKS.map(d => d.url));
      const user = (Array.isArray(old) ? old : []).filter(l => l && !defUrls.has(l.url));
      localStorage.setItem(USER_KEY, JSON.stringify(user));
      return user;
    }
    return [];
  } catch {
    return [];
  }
}

function saveUserLinks(links) {
  try {
    localStorage.setItem(USER_KEY, JSON.stringify(links));
  } catch {
    // ignore quota errors
  }
}

function hostnameOf(url) {
  try {
    const u = new URL(url.startsWith('http') ? url : `https://${url}`);
    return u.hostname.replace(/^www\./, '');
  } catch {
    return url.replace(/^https?:\/\//, '').split('/')[0] || url;
  }
}

function normalizeUrl(url) {
  const t = url.trim();
  if (!t) return '';
  if (/^https?:\/\//i.test(t)) return t;
  return `https://${t}`;
}

// ── Add/edit modal ──────────────────────────────────────────────────────────
function LinkModal({ initial, onSave, onClose }) {
  const [label, setLabel] = useState(initial?.label || '');
  const [url, setUrl]     = useState(initial?.url || '');
  const [icon, setIcon]   = useState(initial?.icon || '');
  const [category, setCategory] = useState(initial?.category || '');

  const canSave = label.trim().length > 0 && url.trim().length > 0;

  function submit(e) {
    e?.preventDefault();
    if (!canSave) return;
    onSave({
      label: label.trim(),
      url: normalizeUrl(url),
      icon: icon.trim() || null,
      category: category.trim() || null,
    });
  }

  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000,
      }}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <form onSubmit={submit}
        style={{
          background: T.surface, border: SM_BORDER, borderRadius: '14px',
          padding: '20px', width: 'min(420px, 90vw)',
          display: 'flex', flexDirection: 'column', gap: '12px',
          boxShadow: '0 20px 60px rgba(0,0,0,0.8)',
        }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, color: T.text, fontSize: '1rem', fontWeight: 700 }}>
            {initial ? 'Edit link' : 'Add link'}
          </h3>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: T.muted, fontSize: '1.1rem', cursor: 'pointer', padding: '2px 6px' }}>×</button>
        </div>

        <Field label="Label">
          <input autoFocus value={label} onChange={e => setLabel(e.target.value)}
            placeholder="e.g. Domino's Franchisee Portal"
            style={inputStyle} />
        </Field>

        <Field label="URL">
          <input value={url} onChange={e => setUrl(e.target.value)}
            placeholder="https://example.com"
            style={inputStyle} />
        </Field>

        <div style={{ display: 'grid', gridTemplateColumns: '80px 1fr', gap: '10px' }}>
          <Field label="Icon">
            <input value={icon} onChange={e => setIcon(e.target.value.slice(0, 2))}
              placeholder="🍕"
              style={{ ...inputStyle, textAlign: 'center', fontSize: '1.05rem' }} />
          </Field>
          <Field label="Category (optional)">
            <input value={category} onChange={e => setCategory(e.target.value)}
              placeholder="Dashboards / Portals / …"
              style={inputStyle} />
          </Field>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '6px' }}>
          <button type="button" onClick={onClose} {...HOVER_BTN}
            style={{ ...SM_BTN, background: 'transparent', color: T.muted, border: SM_BORDER }}>
            Cancel
          </button>
          <button type="submit" disabled={!canSave} {...HOVER_BTN}
            style={{
              ...SM_BTN,
              background: canSave ? T.accent : T.card2,
              color: canSave ? '#05181A' : T.muted,
              cursor: canSave ? 'pointer' : 'default',
            }}>
            {initial ? 'Save' : 'Add'}
          </button>
        </div>
      </form>
    </div>
  );
}

const inputStyle = {
  background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '8px',
  color: T.text, padding: '8px 10px', fontSize: '0.82rem',
  outline: 'none', width: '100%', boxSizing: 'border-box',
};

function Field({ label, children }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
      <span style={{ color: T.muted, fontSize: '0.66rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{label}</span>
      {children}
    </label>
  );
}

// A small palette so each link gets its own consistent pop of color.
const LINK_PALETTE = ['#E8A838', '#3DCF8E', '#6E7AE6', '#56B6C2', '#C678DD', '#E05C6A', '#DB6D5A', '#4DD9CC', '#F0A35E', '#7CC4F0'];
function colorFor(seed) {
  let h = 0;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return LINK_PALETTE[h % LINK_PALETTE.length];
}

// ── Individual link tile ────────────────────────────────────────────────────
function LinkTile({ link, onOpen, onEdit, onDelete }) {
  const [hover, setHover] = useState(false);
  const [faviconOk, setFaviconOk] = useState(true);
  const initial = (link.icon || link.label.charAt(0) || '?').toUpperCase();
  const color = colorFor(link.url || link.label);
  const host = hostnameOf(link.url);
  const faviconUrl = `https://www.google.com/s2/favicons?sz=64&domain=${host}`;
  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        position: 'relative',
        border: `0.5px solid ${hover ? color : T.border}`,
        borderRadius: '10px',
        padding: '10px 12px',
        display: 'flex', alignItems: 'center', gap: '10px',
        cursor: 'pointer',
        transition: 'border-color 0.15s, background 0.15s, transform 0.12s, box-shadow 0.15s',
        transform: hover ? 'translateY(-2px)' : 'none',
        background: hover ? `${color}14` : T.card,
        boxShadow: hover ? `0 6px 18px ${color}22` : 'none',
      }}
      onClick={() => onOpen(link.url)}
      title={link.url}
    >
      <div style={{
        width: '34px', height: '34px', borderRadius: '8px',
        background: `${color}22`, border: `0.5px solid ${color}55`,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        color, fontSize: '1rem', fontWeight: 700, flexShrink: 0, overflow: 'hidden',
      }}>
        {faviconOk
          ? <img src={faviconUrl} alt="" width={18} height={18} style={{ borderRadius: '4px' }} onError={() => setFaviconOk(false)} />
          : initial}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
        <span style={{ color: T.text, fontSize: '0.82rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {link.label}
        </span>
        <span style={{ color: T.muted, fontSize: '0.68rem', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {hostnameOf(link.url)}
        </span>
      </div>
      {/* Hover-only edit/delete affordances — user links only (defaults are fixed) */}
      {hover && !link.isDefault && (
        <div style={{ display: 'flex', gap: '4px', position: 'absolute', top: '4px', right: '4px' }}>
          <button type="button"
            onClick={e => { e.stopPropagation(); onEdit(); }}
            title="Edit"
            style={iconBtn}>✎</button>
          <button type="button"
            onClick={e => { e.stopPropagation(); if (window.confirm(`Delete "${link.label}"?`)) onDelete(); }}
            title="Delete"
            style={{ ...iconBtn, color: T.rose }}>×</button>
        </div>
      )}
    </div>
  );
}

const iconBtn = {
  width: '20px', height: '20px', borderRadius: '4px',
  background: T.surface, border: `0.5px solid ${T.border}`,
  color: T.muted, fontSize: '0.78rem', lineHeight: 1, padding: 0,
  cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
};

// ── Main component ──────────────────────────────────────────────────────────
export function QuickLinks() {
  const [userLinks, setUserLinks] = useState(() => loadUserLinks());
  const [modalState, setModalState] = useState(null); // null | { mode:'add' } | { mode:'edit', uidx, link }

  useEffect(() => { saveUserLinks(userLinks); }, [userLinks]);

  function openLink(url) {
    open(url).catch(() => { /* swallow; user sees nothing happen */ });
  }
  function addLink(link)   { setUserLinks(prev => [...prev, link]); setModalState(null); }
  function editLink(link)  {
    if (modalState?.mode !== 'edit') return;
    const i = modalState.uidx;
    setUserLinks(prev => prev.map((l, idx) => idx === i ? link : l));
    setModalState(null);
  }
  function deleteLink(i)   { setUserLinks(prev => prev.filter((_, idx) => idx !== i)); }

  // Always-present code defaults + the user's own links. Defaults can't be
  // edited/deleted; user links carry their index (_uidx) for edit/delete.
  const allLinks = [
    ...DEFAULT_LINKS.map(l => ({ ...l, isDefault: true })),
    ...userLinks.map((l, i) => ({ ...l, isDefault: false, _uidx: i })),
  ];

  // Group by category. Uncategorized goes into '' bucket displayed first.
  const groups = (() => {
    const byCat = new Map();
    allLinks.forEach((l, idx) => {
      const cat = (l.category || '').trim();
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat).push({ ...l, _idx: idx });
    });
    const cats = Array.from(byCat.keys());
    cats.sort((a, b) => {
      if (a === '' && b !== '') return -1;
      if (b === '' && a !== '') return 1;
      return a.localeCompare(b);
    });
    return cats.map(cat => ({ name: cat || 'General', items: byCat.get(cat) }));
  })();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{
        fontSize: '0.66rem', fontWeight: 700, color: T.muted,
        textTransform: 'uppercase', letterSpacing: '0.1em',
        display: 'flex', alignItems: 'center', gap: '10px',
      }}>
        <span>Useful Links</span>
        <span style={{ flex: 1, height: '0.5px', background: T.border }} />
        <button onClick={() => setModalState({ mode: 'add' })} {...HOVER_BTN}
          style={{
            background: T.glow, border: `0.5px solid ${T.accent}`, borderRadius: '6px',
            color: T.accent, padding: '3px 8px', fontSize: '0.65rem', fontWeight: 700,
            cursor: 'pointer', letterSpacing: '0.06em',
          }}>
          + ADD
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {groups.map(g => (
          <div key={g.name} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {groups.length > 1 && (
              <span style={{ color: T.dim, fontSize: '0.66rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                {g.name}
              </span>
            )}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
              gap: '8px',
            }}>
              {g.items.map(l => (
                <LinkTile
                  key={l._idx}
                  link={l}
                  onOpen={openLink}
                  onEdit={() => setModalState({ mode: 'edit', uidx: l._uidx, link: l })}
                  onDelete={() => deleteLink(l._uidx)}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      {modalState && (
        <LinkModal
          initial={modalState.mode === 'edit' ? modalState.link : null}
          onClose={() => setModalState(null)}
          onSave={modalState.mode === 'edit' ? editLink : addLink}
        />
      )}
    </div>
  );
}
