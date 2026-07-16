import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';
import { ModuleHeader, EmptyState, Spinner, CountPill } from './ModuleKit';
import { MerakiUplinkView } from './MerakiUplinkView';

const SUBVIEWS = [['find', 'Find Device'], ['uplink', 'Uplink']];
const TIMESPANS = [['86400', '1 day'], ['604800', '7 days'], ['2592000', '30 days']];

const ctrl = {
  background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '7px',
  color: T.text, height: '36px', padding: '0 10px', fontSize: '0.82rem', outline: 'none',
  boxSizing: 'border-box', colorScheme: 'dark',
};
const selectCtrl = {
  ...ctrl, cursor: 'pointer', appearance: 'none', WebkitAppearance: 'none', MozAppearance: 'none', paddingRight: '28px',
  backgroundImage: `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'><path d='M1 1l4 4 4-4' stroke='%237a8a99' stroke-width='1.5' fill='none' stroke-linecap='round'/></svg>")`,
  backgroundRepeat: 'no-repeat', backgroundPosition: 'right 10px center',
};
const accentBtn = (enabled, color = T.accent) => ({
  padding: '0 18px', height: '36px', borderRadius: '7px', background: enabled ? color : T.surface,
  border: `0.5px solid ${enabled ? color : T.border}`, color: enabled ? '#05181A' : T.dim,
  fontWeight: 600, fontSize: '0.82rem', cursor: enabled ? 'pointer' : 'not-allowed',
});
const th = { textAlign: 'left', padding: '6px 8px', fontSize: '0.72rem', color: T.muted, fontWeight: 700, position: 'sticky', top: 0, background: T.surface, borderBottom: `0.5px solid ${T.border}` };
const td = { padding: '6px 8px', fontSize: '0.78rem', color: T.text, borderBottom: `0.5px solid ${T.border}`, verticalAlign: 'top' };
const label = { fontSize: '0.78rem', color: T.muted, margin: 0, marginBottom: '4px' };

// Searchable store/network dropdown (app idiom: input + filtered list).
function NetworkPicker({ networks, value, onChange }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const selName = value ? (networks.find(n => n.id === value)?.name || 'network') : 'All stores';
  const matches = networks.filter(n => !q || (n.name || '').toLowerCase().includes(q.toLowerCase())).slice(0, 60);
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" onClick={() => { setOpen(o => !o); setQ(''); }}
        style={{ ...selectCtrl, width: '100%', display: 'flex', alignItems: 'center', textAlign: 'left' }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: value ? T.text : T.muted }}>{selName}</span>
      </button>
      {open && (
        <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 200, background: T.surface, border: `1px solid ${T.borderHi}`, borderRadius: '8px', boxShadow: '0 8px 28px rgba(0,0,0,0.7)', overflow: 'hidden' }}>
          <div style={{ padding: '6px 8px', borderBottom: `0.5px solid ${T.border}` }}>
            <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search store / network…" style={{ ...ctrl, width: '100%', height: '30px' }} />
          </div>
          <div style={{ maxHeight: '240px', overflowY: 'auto' }}>
            <div onMouseDown={e => { e.preventDefault(); onChange(''); setOpen(false); }}
              style={{ padding: '7px 12px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: value ? 400 : 600, color: value ? T.text : T.accent, borderBottom: `0.5px solid ${T.border}` }}>
              All stores
            </div>
            {matches.map(n => (
              <div key={n.id} onMouseDown={e => { e.preventDefault(); onChange(n.id); setOpen(false); }}
                style={{ padding: '7px 12px', cursor: 'pointer', fontSize: '0.82rem', color: value === n.id ? T.accent : T.text, background: value === n.id ? T.glow : 'transparent', borderBottom: `0.5px solid ${T.border}` }}
                onMouseEnter={e => { if (value !== n.id) e.currentTarget.style.background = T.hover; }}
                onMouseLeave={e => { if (value !== n.id) e.currentTarget.style.background = 'transparent'; }}>
                {n.name}
              </div>
            ))}
            {matches.length === 0 && <div style={{ padding: '10px 12px', fontSize: '0.8rem', color: T.muted }}>No matches</div>}
          </div>
        </div>
      )}
    </div>
  );
}

