import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';

const PBX_BASE = 'https://pbx.example.net/';
const extEditUrl = (id) => `${PBX_BASE}?app=pbxware&t=users&v=users:ext&id=${id}&server=1`;
const rgEditUrl  = (id) => `${PBX_BASE}?app=pbxware&t=enhanced_ring_groups&v=enhanced_ring_groups:edit&id=${id}&server=1`;

// Module-level caches so switching stores doesn't refetch the full lists.
let EXT_CACHE = null;
let RG_CACHE = null;

const matchesStore = (sn, store) =>
  sn && store && (sn === store.newNum || (store.oldNum && sn === store.oldNum));

/**
 * Extensions + Ring Groups for the selected store. Lists are fetched once
 * (whole PBX) and filtered to the store; "Open" launches the PBX edit page in
 * the browser (editing happens there — rarely needed per the requirements).
 */
export function SnetStoreServices({ storeFilter = null, addLog }) {
  const [exts, setExts]       = useState(EXT_CACHE);
  const [rgs, setRgs]         = useState(RG_CACHE);
  const [loading, setLoading] = useState(!EXT_CACHE || !RG_CACHE);
  const [error, setError]     = useState(null);

  useEffect(() => {
    if (EXT_CACHE && RG_CACHE) return;
    let alive = true;
    setLoading(true); setError(null);
    Promise.all([invoke('snet_list_extensions'), invoke('snet_list_ring_groups')])
      .then(([e, r]) => {
        EXT_CACHE = e; RG_CACHE = r;
        if (!alive) return;
        setExts(e); setRgs(r);
      })
      .catch(err => { if (alive) setError(String(err)); addLog?.(`Store services load failed: ${err}`, 'error'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []); // eslint-disable-line

  const storeExts = (exts || []).filter(e => matchesStore(e.store_number, storeFilter));
  const storeRgs  = (rgs  || []).filter(r => matchesStore(r.store_number, storeFilter));

  const badge = (status) => {
    const ok = /active/i.test(status);
    return {
      fontSize: '0.68rem', fontWeight: 700, padding: '1px 7px', borderRadius: '999px',
      background: ok ? 'rgba(61,207,142,0.15)' : T.roseSubtle,
      color: ok ? T.green : T.rose,
      border: `0.5px solid ${ok ? T.green : T.roseBorder}`,
    };
  };
  const openBtn = {
    background: T.card2, border: `0.5px solid ${T.border}`, color: T.accent,
    borderRadius: '5px', fontSize: '0.72rem', fontWeight: 600, padding: '3px 9px',
    cursor: 'pointer', flexShrink: 0,
  };
  const rowBox = {
    background: T.card2, border: `0.5px solid ${T.borderMed}`, borderRadius: '7px',
    padding: '8px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
  };
  const descStyle = { fontSize: '0.78rem', color: T.muted, lineHeight: 1.5, margin: 0 };

  const openUrl = (url) => { openExternal(url).catch(e => addLog?.(`Open failed: ${e}`, 'error')); };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: window.innerWidth < 900 ? '1fr' : '1fr 1fr', gap: '16px', alignItems: 'start' }}>

      {/* Extensions */}
      <Card>
        <CardHeader title="Extensions" subtitle={storeFilter ? `Store ${storeFilter.newNum}` : 'Select a store'} />
        {error && <span style={{ fontSize: '0.78rem', color: T.rose }}>{error}</span>}
        {loading && <p style={descStyle}>Loading…</p>}
        {!loading && !storeFilter && <p style={descStyle}>Look up a store to see its extensions.</p>}
        {!loading && storeFilter && storeExts.length === 0 && <p style={descStyle}>No extensions found for this store.</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {storeExts.map(e => (
            <div key={e.id} style={rowBox}>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontWeight: 700, color: T.text, fontSize: '0.84rem' }}>{e.number}</span>
                  <span style={badge(e.status)}>{e.status || '—'}</span>
                </div>
                <span style={{ fontSize: '0.74rem', color: T.muted }}>
                  {e.device || '—'}{e.protocol ? ` · ${e.protocol}` : ''}{e.mac ? ` · ${e.mac}` : ''}
                </span>
              </div>
              <button style={openBtn} onClick={() => openUrl(extEditUrl(e.id))}>Open ↗</button>
            </div>
          ))}
        </div>
      </Card>

      {/* Ring Groups */}
      <Card>
        <CardHeader title="Ring Groups" subtitle={storeFilter ? `Store ${storeFilter.newNum}` : 'Select a store'} />
        {loading && <p style={descStyle}>Loading…</p>}
        {!loading && !storeFilter && <p style={descStyle}>Look up a store to see its ring groups.</p>}
        {!loading && storeFilter && storeRgs.length === 0 && <p style={descStyle}>No ring groups found for this store.</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {storeRgs.map(r => (
            <div key={r.id} style={rowBox}>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700, color: T.text, fontSize: '0.84rem' }}>{r.number}</span>
                  <span style={{ fontSize: '0.78rem', color: T.muted }}>{r.name}</span>
                </div>
                <span style={{ fontSize: '0.74rem', color: T.dim }}>
                  {r.strategy || '—'}{r.members ? ` · ${r.members} member${r.members === '1' ? '' : 's'}` : ''}
                </span>
              </div>
              <button style={openBtn} onClick={() => openUrl(rgEditUrl(r.id))}>Open ↗</button>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
