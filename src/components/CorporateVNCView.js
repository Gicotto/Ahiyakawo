import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';
import { EmptyState, Spinner, CountPill, useToast, Toast } from './ModuleKit';

// Brentwood is the primary/large office — load it first; the others on demand.
const OFFICES = [
  { key: 'Brentwood Office',   label: 'Brentwood' },
  { key: 'Glenview Office',    label: 'Glenview' },
  { key: 'Springfield Office', label: 'Springfield' },
];
const PRIMARY = 'Brentwood Office';

const inputStyle = {
  background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '8px',
  color: T.text, padding: '9px 12px', fontSize: '0.9rem', outline: 'none', width: '100%', boxSizing: 'border-box',
};

// Monitor glyph tinted by online state, with a small OS badge.
function DeviceIcon({ os, online, color }) {
  const c = online ? color : T.dim;
  return (
    <div style={{ position: 'relative', width: '34px', height: '34px', flexShrink: 0, borderRadius: '8px', background: `${c}1e`, border: `0.5px solid ${c}55`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: c }}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" />
      </svg>
      <span style={{ position: 'absolute', bottom: '-5px', right: '-5px', fontSize: '0.5rem', fontWeight: 800, padding: '1px 3px', borderRadius: '4px', background: T.surface, border: `0.5px solid ${T.border}`, color: T.muted }}>
        {os === 'windows' ? 'WIN' : os === 'mac' ? 'MAC' : '?'}
      </span>
    </div>
  );
}

