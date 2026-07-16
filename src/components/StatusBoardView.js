import React, { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open as shellOpen } from '@tauri-apps/plugin-shell';
import { Card } from './Card';
import { T } from '../constants/theme';
import { getRefreshMin, REFRESH_EVENT } from '../constants/prefs';
import { colorForKey } from '../constants/moduleColors';
import { ModuleHeader, EmptyState, Spinner, CountPill } from './ModuleKit';

// Module-level cache so the board doesn't re-scan on every view switch.
const CACHE = { meraki: null, snet: null, oms: null }; // each: { data, ts }
const fresh = (entry, ttl) => entry && (Date.now() - entry.ts) < ttl;

const HOLIDAY_STATUS = { 1: 'Open', 2: 'Closed', 3: 'Holiday Hours', 4: 'Open Limited' };

const isOffline = (s) => String(s || '').trim().toLowerCase() === 'offline';
// First standalone 4-digit run in a string (store number), or null.
const num4 = (s) => { const m = String(s || '').match(/\b(\d{4})\b/); return m ? m[1] : null; };

// Healthy state — rendered subtly (no pill) so the red/amber problem chips pop.
const upMark = (done, key) => (
  <span key={key} style={{ fontSize: '0.7rem', fontWeight: 600, color: done ? T.green : T.dim, opacity: done ? 0.8 : 0.55 }}>
    {done ? '✓ up' : '…'}
  </span>
);

const chip = (text, kind, key) => {
  const map = {
    bad:  { bg: T.roseSubtle, fg: T.rose, bd: T.roseBorder },
    warn: { bg: 'rgba(232,168,56,0.15)', fg: T.amber, bd: T.amber },
    ok:   { bg: T.greenSubtle, fg: T.green, bd: T.green },
    info: { bg: T.glow, fg: T.accent, bd: T.accent },
    mute: { bg: T.card2, fg: T.muted, bd: T.border },
  }[kind] || { bg: T.card2, fg: T.muted, bd: T.border };
  return (
    <span key={key} style={{ background: map.bg, color: map.fg, border: `0.5px solid ${map.bd}`, borderRadius: '999px', padding: '1px 8px', fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap' }}>
      {text}
    </span>
  );
};

/**
 * Merge Meraki uplink, Snet phone-pause, and Oms online-pause datasets into
 * one entry per store (keyed by 4-digit store number). `omsDone`/etc. let the
 * card show a subsystem as ✓ up only when that scan actually completed.
 */
function buildStoreIndex({ meraki, snet, oms, uwuStores }) {
  const index = {};
  // Prefer a real (alphabetic) name over an empty or numeric-placeholder one.
  const betterName = (cur, nw) => {
    if (!nw) return cur || '';
    if (!cur) return nw;
    if (/^\d+$/.test(cur) && /[a-zA-Z]/.test(nw)) return nw;
    return cur;
  };
  const ensure = (key, name, city) => {
    if (!index[key]) index[key] = { key, storeNum: /^\d{4}$/.test(key) ? key : null, name: name || '', city: city || '', meraki: null, phones: [], online: [] };
    else { index[key].name = betterName(index[key].name, name); if (!index[key].city && city) index[key].city = city; }
    return index[key];
  };

  // store_key -> {num, name, city} from the POS store list (for Oms results).
  const keyToStore = {};
  (uwuStores || []).forEach(s => { if (s.store_key) keyToStore[s.store_key] = { num: String(s.pos_store_number || ''), name: s.store_name, city: s.city }; });

  // Valid store numbers from the current roster. Used to drop Meraki entries for
  // legacy/decommissioned networks (e.g. old "ORG-####" nets) that aren't stores.
  const rosterNums = new Set(Object.values(keyToStore).map(v => v.num).filter(Boolean));

  (meraki || []).filter(r => isOffline(r.wan1_status) || isOffline(r.wan2_status) || isOffline(r.cell_status)).forEach(r => {
    const n = num4(r.store) || num4(r.city);
    // When the roster is loaded, ignore networks with no matching store.
    if (rosterNums.size && (!n || !rosterNums.has(n))) return;
    ensure(n || `m:${r.store}`, r.store, r.city).meraki = r;
  });

  (snet || []).forEach(r => {
    const n = r.store_numbers?.[0] || null;
    // Same roster gate as Meraki: ignore phone pauses for DIDs that don't map to
    // a current store (e.g. legacy "ORG-####" numbers).
    if (rosterNums.size && (!n || !rosterNums.has(String(n)))) return;
    ensure(n || `s:${r.number}`, r.name, null).phones.push(r);
  });

  (oms?.stores || []).forEach(r => {
    const m = keyToStore[r.store_key];
    // Ignore Oms pauses for stores that don't match a current Coda roster
    // entry (e.g. closed/removed stores) — don't surface them as a card.
    if (!m) return;
    const n = /^\d{4}$/.test(m.num) ? m.num : null;
    ensure(n || `k:${r.store_key}`, m.name || r.label, m.city).online = r;
  });

  return Object.values(index).sort((a, b) => String(a.storeNum || a.name).localeCompare(String(b.storeNum || b.name)));
}

function StatusLine({ label, state, children }) {
  const dot = state === 'down' ? T.rose : state === 'up' ? T.green : T.muted;
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
      <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: dot, flexShrink: 0, transform: 'translateY(-1px)' }} />
      <span style={{ fontSize: '0.72rem', color: T.muted, width: '62px', flexShrink: 0 }}>{label}</span>
      <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center' }}>{children}</div>
    </div>
  );
}

