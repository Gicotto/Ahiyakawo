import React, { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Card } from './Card';
import { CardHeader } from './Card';
import { T } from '../constants/theme';

export function ExtraLinksCard({ selectedStore, uwuStores = [], openExternalLink, addLog }) {
  const hasStore = !!selectedStore;

  // Resolve the Cloud store_key for the selected store so the Front Office link
  // can be minted from the signed-in user's session (same /rs flow Store uses).
  const storeKey = hasStore
    ? (uwuStores.find(s => String(s.pos_store_number) === String(selectedStore))?.store_key || '')
    : '';

  const [foLoading, setFoLoading] = useState(false);
  const [foErr, setFoErr] = useState(null);

  const openFrontOffice = async () => {
    if (!storeKey || foLoading) return;
    setFoLoading(true); setFoErr(null);
    try {
      const url = await invoke('pos_get_front_office_url', { storeKey });
      if (url) openExternalLink(url);
      else { setFoErr('No link returned.'); }
    } catch (e) {
      const msg = String(e?.message ?? e);
      setFoErr(msg);
      addLog?.(`Front office link: ${msg}`, 'error');
    } finally { setFoLoading(false); }
  };

  const foActive = hasStore && !!storeKey;
  const btnStyle = (active) => ({
    padding: '6px 12px', borderRadius: '999px', border: 'none',
    fontSize: '0.8rem', fontWeight: 600,
    cursor: active ? 'pointer' : 'not-allowed',
    whiteSpace: 'nowrap', opacity: active ? 1 : 0.5,
    transition: 'filter 0.15s, box-shadow 0.15s',
  });

  return (
    <Card>
      <CardHeader title="Extra Links" subtitle="Front Office opens with your signed-in Cloud session" />
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button"
          className="es-press"
          onClick={openFrontOffice}
          disabled={!foActive || foLoading}
          title={!hasStore ? 'Select a store first' : (!storeKey ? 'No Cloud key for this store' : 'Open Front Office')}
          style={{
            ...btnStyle(foActive && !foLoading),
            background: foActive ? T.accent : T.surface,
            color:      foActive ? '#05181A' : T.dim,
            boxShadow:  foActive ? 'rgba(0,196,180,0.30) 0 4px 14px' : 'none',
          }}
          onMouseEnter={e => { if (foActive && !foLoading) e.currentTarget.style.filter = 'brightness(0.9)'; }}
          onMouseLeave={e => { e.currentTarget.style.filter = ''; }}>
          {foLoading ? 'Opening…' : 'Front Office'}
        </button>
        {foErr && <span style={{ fontSize: '0.74rem', color: T.rose }}>{foErr}</span>}
      </div>
    </Card>
  );
}
