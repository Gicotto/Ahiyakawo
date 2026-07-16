import React, { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { T } from '../constants/theme';

export function DuplicateDevicesModal({
  groups, selections, setSelections, pingResults, setPingResults,
  resolving, onClose, onConfirm,
}) {
  useEffect(() => {
    const allCandidates = [];
    groups.forEach((g) => {
      (g.candidates || []).forEach((c) => {
        if (c.client_ip && !pingResults[c.mac]) allCandidates.push(c);
      });
    });
    if (allCandidates.length === 0) return;

    setPingResults((prev) => {
      const next = { ...prev };
      allCandidates.forEach((c) => { next[c.mac] = { loading: true, success: false, time: null }; });
      return next;
    });

    allCandidates.forEach(async (c) => {
      try {
        const result = await invoke('ping_ip', { ipAddress: c.client_ip });
        setPingResults((prev) => ({ ...prev, [c.mac]: { loading: false, success: result.success, time: result.time } }));
      } catch {
        setPingResults((prev) => ({ ...prev, [c.mac]: { loading: false, success: false, time: null } }));
      }
    });
  }, []); // eslint-disable-line

  const allResolved = groups.every((g) => {
    const key = `${g.store_number}__${g.device_name}`;
    return !!selections[key];
  });

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(8,14,24,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10001 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ backgroundColor: T.bg, borderRadius: '16px', border: `1px solid ${T.border}`, width: 'min(96vw, 720px)', maxHeight: '82vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.85)' }}>
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 18px', borderBottom: `1px solid ${T.border}`, flexShrink: 0 }}>
          <div>
            <div style={{ color: T.amber, fontWeight: 700, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              Fix Multiple Devices
            </div>
            <div style={{ color: T.muted, fontSize: '0.75rem', marginTop: '2px' }}>
              {groups.length} duplicate group{groups.length !== 1 ? 's' : ''} — select the correct device for each
            </div>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: T.muted, fontSize: '1.1rem', cursor: 'pointer' }}>✕</button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {groups.map((group) => {
            const key = `${group.store_number}__${group.device_name}`;
            const selectedMac = selections[key];
            return (
              <div key={key} style={{ border: `1px solid ${T.border}`, borderRadius: '12px', overflow: 'hidden' }}>
                <div style={{ padding: '10px 14px', background: T.card2, borderBottom: `1px solid ${T.border}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <span style={{ color: T.text, fontWeight: 600, fontSize: '0.9rem' }}>{group.device_name}</span>
                    <span style={{ color: T.muted, fontSize: '0.75rem', marginLeft: '8px' }}>Store {group.store_number} — {group.store_name}</span>
                  </div>
                  {!selectedMac && <span style={{ color: T.amber, fontSize: '0.72rem', fontWeight: 600 }}>Needs selection</span>}
                  {selectedMac && <span style={{ color: T.green, fontSize: '0.72rem', fontWeight: 600 }}>Resolved</span>}
                </div>
                {(group.candidates || []).map((c) => {
                  const ping = pingResults[c.mac];
                  const isSelected = selectedMac === c.mac;
                  return (
                    <label key={c.mac} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '11px 14px', cursor: 'pointer', background: isSelected ? T.glow : 'transparent', borderTop: `1px solid ${T.border}`, transition: 'background 0.15s' }}>
                      <input type="radio" name={key} value={c.mac} checked={isSelected}
                        onChange={() => setSelections((prev) => ({ ...prev, [key]: c.mac }))}
                        style={{ accentColor: T.accent, width: '15px', height: '15px', flexShrink: 0 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ color: T.text, fontSize: '0.85rem', fontFamily: 'monospace' }}>{c.client_ip || '—'}</div>
                        <div style={{ color: T.muted, fontSize: '0.7rem', marginTop: '2px' }}>MAC: {c.mac || '—'} &nbsp;·&nbsp; VLAN: {c.vlan ?? '—'}</div>
                      </div>
                      <div style={{ flexShrink: 0, fontSize: '0.78rem', minWidth: '80px', textAlign: 'right' }}>
                        {!ping && <span style={{ color: T.dim }}>Not pinged</span>}
                        {ping?.loading && <span style={{ color: T.muted }}>Pinging…</span>}
                        {ping && !ping.loading && ping.success && <span style={{ color: T.green }}>Online {ping.time ? `(${ping.time}ms)` : ''}</span>}
                        {ping && !ping.loading && !ping.success && <span style={{ color: T.rose }}>Offline</span>}
                      </div>
                    </label>
                  );
                })}
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div style={{ padding: '12px 18px', borderTop: `1px solid ${T.border}`, display: 'flex', justifyContent: 'flex-end', gap: '10px', flexShrink: 0 }}>
          <button onClick={onClose} disabled={resolving} style={{ padding: '7px 18px', borderRadius: '8px', border: `1px solid ${T.border}`, background: 'none', color: T.muted, cursor: 'pointer', fontSize: '0.85rem' }}>
            Cancel
          </button>
          <button onClick={onConfirm} disabled={!allResolved || resolving}
            style={{ padding: '7px 18px', borderRadius: '8px', border: 'none', background: allResolved && !resolving ? T.accent : T.card2, color: allResolved && !resolving ? '#05181A' : T.muted, cursor: allResolved && !resolving ? 'pointer' : 'not-allowed', fontSize: '0.85rem', fontWeight: 600 }}>
            {resolving ? 'Saving…' : `Confirm${allResolved ? ` (${groups.length})` : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
