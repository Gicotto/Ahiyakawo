import React, { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';

// Today as YYYY-MM-DD in the browser's local time, for the default date field.
function todayISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Resolve a store object {newNum, oldNum, name} from the DID's ORG store numbers.
function resolveStore(stores, candidates) {
  for (const [num, s] of Object.entries(stores)) {
    if (candidates.includes(num) || (s.old_store_number && candidates.includes(s.old_store_number))) {
      return { newNum: num, oldNum: s.old_store_number || null, name: s.store_name };
    }
  }
  return null;
}

/**
 * Fleet-wide "what's paused right now" scan. On demand (it queries every DID),
 * lists pause exceptions active on the chosen date and lets the operator jump
 * straight into any affected store.
 */
export function SnetActivePauses({ stores = {}, onSelectStore, addLog }) {
  const [date, setDate]       = useState(todayISO());
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState(null);
  const [error, setError]     = useState(null);
  const [open, setOpen]       = useState(false);

  const input = {
    background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '7px',
    color: T.text, padding: '6px 9px', fontSize: '0.82rem', outline: 'none',
    colorScheme: 'dark',
  };
  const accentBtn = {
    padding: '7px 15px', borderRadius: '7px', background: T.glow,
    border: `0.5px solid ${T.accent}`, color: T.accent, fontWeight: 600,
    fontSize: '0.8rem', cursor: 'pointer',
  };
  const descStyle = { fontSize: '0.78rem', color: T.muted, lineHeight: 1.5, margin: 0 };

  const scan = async () => {
    setLoading(true); setError(null); setResults(null); setOpen(true);
    try {
      const res = await invoke('snet_active_pauses', { date: date || null });
      // Sort by store number then description for stable grouping.
      res.sort((a, b) => (a.store_numbers[0] || '').localeCompare(b.store_numbers[0] || '') || a.desc.localeCompare(b.desc));
      setResults(res);
      const stores_n = new Set(res.map(r => r.store_numbers[0] || r.number)).size;
      addLog?.(`Active pauses on ${date}: ${res.length} across ${stores_n} store(s)`, 'success');
    } catch (e) {
      setError(String(e));
      addLog?.(`Active pause scan failed: ${e}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const storeCount = results ? new Set(results.map(r => r.store_numbers[0] || r.number)).size : 0;

  return (
    <Card style={{ gap: '10px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
        <CardHeader title="Active Pauses" subtitle="Scan all stores for pauses covering a date — before picking a store" />
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <input type="date" style={input} value={date} onChange={e => setDate(e.target.value)} />
          <button style={{ ...accentBtn, opacity: loading ? 0.5 : 1 }} onClick={scan} disabled={loading}>
            {loading ? 'Scanning…' : 'Scan'}
          </button>
        </div>
      </div>

      {loading && <p style={descStyle}>Querying every store's schedule — this takes a moment…</p>}
      {error && <span style={{ fontSize: '0.78rem', color: T.rose }}>{error}</span>}

      {open && results && !loading && (
        results.length === 0 ? (
          <p style={descStyle}>No active pauses on {date}.</p>
        ) : (
          <>
            <span style={{ fontSize: '0.78rem', color: T.text, fontWeight: 600 }}>
              {results.length} pause{results.length === 1 ? '' : 's'} across {storeCount} store{storeCount === 1 ? '' : 's'} on {date}
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '320px', overflowY: 'auto', paddingRight: '2px' }}>
              {results.map((r, i) => {
                const store = resolveStore(stores, r.store_numbers);
                const storeLabel = store ? `${store.newNum.padStart(4, '0')} · ${store.name}` : r.name;
                return (
                  <div key={i} style={{
                    background: T.card2, border: `0.5px solid ${T.borderMed}`, borderRadius: '6px',
                    padding: '6px 9px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
                  }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, fontSize: '0.8rem', color: T.text }}>{storeLabel}</span>
                        <span style={{ fontSize: '0.74rem', color: T.muted }}>{r.desc}</span>
                      </div>
                      <span style={{ fontSize: '0.72rem', color: T.muted, display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span>{r.date_from === r.date_to ? r.date_from : `${r.date_from} → ${r.date_to}`}</span>
                        <span style={{ color: T.dim }}>{r.time_from}–{r.time_to}</span>
                        <span style={{ background: T.glow, color: T.accent, borderRadius: '4px', padding: '0 5px', fontSize: '0.68rem', fontWeight: 600 }}>{r.dest}</span>
                      </span>
                    </div>
                    {store && onSelectStore && (
                      <button
                        onClick={() => onSelectStore(store)}
                        style={{ background: T.card2, border: `0.5px solid ${T.border}`, color: T.accent, borderRadius: '5px', fontSize: '0.72rem', fontWeight: 600, padding: '3px 9px', cursor: 'pointer', flexShrink: 0 }}
                      >
                        Open →
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )
      )}
    </Card>
  );
}