export function MerakiView({ addLog }) {
  const [sub, setSub] = useState('find');
  const color = colorForKey('Meraki');
  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <ModuleHeader color={color} title="Meraki" subtitle="Find a device by MAC or subnet · uplink status" />

      <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '10px', border: `0.5px solid ${T.border}`, width: 'fit-content' }}>
        {SUBVIEWS.map(([key, lbl]) => (
          <button key={key} onClick={() => setSub(key)} className="es-press"
            style={{ padding: '6px 18px', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600,
              background: sub === key ? color : 'transparent', color: sub === key ? '#05181A' : T.muted }}>
            {lbl}
          </button>
        ))}
      </div>

      {sub === 'find'   && <FindDevice addLog={addLog} />}
      {sub === 'uplink' && <MerakiUplinkView addLog={addLog} />}
    </div>
  );
}

function FindDevice({ addLog }) {
  const color = colorForKey('Meraki');
  const [searchBy, setSearchBy] = useState('mac'); // 'mac' | 'subnet'
  const [query, setQuery]       = useState('');
  const [exact, setExact]       = useState(false);
  const [timespan, setTs]       = useState('2592000');
  const [networkId, setNetworkId] = useState(''); // '' = all stores

  const [networks, setNetworks] = useState([]);
  const [loading, setLoading]   = useState(false);
  const [progress, setProg]     = useState(null);
  const [mode, setMode]         = useState(null);  // which kind of result is showing
  const [hits, setHits]         = useState(null);
  const [error, setError]       = useState(null);

  // MAC detail modal
  const [detail, setDetail]     = useState(null);
  const [events, setEvents]     = useState(null);
  const [evLoading, setEvLoading] = useState(false);
  const [evErr, setEvErr]       = useState(null);

  useEffect(() => {
    invoke('get_networks')
      .then(list => {
        const arr = Array.isArray(list) ? list : [];
        arr.sort((a, b) => (a.name || '').toLowerCase().localeCompare((b.name || '').toLowerCase()));
        setNetworks(arr);
      })
      .catch(e => addLog?.(`Meraki networks load failed: ${e}`, 'error'));
  }, []); // eslint-disable-line

  useEffect(() => {
    const subs = [
      listen('meraki-mac-progress', e => setProg({ c: e.payload.completed, t: e.payload.total })),
      listen('meraki-subnet-progress', e => setProg({ c: e.payload.completed, t: e.payload.total })),
    ];
    return () => { subs.forEach(p => p.then(f => f())); };
  }, []);

  const hex = query.replace(/[^0-9a-fA-F]/g, '');
  const validMac = hex.length >= 2 && (!exact || hex.length === 12);
  const validCidr = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(query.trim());
  const valid = searchBy === 'mac' ? validMac : validCidr;

  const run = async () => {
    if (!valid || loading) return;
    setLoading(true); setError(null); setHits(null); setProg(null); setMode(searchBy);
    const nid = networkId || null;
    try {
      if (searchBy === 'mac') {
        const r = await invoke('meraki_find_mac', { mac: query.trim(), exact, timespan: Number(timespan), networkId: nid });
        setHits(r); addLog?.(`Meraki MAC ${query.trim()}: ${r.length} client(s)`, 'success');
      } else {
        const r = await invoke('meraki_find_subnet', { cidr: query.trim(), exact, networkId: nid });
        setHits(r); addLog?.(`Meraki subnet ${query.trim()}: ${r.length} network(s)`, 'success');
      }
    } catch (e) { setError(String(e)); addLog?.(`Meraki search failed: ${e}`, 'error'); }
    finally { setLoading(false); setProg(null); }
  };

  const openDetail = async (row) => {
    setDetail(row); setEvents(null); setEvErr(null); setEvLoading(true);
    try {
      const ev = await invoke('meraki_client_events', { networkId: row.network_id, clientId: row.client_id || '', mac: row.mac });
      setEvents(ev);
    } catch (e) { setEvErr(String(e)); }
    finally { setEvLoading(false); }
  };

  const scopeLabel = networkId ? (networks.find(n => n.id === networkId)?.name || 'network') : 'all stores';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <Card>
        <CardHeader title="Find Device" subtitle="Search the org (or one store) by MAC address or subnet" />

        {/* Search-by toggle */}
        <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '8px', border: `0.5px solid ${T.border}`, width: 'fit-content', marginBottom: '12px' }}>
          {[['mac', 'By MAC'], ['subnet', 'By Subnet']].map(([key, lbl]) => (
            <button key={key} onClick={() => { setSearchBy(key); setHits(null); setError(null); }} className="es-press"
              style={{ padding: '5px 16px', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600,
                background: searchBy === key ? color : 'transparent', color: searchBy === key ? '#05181A' : T.muted }}>
              {lbl}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: '220px' }}>
            <p style={label}>{searchBy === 'mac' ? 'MAC address (full or OUI/partial)' : 'Target CIDR'}</p>
            <input style={{ ...ctrl, width: '100%' }} value={query} onChange={e => setQuery(e.target.value)}
              placeholder={searchBy === 'mac' ? 'aa:bb:cc:dd:ee:ff or aa:bb:cc' : '192.168.10.0/24'}
              onKeyDown={e => e.key === 'Enter' && run()} />
          </div>

          <div style={{ minWidth: '220px' }}>
            <p style={label}>Store / network</p>
            <NetworkPicker networks={networks} value={networkId} onChange={setNetworkId} />
          </div>

          {searchBy === 'mac' && (
            <div>
              <p style={label}>Lookback</p>
              <select style={selectCtrl} value={timespan} onChange={e => setTs(e.target.value)}>
                {TIMESPANS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          )}

          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', height: '36px', fontSize: '0.82rem', color: T.text, cursor: 'pointer' }}>
            <input type="checkbox" checked={exact} onChange={e => setExact(e.target.checked)} /> Exact
          </label>

          <button style={accentBtn(valid && !loading, color)} className="es-press" onClick={run} disabled={!valid || loading}>
            {loading ? 'Searching…' : 'Search'}
          </button>
          {loading && progress && <Spinner color={color} label={`${progress.c}/${progress.t} networks…`} />}
        </div>
        {error && <span className="es-in" style={{ fontSize: '0.8rem', color: T.rose, marginTop: '8px', display: 'block' }}>{error}</span>}
      </Card>

      {/* MAC results */}
      {hits && mode === 'mac' && (
        <div className="es-in">
        <Card>
          <CardHeader title="Clients" subtitle={`matching ${query.trim()} · ${scopeLabel}`}
            right={<CountPill color={color}>{hits.length} result{hits.length === 1 ? '' : 's'}</CountPill>} />
          {hits.length === 0 ? (
            <EmptyState color={color} icon="⌕" title="No clients found"
              hint={`Nothing matched ${query.trim()} in ${scopeLabel}. Try a partial MAC/OUI or a wider lookback.`} />
          ) : (
            <div className="es-in" style={{ overflowX: 'auto', maxHeight: '560px', overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th}>MAC</th><th style={th}>Network</th><th style={th}>IP</th><th style={th}>VLAN</th><th style={th}>Port / SSID</th><th style={th}>Description</th><th style={th}>Last seen</th></tr></thead>
                <tbody>
                  {hits.map((h, i) => (
                    <tr key={i} onClick={() => openDetail(h)} style={{ cursor: 'pointer' }}
                      onMouseEnter={e => { e.currentTarget.style.background = T.hover; }}
                      onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}>
                      <td style={{ ...td, fontWeight: 600, color }}>{h.mac}</td>
                      <td style={td}>{h.network_name}</td>
                      <td style={td}>{h.ip || '—'}</td>
                      <td style={td}>{h.vlan ?? '—'}</td>
                      <td style={td}>{h.switchport || h.ssid || '—'}</td>
                      <td style={{ ...td, color: T.muted }}>{h.description || h.manufacturer || '—'}</td>
                      <td style={{ ...td, color: T.dim }}>{h.last_seen || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        </div>
      )}

      {/* Subnet results */}
      {hits && mode === 'subnet' && (
        <div className="es-in">
        <Card>
          <CardHeader title="Networks" subtitle={`${exact ? 'exact match' : 'overlap'} · ${scopeLabel}`}
            right={<CountPill color={color}>{hits.length} result{hits.length === 1 ? '' : 's'}</CountPill>} />
          {hits.length === 0 ? (
            <EmptyState color={color} icon="⌕" title="No networks found"
              hint={`No networks use ${query.trim()} in ${scopeLabel}. Try toggling Exact off to catch overlaps.`} />
          ) : (
            <div className="es-stagger" style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '560px', overflowY: 'auto' }}>
              {hits.map(h => (
                <div key={h.network_id} style={{ background: T.card2, border: `0.5px solid ${T.borderMed}`, borderRadius: '8px', padding: '10px 12px', transition: 'transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease' }}
                  onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.borderColor = color; e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`; }}
                  onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.borderColor = T.borderMed; e.currentTarget.style.boxShadow = 'none'; }}>
                  <div style={{ fontWeight: 700, color: T.text, fontSize: '0.85rem' }}>{h.network_name}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', marginTop: '5px' }}>
                    {h.matches.map((m, i) => (
                      <div key={i} style={{ fontSize: '0.76rem', color: T.muted, display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        {m.kind === 'vlan'
                          ? <><span style={{ color, fontWeight: 600 }}>VLAN {m.vlan_id}</span><span>{m.vlan_name}</span><span style={{ color: T.text, fontWeight: 600 }}>{m.subnet}</span><span style={{ color: T.dim }}>appliance {m.appliance_ip}</span></>
                          : <><span style={{ color: T.amber, fontWeight: 600 }}>static route</span><span>{m.name}</span><span style={{ color: T.text, fontWeight: 600 }}>{m.subnet}</span><span style={{ color: T.dim }}>gw {m.gateway_ip}</span></>}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
        </div>
      )}

      {/* MAC client history modal */}
      {detail && (
        <div onMouseDown={e => { if (e.target === e.currentTarget) setDetail(null); }}
          style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: '14px', width: '720px', maxWidth: '95vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column', boxShadow: '0 16px 48px rgba(0,0,0,0.6)' }}>
            <div style={{ padding: '16px 20px', borderBottom: `0.5px solid ${T.border}`, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, color: T.text, fontSize: '1rem' }}>{detail.mac}</div>
                <div style={{ fontSize: '0.78rem', color: T.muted, marginTop: '2px' }}>{detail.network_name} · {detail.description || detail.manufacturer || 'client'}</div>
                <div style={{ fontSize: '0.74rem', color: T.dim, marginTop: '4px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                  <span>IP {detail.ip || '—'}</span><span>VLAN {detail.vlan ?? '—'}</span>
                  <span>Port/SSID {detail.switchport || detail.ssid || '—'}</span><span>last seen {detail.last_seen || '—'}</span>
                </div>
              </div>
              <button onClick={() => setDetail(null)} className="es-press" style={{ background: T.card2, border: `0.5px solid ${T.border}`, color: T.muted, borderRadius: '6px', fontSize: '0.8rem', fontWeight: 600, padding: '4px 10px', cursor: 'pointer', flexShrink: 0 }}>✕</button>
            </div>
            <div style={{ padding: '14px 20px', overflowY: 'auto' }}>
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: T.text, marginBottom: '8px' }}>Connection history</div>
              {evLoading && <Spinner color={color} label="Loading events…" />}
              {evErr && <p style={{ fontSize: '0.82rem', color: T.rose }}>{evErr}</p>}
              {events && events.length === 0 && (
                <EmptyState color={color} icon="⌕" title="No events"
                  hint="No events in the Meraki log for this client (the events log may not cover this client/window)." />
              )}
              {events && events.length > 0 && (
                <div className="es-stagger" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {events.map((ev, i) => {
                    const data = ev.eventData && typeof ev.eventData === 'object' ? ev.eventData : {};
                    const device = ev.deviceName || ev.deviceSerial || '';
                    return (
                      <div key={i} style={{ background: T.card2, border: `0.5px solid ${T.borderMed}`, borderRadius: '7px', padding: '8px 10px', transition: 'transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease' }}
                        onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.borderColor = color; e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`; }}
                        onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.borderColor = T.borderMed; e.currentTarget.style.boxShadow = 'none'; }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, fontSize: '0.8rem', color: T.text }}>{ev.type || ev.description || 'event'}</span>
                          <span style={{ fontSize: '0.72rem', color: T.dim }}>{ev.occurredAt || ''}</span>
                        </div>
                        {ev.description && ev.description !== ev.type && <div style={{ fontSize: '0.74rem', color: T.muted, marginTop: '2px' }}>{ev.description}</div>}
                        <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '5px' }}>
                          {device && <span style={{ fontSize: '0.68rem', fontWeight: 700, color, background: `${color}1f`, border: `0.5px solid ${color}55`, borderRadius: '999px', padding: '1px 8px' }}>{device}</span>}
                          {Object.entries(data).map(([k, v]) => (
                            <span key={k} style={{ fontSize: '0.68rem', color: T.muted, background: T.card, border: `0.5px solid ${T.border}`, borderRadius: '999px', padding: '1px 8px' }}>{k}: {String(v)}</span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
