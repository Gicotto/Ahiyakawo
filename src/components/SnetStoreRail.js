import React from 'react';
import { Card } from './Card';
import { T } from '../constants/theme';

// Compact left-rail summary for the selected store: identity, live status, the
// DID (with picker when multiple), primary ring group, and quick counts.
export function SnetStoreRail({
  store, dids, didLoading, selectedDid, onSelectDid,
  exceptionCount, extCount, rgCount, primaryRg,
  activeException, destName,
}) {
  const paused = !!activeException;
  const statusBg = paused ? 'rgba(232,168,56,0.15)' : T.greenSubtle;
  const statusFg = paused ? T.amber : T.green;
  const statusBd = paused ? T.amber : T.green;

  const row = { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', padding: '7px 0', borderBottom: `0.5px solid ${T.border}` };
  const k = { fontSize: '0.72rem', color: T.muted, flexShrink: 0 };
  const v = { fontSize: '0.82rem', color: T.text, fontWeight: 600, textAlign: 'right', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

  return (
    <Card style={{ gap: '12px', position: 'sticky', top: '12px', alignSelf: 'start' }}>
      {/* Identity */}
      <div>
        <div style={{ fontSize: '1.4rem', fontWeight: 800, color: T.text, lineHeight: 1.1 }}>{store.newNum.padStart(4, '0')}</div>
        <div style={{ fontSize: '0.82rem', color: T.muted, marginTop: '2px' }}>{store.name || '—'}</div>
        {store.oldNum && <div style={{ fontSize: '0.7rem', color: T.dim, marginTop: '1px' }}>old #{store.oldNum}</div>}
      </div>

      {/* Live status */}
      <div style={{ background: statusBg, border: `0.5px solid ${statusBd}`, borderRadius: '8px', padding: '8px 10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
          <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: statusFg }} />
          <span style={{ fontSize: '0.82rem', fontWeight: 700, color: statusFg }}>{paused ? 'Paused now' : 'Open / normal'}</span>
        </div>
        {paused && (
          <div style={{ fontSize: '0.72rem', color: T.muted, marginTop: '4px' }}>
            {activeException.desc} → {destName(activeException.dest)}
          </div>
        )}
      </div>

      {/* DID(s) */}
      <div>
        <div style={{ ...k, marginBottom: '4px' }}>DID{dids && dids.length > 1 ? 's' : ''}</div>
        {dids && dids.length > 1 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {dids.map(d => (
              <button key={d.id} onClick={() => onSelectDid(d)}
                style={{
                  textAlign: 'left', borderRadius: '6px', padding: '6px 8px', cursor: 'pointer', fontSize: '0.8rem',
                  background: selectedDid?.id === d.id ? T.glow : T.card2,
                  border: `0.5px solid ${selectedDid?.id === d.id ? T.accent : T.border}`,
                  color: selectedDid?.id === d.id ? T.accent : T.text, fontWeight: 600,
                }}>
                {d.number}
              </button>
            ))}
          </div>
        ) : didLoading ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', color: T.muted }}>
            <span className="es-spin" style={{ width: '11px', height: '11px', border: `2px solid ${T.border}`, borderTopColor: T.accent, borderRadius: '50%', display: 'inline-block' }} />
            Looking up…
          </div>
        ) : (
          <div style={{ fontSize: '0.9rem', color: T.text, fontWeight: 700 }}>{selectedDid?.number || '—'}</div>
        )}
      </div>

      {/* Quick facts */}
      <div>
        <div style={row}><span style={k}>Ring group</span><span style={v}>{primaryRg ? primaryRg.number : '—'}</span></div>
        <div style={row}><span style={k}>Extensions</span><span style={v}>{extCount}</span></div>
        <div style={row}><span style={k}>Ring groups</span><span style={v}>{rgCount}</span></div>
        <div style={{ ...row, borderBottom: 'none' }}><span style={k}>Schedule exceptions</span><span style={v}>{exceptionCount}</span></div>
      </div>
    </Card>
  );
}