export function CorporateVNCView({ addLog }) {
  const color = colorForKey('UltimateVNC');
  const [toast, showToast] = useToast();

  // name -> { name, network_id, devices, raw, error }
  const [netMap, setNetMap]   = useState({});
  const [loading, setLoading] = useState({}); // office key -> bool

  const [q, setQ]           = useState('');
  const [netFilter, setNetFilter] = useState('all');
  const [showAll, setShowAll] = useState(true);
  const [selected, setSelected]   = useState(null);
  const [password, setPassword]   = useState('');
  const [launching, setLaunching] = useState('');

  const loadNetwork = useCallback(async (key) => {
    setLoading(l => ({ ...l, [key]: true }));
    // Reset this network's accumulator so a reload replaces rather than appends.
    setNetMap(m => ({ ...m, [key]: { name: key, network_id: m[key]?.network_id || key, devices: [], raw: 0, error: null } }));
    try {
      await invoke('get_corporate_clients', { only: [key] }); // devices stream in via events
    } catch (e) {
      setNetMap(m => ({ ...m, [key]: { ...(m[key] || { name: key, network_id: key, devices: [] }), error: String(e) } }));
      setLoading(l => ({ ...l, [key]: false }));
      showToast(`${key}: ${String(e).slice(0, 40)}`, 'error');
    }
  }, [showToast]);

  // Live device stream from the backend.
  const didInit = useRef(false);
  useEffect(() => {
    let mounted = true;
    const uns = [];
    const track = (p) => p.then(u => { mounted ? uns.push(u) : u(); });

    track(listen('corp-devices', (e) => {
      const { network, network_id, devices } = e.payload || {};
      if (!network) return;
      setNetMap(m => {
        const prev = m[network] || { name: network, network_id, devices: [], raw: 0, error: null };
        return { ...m, [network]: { ...prev, network_id: network_id || prev.network_id, devices: [...(prev.devices || []), ...(devices || [])] } };
      });
    }));

    track(listen('corp-network-done', (e) => {
      const { network, raw, error } = e.payload || {};
      if (!network) return;
      setNetMap(m => {
        const prev = m[network] || { name: network, network_id: network, devices: [], raw: 0, error: null };
        return { ...m, [network]: { ...prev, raw: raw ?? prev.raw, error: error || null } };
      });
      setLoading(l => ({ ...l, [network]: false }));
      if (error) showToast(`${network}: ${String(error).slice(0, 40)}`, 'error');
    }));

    if (!didInit.current) { didInit.current = true; loadNetwork(PRIMARY); }
    return () => { mounted = false; uns.forEach(u => u()); };
    // eslint-disable-next-line
  }, []);

  const refreshLoaded = () => Object.keys(netMap).forEach(loadNetwork);

  const networks = useMemo(() => Object.values(netMap), [netMap]);
  const allDevices = useMemo(() => {
    // Collapse exact duplicates (same Meraki client record) that can arrive from
    // overlapping pages or a double-fired load. Prefer the online copy.
    const seen = new Map();
    for (const n of networks) {
      for (const d of (n.devices || [])) {
        const key = d.client_id || `${d.mac}|${d.ip}|${d.description}`;
        const withNet = { ...d, network: n.name };
        const prev = seen.get(key);
        if (!prev || (d.online && !prev.online)) seen.set(key, withNet);
      }
    }
    return Array.from(seen.values());
  }, [networks]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const out = allDevices.filter(d => {
      if (!showAll && !d.is_computer) return false;
      if (netFilter !== 'all' && d.network !== netFilter) return false;
      if (!s) return true;
      return `${d.description} ${d.ip} ${d.mac} ${d.network} ${d.manufacturer || ''}`.toLowerCase().includes(s);
    });
    // Computers first, then online, then alphabetical.
    out.sort((a, b) =>
      (b.is_computer - a.is_computer) ||
      (b.online - a.online) ||
      String(a.description).toLowerCase().localeCompare(String(b.description).toLowerCase()));
    return out;
  }, [allDevices, q, netFilter, showAll]);

  const onlineCount = filtered.filter(d => d.online).length;
  const computerCount = allDevices.filter(d => d.is_computer).length;

  const launch = async (kind) => {
    if (!selected?.ip) { showToast('This device has no known IP', 'warn'); return; }
    setLaunching(kind);
    try {
      if (kind === 'vnc') {
        await invoke('launch_vnc_client', { ipAddress: selected.ip, port: 5900, password });
      } else {
        await invoke('launch_ultravnc_client', { ipAddress: selected.ip, port: 5900, password, dsmPlugin: null });
      }
      showToast(`${kind === 'vnc' ? 'VNC' : 'UltraVNC'} launching → ${selected.description}`, 'success');
      addLog?.(`Corporate ${kind === 'vnc' ? 'VNC' : 'UltraVNC'} → ${selected.description} (${selected.ip})`, 'success');
    } catch (e) {
      showToast(`Launch failed: ${String(e)}`, 'error');
      addLog?.(`Corporate ${kind} failed: ${String(e)}`, 'error');
    } finally { setLaunching(''); }
  };

  const anyLoading = Object.values(loading).some(Boolean);
  if (allDevices.length === 0 && anyLoading) {
    return <Card><Spinner color={color} label="Loading Brentwood devices…" /></Card>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', width: '100%' }}>
      {/* Controls */}
      <Card style={{ gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
          <CardHeader title="Corporate Devices" subtitle="Search Windows / Mac devices across the corporate office networks, then connect." />
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>
            <CountPill color={color}>{onlineCount} online · {filtered.length}{anyLoading ? ' · loading…' : ''}</CountPill>
            <button onClick={refreshLoaded} title="Refresh loaded networks" style={{ background: T.card2, border: `0.5px solid ${T.border}`, color: T.muted, borderRadius: '7px', padding: '5px 10px', fontSize: '0.9rem', cursor: 'pointer', lineHeight: 1 }}>↻</button>
          </div>
        </div>

        <input style={inputStyle} value={q} onChange={e => setQ(e.target.value)}
          placeholder="Search device name, IP, or MAC…" autoFocus />

        {/* Office selectors: loaded → filter chip; not loaded → load button */}
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
          <button onClick={() => setNetFilter('all')}
            style={{ padding: '5px 12px', borderRadius: '7px', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer',
              background: netFilter === 'all' ? `${color}22` : T.card2, border: `1px solid ${netFilter === 'all' ? color : T.border}`, color: netFilter === 'all' ? color : T.muted }}>
            All loaded
          </button>
          {OFFICES.map(({ key, label }) => {
            const net = netMap[key];
            const isLoading = loading[key];
            if (net && !net.error) {
              const active = netFilter === key;
              return (
                <button key={key} onClick={() => setNetFilter(key)}
                  style={{ padding: '5px 12px', borderRadius: '7px', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer',
                    background: active ? `${color}22` : T.card2, border: `1px solid ${active ? color : T.border}`, color: active ? color : T.muted }}>
                  {label} · {net.devices?.length || 0}
                </button>
              );
            }
            return (
              <button key={key} onClick={() => loadNetwork(key)} disabled={isLoading}
                style={{ padding: '5px 12px', borderRadius: '7px', fontSize: '0.78rem', fontWeight: 600, cursor: isLoading ? 'default' : 'pointer',
                  background: T.card2, border: `1px dashed ${net?.error ? T.rose : T.border}`, color: net?.error ? T.rose : T.soft, opacity: isLoading ? 0.6 : 1 }}>
                {isLoading ? `Loading ${label}…` : net?.error ? `↻ Retry ${label}` : `＋ Load ${label}`}
              </button>
            );
          })}
          <div style={{ flex: 1 }} />
          <button onClick={() => setShowAll(v => !v)} title="Toggle non-computer devices"
            style={{ padding: '5px 12px', borderRadius: '7px', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer',
              background: showAll ? `${color}22` : T.card2, border: `1px solid ${showAll ? color : T.border}`, color: showAll ? color : T.muted }}>
            {showAll ? 'Showing all devices' : `Computers only (${computerCount})`}
          </button>
        </div>

        {networks.some(n => n.error) && (
          <div style={{ fontSize: '0.7rem', color: T.rose }}>
            {networks.filter(n => n.error).map(n => `${n.name}: ${String(n.error).slice(0, 70)}`).join('  ·  ')}
          </div>
        )}
      </Card>

      <div style={{ display: 'grid', gridTemplateColumns: window.innerWidth < 900 ? '1fr' : '1fr 320px', gap: '14px', alignItems: 'start' }}>
        {/* Device list */}
        <Card style={{ gap: '6px', maxHeight: '520px', overflowY: 'auto' }}>
          {filtered.length === 0 ? (
            anyLoading
              ? <Spinner color={color} label="Loading devices…" />
              : <EmptyState color={color} icon="🖥" title="No devices" hint={q ? 'No devices match your search.' : 'No devices in the loaded networks.'} />
          ) : filtered.map((d, i) => {
            const active = selected && selected.mac === d.mac && selected.network === d.network;
            return (
              <button key={`${d.network}-${d.mac}-${i}`} onClick={() => setSelected(d)}
                style={{ display: 'flex', alignItems: 'center', gap: '11px', textAlign: 'left', cursor: 'pointer',
                  background: active ? `${color}18` : 'transparent', border: `0.5px solid ${active ? color : 'transparent'}`,
                  borderRadius: '9px', padding: '8px 10px', transition: 'background 0.12s' }}>
                <DeviceIcon os={d.os} online={d.online} color={color} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ color: T.text, fontWeight: 700, fontSize: '0.86rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.description}</div>
                  <div style={{ color: T.muted, fontSize: '0.72rem', fontFamily: 'monospace' }}>{d.ip || 'no IP'} · {d.network}</div>
                </div>
                <span style={{ display: 'flex', alignItems: 'center', gap: '5px', flexShrink: 0 }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: d.online ? T.green : T.dim, boxShadow: d.online ? `0 0 6px ${T.green}80` : 'none' }} />
                  <span style={{ fontSize: '0.7rem', color: d.online ? T.green : T.muted }}>{d.online ? 'Online' : 'Offline'}</span>
                </span>
              </button>
            );
          })}
        </Card>

        {/* Connect panel */}
        <Card style={{ gap: '12px', position: 'sticky', top: '8px', alignSelf: 'start' }}>
          <CardHeader title="Connect" subtitle={selected ? selected.description : 'Pick a device to connect'} />
          {!selected ? (
            <EmptyState color={color} icon="🖱" title="No device selected" hint="Select a device from the list." />
          ) : (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: '0.72rem', color: T.muted }}>Target IP</span>
                <div style={{ ...inputStyle, fontFamily: 'monospace', color: selected.ip ? T.text : T.rose }}>{selected.ip || 'no IP — cannot connect'}</div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: '0.72rem', color: T.muted }}>VNC password</span>
                <input type="password" style={inputStyle} value={password} onChange={e => setPassword(e.target.value)} placeholder="VNC password" />
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button onClick={() => launch('vnc')} disabled={!selected.ip || !!launching}
                  style={{ flex: 1, padding: '9px', borderRadius: '8px', background: !selected.ip || launching ? T.card2 : color, color: !selected.ip || launching ? T.muted : '#05181A', border: 'none', fontWeight: 700, fontSize: '0.84rem', cursor: !selected.ip || launching ? 'default' : 'pointer' }}>
                  {launching === 'vnc' ? 'Launching…' : 'VNC'}
                </button>
                <button onClick={() => launch('ultravnc')} disabled={!selected.ip || !!launching}
                  style={{ flex: 1, padding: '9px', borderRadius: '8px', background: T.card2, color: T.text, border: `0.5px solid ${T.border}`, fontWeight: 700, fontSize: '0.84rem', cursor: !selected.ip || launching ? 'default' : 'pointer', opacity: !selected.ip || launching ? 0.6 : 1 }}>
                  {launching === 'ultravnc' ? 'Launching…' : 'UltraVNC'}
                </button>
              </div>
              <span style={{ fontSize: '0.7rem', color: T.dim }}>{selected.online ? 'Device is online.' : 'Device is offline — connection likely to fail.'} MAC {selected.mac}</span>
            </>
          )}
        </Card>
      </div>

      <Toast toast={toast} />
    </div>
  );
}
