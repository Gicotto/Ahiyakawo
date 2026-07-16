import React, { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as shellOpen } from '@tauri-apps/plugin-shell';
import { T } from '../constants/theme';

const POLL_MS = 5 * 60 * 1000;

function isOffline(s) { return String(s || '').trim().toLowerCase() === 'offline'; }
function isOnline(s)  { return String(s || '').trim().toLowerCase() === 'online'; }

function StatusRow({ label, value }) {
  const offline = isOffline(value);
  const online  = isOnline(value);
  const bg      = offline ? T.roseSubtle : online ? T.greenSubtle : 'transparent';
  const color   = offline ? T.rose       : online ? T.green       : T.muted;
  return (
    <div style={{ background: bg, borderRadius: '6px', padding: '4px 8px', marginTop: '6px' }}>
      <div style={{ fontSize: '0.7rem', color: T.muted }}>{label}</div>
      <div style={{ fontSize: '0.85rem', fontWeight: 700, color }}>{value || '—'}</div>
    </div>
  );
}

function UplinkCard({ row, onClick }) {
  const clickable = !!row.url;

  return (
    <div
      onClick={clickable ? onClick : undefined}
      style={{
        background: T.card,
        border: `0.5px solid ${T.border}`,
        borderRadius: '10px',
        padding: '12px 14px',
        cursor: clickable ? 'pointer' : 'default',
        transition: 'transform 0.1s, box-shadow 0.1s, border-color 0.1s',
        display: 'flex', flexDirection: 'column',
        minHeight: '180px',
      }}
      onMouseEnter={e => { if (clickable) { e.currentTarget.style.borderColor = T.borderHi; e.currentTarget.style.transform = 'translateY(-1px)'; } }}
      onMouseLeave={e => { e.currentTarget.style.borderColor = T.border; e.currentTarget.style.transform = 'translateY(0)'; }}
    >
      <div style={{ fontSize: '1rem', fontWeight: 700, color: T.text, marginBottom: '4px' }}>
        {row.store}{row.city ? ` - ${row.city}` : ''}
      </div>
      <StatusRow label="Wan 1 Status" value={row.wan1_status} />
      {row.wan2_status && <StatusRow label="Wan 2 Status" value={row.wan2_status} />}
      <StatusRow label="Cell Status"  value={row.cell_status} />
      {row.last_update && (
        <div style={{ marginTop: '8px' }}>
          <div style={{ fontSize: '0.7rem', color: T.muted }}>Last Update:</div>
          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: T.text }}>{row.last_update}</div>
        </div>
      )}
    </div>
  );
}

export function MerakiUplinkView({ addLog }) {
  const [rows, setRows]         = useState([]);
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState(null);
  const [lastFetch, setLastFetch] = useState(null);
  const inflight                = useRef(false);

  const refresh = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    setLoading(true); setError(null);
    try {
      const r = await invoke('get_meraki_uplinks');
      setRows(r);
      setLastFetch(new Date());
      addLog?.(`Meraki uplinks: ${r.length} store(s) with issues`, r.length ? 'warn' : 'success');
    } catch (e) {
      setError(String(e));
      addLog?.(`Meraki uplinks fetch failed: ${e}`, 'error');
    } finally {
      setLoading(false);
      inflight.current = false;
    }
  }, [addLog]);

  // Initial + interval
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  // Ctrl+R refresh
  useEffect(() => {
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        refresh();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [refresh]);

  const onCardClick = async (row) => {
    if (!row.url) return;
    try { await shellOpen(row.url); }
    catch (e) { addLog?.(`Failed to open URL: ${e}`, 'error'); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <h2 style={{ color: T.text, margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Meraki Uplink</h2>
        <span style={{ fontSize: '0.78rem', color: T.muted }}>
          Stores with WAN 1 or Cell offline
        </span>
        {lastFetch && !loading && (
          <span style={{ fontSize: '0.85rem', color: T.text, fontWeight: 600 }}>
            Updated {lastFetch.toLocaleTimeString()}
          </span>
        )}
        {loading && (
          <span style={{ fontSize: '0.72rem', color: T.soft }}>Refreshing…</span>
        )}
        <button
          onClick={refresh}
          disabled={loading}
          style={{
            marginLeft: 'auto',
            padding: '6px 14px', borderRadius: '7px',
            background: T.card2, color: T.muted,
            border: `0.5px solid ${T.border}`,
            fontSize: '0.8rem', fontWeight: 600,
            cursor: loading ? 'default' : 'pointer',
            transition: 'filter 0.15s',
            opacity: loading ? 0.6 : 1,
          }}
          onMouseEnter={e => { if (!loading) e.currentTarget.style.filter = 'brightness(1.15)'; }}
          onMouseLeave={e => { e.currentTarget.style.filter = ''; }}
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {/* Error */}
      {error && (
        <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '10px', padding: '12px 14px', color: T.rose, fontSize: '0.82rem' }}>
          {error}
        </div>
      )}

      {/* Empty state */}
      {!error && !loading && rows.length === 0 && (
        <div style={{
          background: T.greenSubtle, border: `0.5px solid ${T.border}`, borderRadius: '10px',
          padding: '20px', textAlign: 'center', color: T.green, fontSize: '0.9rem', fontWeight: 600,
        }}>
          All stores online
        </div>
      )}

      {/* Card grid */}
      {rows.length > 0 && (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
          gap: '10px',
        }}>
          {rows.map(r => (
            <UplinkCard key={`${r.store}-${r.url || ''}`} row={r} onClick={() => onCardClick(r)} />
          ))}
        </div>
      )}
    </div>
  );
}