// Worst severity present on a card: 'red' (network down) > 'amber' (any pause).
const severityOf = (s) => (s.meraki ? 'red' : 'amber');

function StoreCard({ s, merakiDone, snetDone, omsDone, onOpenMeraki }) {
  // Meraki
  const merakiState = s.meraki ? 'down' : (merakiDone ? 'up' : 'unknown');
  const merakiChips = s.meraki
    ? [isOffline(s.meraki.wan1_status) && chip('WAN1 offline', 'bad', 'w'), isOffline(s.meraki.wan2_status) && chip('WAN2 offline', 'bad', 'w2'), isOffline(s.meraki.cell_status) && chip('Cell offline', 'bad', 'c')].filter(Boolean)
    : [upMark(merakiDone, 'mu')];

  // Phones
  const phoneState = s.phones.length ? 'down' : (snetDone ? 'up' : 'unknown');
  const phoneChips = s.phones.length
    ? s.phones.map((p, i) => chip(`${p.desc} ${p.time_from}–${p.time_to}`, 'warn', `p${i}`))
    : [upMark(snetDone, 'pu')];

  // Online ordering (1st-party order types), third-party providers, and holiday
  // hours are shown on SEPARATE lines so it's clear which channel is affected.
  const o = s.online;
  const onlinePauses = o?.online_pauses || [];
  const tpopPauses   = o?.tpop_pauses || [];
  const holidays     = o?.holiday_today || [];
  const lineState = (n) => (n ? 'down' : (omsDone ? 'up' : 'unknown'));

  // Omit the name when it's empty or just repeats the store number.
  const cleanName = s.name && s.name !== s.storeNum && !/^\d{4}$/.test(s.name) ? s.name : '';
  const title = s.storeNum ? `${s.storeNum}${cleanName ? ` · ${cleanName}` : ''}` : (s.name || s.key);

  const accent = severityOf(s) === 'red' ? T.rose : T.amber;
  const [hover, setHover] = useState(false);

  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        height: '100%',
        transition: 'transform 0.15s ease, box-shadow 0.15s ease',
        transform: hover ? 'translateY(-2px)' : 'none',
        boxShadow: hover ? '0 6px 18px rgba(0,0,0,0.3)' : 'none',
        borderRadius: '16px',
      }}
    >
    <Card style={{ gap: '7px', borderLeft: `3px solid ${accent}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '1px' }}>
        <span style={{ fontWeight: 700, color: T.text, fontSize: '0.92rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
        {s.city && <span style={{ fontSize: '0.72rem', color: T.dim, flexShrink: 0 }}>{s.city}</span>}
      </div>
      <StatusLine label="Network" state={merakiState}>
        {s.meraki?.url
          ? <span style={{ cursor: 'pointer' }} onClick={() => onOpenMeraki(s.meraki.url)}>{merakiChips}</span>
          : merakiChips}
      </StatusLine>
      <StatusLine label="Phones" state={phoneState}>{phoneChips}</StatusLine>
      <StatusLine label="Online" state={lineState(onlinePauses.length)}>
        {onlinePauses.length ? onlinePauses.map((x, i) => chip(x.name, 'warn', `o${i}`)) : upMark(omsDone, 'ou')}
      </StatusLine>
      <StatusLine label="3rd Party" state={lineState(tpopPauses.length)}>
        {tpopPauses.length ? tpopPauses.map((x, i) => chip(x.name, 'warn', `t${i}`)) : upMark(omsDone, 'tu')}
      </StatusLine>
      {holidays.length > 0 && (
        <StatusLine label="Hours" state="down">
          {holidays.map((x, i) => chip(`${HOLIDAY_STATUS[x.status] || x.status}${x.note ? ` (${x.note})` : ''}`, 'bad', `h${i}`))}
        </StatusLine>
      )}
    </Card>
    </div>
  );
}

function StatCard({ value, label, color, accent }) {
  return (
    <Card style={{ gap: '2px', borderTop: `2px solid ${accent || T.border}` }}>
      <span style={{ fontSize: '1.9rem', fontWeight: 800, color: color || T.text, lineHeight: 1.05 }}>{value}</span>
      <span style={{ fontSize: '0.74rem', color: T.muted, fontWeight: 600 }}>{label}</span>
    </Card>
  );
}

/**
 * High-level Status Board: one card per affected store, showing Network (Meraki),
 * Phones (Snet pauses), and Online ordering (Oms pauses) status together.
 * Auto-loads all sources, caches 10 min, auto-refreshes every 10 min, manual
 * "Refresh all" forces fresh.
 */
export function StatusBoardView({ addLog, uwuStores = [] }) {
  const color = colorForKey('StatusBoard');
  const [refreshMin, setRefreshMin] = useState(getRefreshMin);
  const ttlRef = useRef(refreshMin * 60 * 1000);
  ttlRef.current = refreshMin * 60 * 1000;

  // Local copy of the store roster — seeded from the prop, but re-pulled fresh on
  // a forced refresh so removed/closed stores drop without an app restart.
  const [roster, setRoster] = useState(uwuStores);
  const rosterRef = useRef(roster);
  rosterRef.current = roster;
  useEffect(() => { setRoster(uwuStores); }, [uwuStores]);

  const [meraki, setMeraki] = useState(CACHE.meraki?.data || null);
  const [snet, setSnet]     = useState(CACHE.snet?.data || null);
  const [oms, setOms] = useState(CACHE.oms?.data || null);

  const [merakiLoading, setMerakiLoading] = useState(false);
  const [snetLoading, setSnetLoading]     = useState(false);
  const [omsLoading, setOmsLoading] = useState(false);
  const [errors, setErrors] = useState([]);

  const [omsProg, setOmsProg] = useState(null);
  const [lastFetch, setLastFetch]   = useState(CACHE.meraki?.ts ? new Date(CACHE.meraki.ts) : null);
  const inflight = useRef(false);

  useEffect(() => {
    const un = listen('pos-pause-scan-progress', (e) => setOmsProg({ completed: e.payload.completed, total: e.payload.total }));
    return () => { un.then(f => f()); };
  }, []);

  const loadMeraki = useCallback(async (force) => {
    if (!force && fresh(CACHE.meraki, ttlRef.current)) { setMeraki(CACHE.meraki.data); return; }
    setMerakiLoading(true);
    try { const r = await invoke('get_meraki_uplinks'); CACHE.meraki = { data: r, ts: Date.now() }; setMeraki(r); }
    catch (e) { setErrors(p => [...p, `Meraki: ${e}`]); addLog?.(`Meraki: ${e}`, 'error'); }
    finally { setMerakiLoading(false); }
  }, [addLog]);

  const loadSnet = useCallback(async (force) => {
    if (!force && fresh(CACHE.snet, ttlRef.current)) { setSnet(CACHE.snet.data); return; }
    setSnetLoading(true);
    try { const r = await invoke('snet_active_pauses', { date: null }); CACHE.snet = { data: r, ts: Date.now() }; setSnet(r); }
    catch (e) { setErrors(p => [...p, `Snet: ${e}`]); addLog?.(`Snet pauses: ${e}`, 'error'); }
    finally { setSnetLoading(false); }
  }, [addLog]);

  const loadOms = useCallback(async (force) => {
    if (!force && fresh(CACHE.oms, ttlRef.current)) { setOms(CACHE.oms.data); return; }
    // On a forced refresh, re-pull the store roster so removed/closed stores drop.
    let stores = rosterRef.current;
    if (force) {
      try {
        const fresh = await invoke('pos_get_uwu_stores');
        if (Array.isArray(fresh) && fresh.length) { stores = fresh; setRoster(fresh); }
      } catch (e) { addLog?.(`Store roster refresh failed: ${e}`, 'warn'); }
    }
    if (!stores.length) return;
    setOmsLoading(true); setOmsProg({ completed: 0, total: stores.length });
    try {
      const payload = stores.map(s => ({ store_key: s.store_key, label: `${s.store_name || s.store_key}${s.city ? ` ${s.city}` : ''}` }));
      const r = await invoke('pos_find_active_pauses', { stores: payload });
      CACHE.oms = { data: r, ts: Date.now() }; setOms(r);
    } catch (e) { setErrors(p => [...p, `Oms: ${e}`]); addLog?.(`Oms pauses: ${e}`, 'error'); }
    finally { setOmsLoading(false); setOmsProg(null); }
  }, [addLog]);

  const refreshAll = useCallback(async (force) => {
    if (inflight.current) return;
    inflight.current = true; setErrors([]);
    try { await Promise.allSettled([loadMeraki(force), loadSnet(force), loadOms(force)]); setLastFetch(new Date()); }
    finally { inflight.current = false; }
  }, [loadMeraki, loadSnet, loadOms]);

  // Re-read the interval when it's changed in Settings.
  useEffect(() => {
    const onChange = () => setRefreshMin(getRefreshMin());
    window.addEventListener(REFRESH_EVENT, onChange);
    return () => window.removeEventListener(REFRESH_EVENT, onChange);
  }, []);

  useEffect(() => {
    refreshAll(false);
    const t = setInterval(() => refreshAll(true), refreshMin * 60 * 1000);
    return () => clearInterval(t);
  }, [refreshAll, refreshMin]);

  // The roster prop loads async after mount; once it arrives, run the Oms scan
  // if it hasn't been cached yet (loadOms no longer re-runs on the prop alone).
  useEffect(() => {
    if (roster.length && !CACHE.oms) loadOms(false);
  }, [roster, loadOms]);

  const anyLoading  = merakiLoading || snetLoading || omsLoading;
  // Treat a subsystem as "done" whenever we have data for it — including stale
  // data from a prior fetch. This keeps previous values on screen during a
  // refresh instead of flipping every card to the "unknown" placeholder. Only
  // the very first load (no data yet) shows the loading placeholder.
  const merakiDone  = meraki !== null;
  const snetDone    = snet !== null;
  const omsDone  = oms !== null;

  const cards = buildStoreIndex({ meraki, snet, oms, uwuStores: roster })
    .sort((a, b) => {
      const rank = (s) => (severityOf(s) === 'red' ? 0 : 1);
      return rank(a) - rank(b) || String(a.storeNum || a.name).localeCompare(String(b.storeNum || b.name));
    });

  // Summary counts (stores affected per dimension)
  const cNetwork = cards.filter(s => s.meraki).length;
  const cPhones  = cards.filter(s => s.phones.length).length;
  const cOrder   = cards.filter(s => (s.online?.online_pauses?.length) || (s.online?.tpop_pauses?.length)).length;
  const cHoliday = cards.filter(s => s.online?.holiday_today?.length).length;
  const monitored = roster.length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>

      {/* Header */}
      <ModuleHeader
        color={color}
        title="Status Board"
        subtitle={`${cards.length} store${cards.length === 1 ? '' : 's'} need attention`}
        right={
          <div className="es-in" style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            {cards.length > 0 && (
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                {cNetwork > 0 && chip(`${cNetwork} network`, 'bad', 'sn')}
                {cPhones  > 0 && chip(`${cPhones} phones`, 'warn', 'sp')}
                {cOrder   > 0 && chip(`${cOrder} ordering`, 'warn', 'so')}
              </div>
            )}
            {omsLoading && omsProg && (
              <span style={{ fontSize: '0.72rem', color: T.soft }}>Scanning ordering {omsProg.completed}/{omsProg.total}…</span>
            )}
            {lastFetch && !anyLoading && (
              <span style={{ fontSize: '0.82rem', color: T.text, fontWeight: 600 }}>Updated {lastFetch.toLocaleTimeString()}</span>
            )}
            <button
              onClick={() => refreshAll(true)}
              disabled={anyLoading}
              className="es-press"
              style={{ padding: '6px 14px', borderRadius: '7px', background: color, color: '#05181A', border: `0.5px solid ${color}`, fontSize: '0.8rem', fontWeight: 700, cursor: anyLoading ? 'default' : 'pointer', opacity: anyLoading ? 0.6 : 1 }}
            >
              {anyLoading ? 'Refreshing…' : 'Refresh all'}
            </button>
          </div>
        }
      />

      {errors.length > 0 && (
        <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '8px', padding: '8px 12px', color: T.rose, fontSize: '0.78rem' }}>
          {errors.join(' · ')}
        </div>
      )}

      {/* Stat cards */}
      <div className="es-in" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' }}>
        <StatCard value={cards.length} label="Stores with issues" color={cards.length ? T.rose : T.green} accent={cards.length ? T.rose : T.green} />
        <StatCard value={cNetwork} label="Network down"     color={cNetwork ? T.rose : T.green}  accent={T.rose} />
        <StatCard value={cPhones}  label="Phones paused"    color={cPhones ? T.amber : T.green}  accent={T.amber} />
        <StatCard value={cOrder}   label="Ordering paused"  color={cOrder ? T.amber : T.green}   accent={T.amber} />
        <StatCard value={cHoliday} label="Holiday closures" color={cHoliday ? T.amber : T.green} accent={T.amber} />
        <StatCard value={monitored || '—'} label="Stores monitored" color={T.accent} accent={T.accent} />
      </div>

      {anyLoading && cards.length === 0 && (
        <Spinner color={color} label="Scanning stores…" />
      )}

      {!anyLoading && cards.length === 0 && (
        <EmptyState
          color={T.green}
          icon="✓"
          title="All clear"
          hint="No network, phone, or ordering issues across monitored stores."
        />
      )}

      {cards.length > 0 && (
        <div className="es-stagger" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '12px', alignItems: 'start' }}>
          {cards.map(s => (
            <StoreCard
              key={s.key}
              s={s}
              merakiDone={merakiDone}
              snetDone={snetDone}
              omsDone={omsDone}
              onOpenMeraki={(url) => shellOpen(url).catch(() => {})}
            />
          ))}
        </div>
      )}
    </div>
  );
}
