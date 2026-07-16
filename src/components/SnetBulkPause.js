import React, { useState, useEffect, useRef, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';
import { PauseDatePicker } from './PauseDatePicker';
import { SnetTimePicker } from './SnetTimePicker';

const DENY_CODE = '666666';

// Build the {newNum, oldNum, name} shape used throughout from a stores entry.
function toStore(num, s) {
  return { newNum: num, oldNum: s.old_store_number || null, name: s.store_name || s.name || '' };
}

/**
 * Bulk pause: pick multiple stores, choose which of each store's DIDs to include,
 * set one shared close window, and route either to a single uniform destination
 * (e.g. power outage) or to each store's own after-hours IVR (e.g. Christmas).
 */
export function SnetBulkPause({ stores = {}, ivrs = [], ivrsLoading = false, addLog }) {
  const [allDids, setAllDids]       = useState(null);
  const [didsLoading, setDidsLoading] = useState(false);
  const [didsError, setDidsError]   = useState(null);

  const [storeInput, setStoreInput] = useState('');
  const [dropOpen, setDropOpen]     = useState(false);
  const dropRef                     = useRef(null);
  const [selected, setSelected]     = useState([]);       // array of {newNum, oldNum, name}
  const [excluded, setExcluded]     = useState(() => new Set()); // did ids the user unchecked

  const [desc, setDesc]             = useState('');
  const [dateFrom, setDateFrom]     = useState('');
  const [dateTo, setDateTo]         = useState('');
  const [timeFrom, setTimeFrom]     = useState('00:00');
  const [timeTo, setTimeTo]         = useState('23:59');

  const [destMode, setDestMode]     = useState('perstore'); // 'uniform' | 'perstore' — default each store to its own after-hours IVR
  const [uniformDest, setUniformDest] = useState(DENY_CODE);
  const [perStoreDest, setPerStoreDest] = useState({});    // { newNum: code }

  const [applying, setApplying]     = useState(false);
  const [results, setResults]       = useState(null);

  // ── Styles (match SnetView) ───────────────────────────────────────────────
  const input = {
    background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '7px',
    color: T.text, height: '36px', padding: '0 10px', fontSize: '0.82rem', outline: 'none', width: '100%',
    boxSizing: 'border-box', colorScheme: 'dark',
  };
  const select = {
    ...input, cursor: 'pointer', appearance: 'none', WebkitAppearance: 'none', MozAppearance: 'none',
    paddingRight: '28px',
    backgroundImage: `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'><path d='M1 1l4 4 4-4' stroke='%237a8a99' stroke-width='1.5' fill='none' stroke-linecap='round'/></svg>")`,
    backgroundRepeat: 'no-repeat', backgroundPosition: 'right 10px center',
  };
  const label = { fontSize: '0.78rem', color: T.muted, marginBottom: '4px', margin: 0 };
  const descStyle = { fontSize: '0.78rem', color: T.muted, lineHeight: 1.5, margin: 0 };
  const accentBtn = {
    padding: '7px 15px', borderRadius: '7px', background: T.glow,
    border: `0.5px solid ${T.accent}`, color: T.accent, fontWeight: 600,
    fontSize: '0.8rem', cursor: 'pointer',
  };

  // ── Load all DIDs once ────────────────────────────────────────────────────
  useEffect(() => {
    setDidsLoading(true); setDidsError(null);
    invoke('snet_list_dids')
      .then(list => setAllDids(list))
      .catch(e => { setDidsError(String(e)); addLog?.(`Bulk: DID list load failed: ${e}`, 'error'); })
      .finally(() => setDidsLoading(false));
  }, []); // eslint-disable-line

  useEffect(() => {
    const handler = (e) => { if (dropRef.current && !dropRef.current.contains(e.target)) setDropOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // DIDs belonging to a store (match new or old number against ORG-extracted groups).
  const didsForStore = (s) => (allDids || []).filter(d =>
    d.store_numbers.some(n => n === s.newNum || (s.oldNum && n === s.oldNum))
  );

  // Does an IVR's name or code reference this store (by new OR old number)?
  const matchesStoreNum = (i, s) =>
    (s.newNum && (i.name.includes(s.newNum) || i.code.includes(s.newNum))) ||
    (s.oldNum && (i.name.includes(s.oldNum) || i.code.includes(s.oldNum)));

  // The store's After Hours IVR (category 'afterhours' = code prefix 613), e.g.
  // store 3503 → 613509 "AfterHoursIVR-3509" (matched via the old number 3509).
  const afterHoursForStore = (s) => ivrs.find(i => i.category === 'afterhours' && matchesStoreNum(i, s));

  // All non-generic IVRs for the store, after-hours first, for the dest picker.
  const ivrsForStore = (s) => ivrs
    .filter(i => i.category !== 'generic' && matchesStoreNum(i, s))
    .sort((a, b) => (a.category === 'afterhours' ? -1 : 0) - (b.category === 'afterhours' ? -1 : 0));

  const addStore = (num, s) => {
    if (selected.some(x => x.newNum === num)) { setStoreInput(''); setDropOpen(false); return; }
    const store = toStore(num, s);
    setSelected(prev => [...prev, store]);
    // A pause adds a custom destination (date exception); its destination is the
    // IVR callers reach during the window. Default it to the store's After Hours
    // IVR, falling back to any matching IVR, then Deny.
    const ah = afterHoursForStore(store) || ivrsForStore(store)[0];
    setPerStoreDest(prev => ({ ...prev, [num]: ah ? ah.code : DENY_CODE }));
    setStoreInput(''); setDropOpen(false);
  };

  const removeStore = (num) => {
    setSelected(prev => prev.filter(x => x.newNum !== num));
    setPerStoreDest(prev => { const c = { ...prev }; delete c[num]; return c; });
  };

  const toggleDid = (id) => {
    setExcluded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const storeMatches = useMemo(() => {
    return Object.entries(stores)
      .filter(([num, s]) => {
        if (selected.some(x => x.newNum === num)) return false;
        if (!storeInput) return true;
        const display = num.padStart(4, '0');
        return display.includes(storeInput) || s.store_name?.toLowerCase().includes(storeInput.toLowerCase());
      })
      .slice(0, 30);
  }, [stores, storeInput, selected]);

  // Flatten current selection into the included DID items.
  const plannedItems = useMemo(() => {
    const items = [];
    for (const s of selected) {
      const dest = destMode === 'uniform' ? uniformDest : (perStoreDest[s.newNum] || DENY_CODE);
      for (const d of didsForStore(s)) {
        if (excluded.has(d.id)) continue;
        items.push({
          did_id: d.id, number: d.number,
          desc: desc.trim(),
          date_from: dateFrom, date_to: dateTo,
          time_from: timeFrom, time_to: timeTo,
          dest_code: dest,
        });
      }
    }
    return items;
  }, [selected, excluded, destMode, uniformDest, perStoreDest, desc, dateFrom, dateTo, timeFrom, timeTo, allDids]); // eslint-disable-line

  const canApply = plannedItems.length > 0 && desc.trim() && dateFrom && dateTo && !applying;

  const apply = async () => {
    if (!canApply) return;
    setApplying(true); setResults(null);
    try {
      const res = await invoke('snet_bulk_pause', { items: plannedItems });
      setResults(res);
      const ok = res.filter(r => r.success).length;
      addLog?.(`Bulk pause: ${ok}/${res.length} DIDs paused`, ok === res.length ? 'success' : 'error');
    } catch (e) {
      setResults([{ number: '—', success: false, message: String(e) }]);
      addLog?.(`Bulk pause failed: ${e}`, 'error');
    } finally {
      setApplying(false);
    }
  };

  const ivrLabel = (code) => {
    const m = ivrs.find(i => i.code === code);
    return m ? `${m.code} — ${m.name}` : code;
  };

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>

      {/* Store picker */}
      <Card>
        <CardHeader title="Bulk Pause — Select Stores" subtitle="Add the stores to close, then pick which DIDs and the destination" />
        {didsError && <span style={{ fontSize: '0.78rem', color: T.rose }}>{didsError}</span>}
        <div ref={dropRef} style={{ position: 'relative' }}>
          <input
            style={input}
            type="text"
            value={storeInput}
            onChange={e => { setStoreInput(e.target.value); setDropOpen(true); }}
            onFocus={() => setDropOpen(true)}
            onClick={() => setDropOpen(true)}
            placeholder={didsLoading ? 'Loading DIDs…' : 'Search store number or name to add…'}
          />
          {dropOpen && storeMatches.length > 0 && (
            <div style={{
              position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 200,
              background: T.surface, border: `1px solid ${T.borderHi}`, borderRadius: '8px',
              maxHeight: '240px', overflowY: 'auto', boxShadow: '0 8px 28px rgba(0,0,0,0.7)',
            }}>
              {storeMatches.map(([num, s]) => (
                <div
                  key={num}
                  onMouseDown={e => { e.preventDefault(); addStore(num, s); }}
                  style={{ padding: '7px 12px', cursor: 'pointer', borderBottom: `0.5px solid ${T.border}`, fontSize: '0.82rem' }}
                  onMouseEnter={e => { e.currentTarget.style.background = T.hover; }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
                >
                  <span style={{ fontWeight: 600, color: T.text }}>{num.padStart(4, '0')}</span>
                  <span style={{ color: T.muted, marginLeft: '10px' }}>{s.store_name}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {selected.length === 0 && <p style={{ ...descStyle, marginTop: '10px' }}>No stores selected yet.</p>}

        {/* Selected stores + their DIDs */}
        {selected.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '10px' }}>
            {selected.map(s => {
              const sDids = didsForStore(s);
              return (
                <div key={s.newNum} style={{ background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '8px', padding: '10px 12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <div style={{ minWidth: 0 }}>
                      <span style={{ fontWeight: 700, color: T.text, fontSize: '0.85rem' }}>{s.newNum.padStart(4, '0')}</span>
                      <span style={{ color: T.muted, marginLeft: '8px', fontSize: '0.82rem' }}>{s.name}</span>
                    </div>
                    <button
                      onClick={() => removeStore(s.newNum)}
                      style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, color: T.rose, borderRadius: '5px', fontSize: '0.72rem', fontWeight: 600, padding: '3px 9px', cursor: 'pointer', flexShrink: 0 }}
                    >
                      Remove
                    </button>
                  </div>

                  {/* DIDs to include */}
                  <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    {sDids.length === 0 && <span style={{ fontSize: '0.76rem', color: T.amber }}>No DIDs found for this store.</span>}
                    {sDids.map(d => (
                      <label key={d.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.8rem', color: T.text }}>
                        <input type="checkbox" checked={!excluded.has(d.id)} onChange={() => toggleDid(d.id)} />
                        <span style={{ fontWeight: 600 }}>{d.number}</span>
                        <span style={{ color: T.muted }}>{d.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Close window + destination mode */}
      {selected.length > 0 && (
        <Card>
          <CardHeader title="Close Window" subtitle="Applied to every selected DID" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <p style={label}>Description (used to identify / remove this pause)</p>
              <input style={input} type="text" value={desc} onChange={e => setDesc(e.target.value)} placeholder="Holiday Close" />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <p style={label}>Date from</p><PauseDatePicker value={dateFrom} onChange={setDateFrom} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <p style={label}>Date to</p><PauseDatePicker value={dateTo} onChange={setDateTo} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <p style={label}>Time from</p><SnetTimePicker value={timeFrom} onChange={setTimeFrom} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <p style={label}>Time to</p><SnetTimePicker value={timeTo} onChange={setTimeTo} />
              </div>
            </div>

            {/* Destination mode */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <p style={label}>Destination</p>
              <div style={{ display: 'flex', gap: '6px' }}>
                {[['uniform', 'Same for all'], ['perstore', 'Individual override']].map(([key, lbl]) => (
                  <button
                    key={key}
                    onClick={() => setDestMode(key)}
                    style={{
                      flex: 1, padding: '7px', borderRadius: '7px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600,
                      border: `0.5px solid ${destMode === key ? T.accent : T.border}`,
                      background: destMode === key ? T.glow : T.card2,
                      color: destMode === key ? T.accent : T.muted,
                    }}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {destMode === 'uniform' ? (
                <select
                  style={select}
                  value={uniformDest}
                  onChange={e => setUniformDest(e.target.value)}
                  disabled={ivrsLoading}
                >
                  <option value={DENY_CODE}>{DENY_CODE} — Closed / Deny (default)</option>
                  {ivrs.map(i => (
                    <option key={i.code} value={i.code}>{i.code} — {i.name} ({i.category})</option>
                  ))}
                </select>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <p style={descStyle}>Each store defaults to its after-hours IVR. Override any to a different IVR.</p>
                  {selected.map(s => {
                    const storeCodes = new Set(ivrsForStore(s).map(i => i.code));
                    return (
                      <div key={s.newNum} style={{ display: 'flex', alignItems: 'center', gap: '10px', background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '7px', padding: '7px 10px' }}>
                        <div style={{ width: '150px', flexShrink: 0, minWidth: 0 }}>
                          <div style={{ fontWeight: 700, color: T.text, fontSize: '0.82rem' }}>{s.newNum.padStart(4, '0')}</div>
                          <div style={{ fontSize: '0.7rem', color: T.dim, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</div>
                        </div>
                        <select
                          style={{ ...select, flex: 1 }}
                          value={perStoreDest[s.newNum] || DENY_CODE}
                          onChange={e => setPerStoreDest(prev => ({ ...prev, [s.newNum]: e.target.value }))}
                        >
                          <option value={DENY_CODE}>{DENY_CODE} — Closed / Deny</option>
                          {ivrsForStore(s).length > 0 && (
                            <optgroup label={`Store ${s.newNum}`}>
                              {ivrsForStore(s).map(i => (
                                <option key={i.code} value={i.code}>{i.code} — {i.name}</option>
                              ))}
                            </optgroup>
                          )}
                          <optgroup label="All IVRs">
                            {ivrs.filter(i => !storeCodes.has(i.code)).map(i => (
                              <option key={i.code} value={i.code}>{i.code} — {i.name} ({i.category})</option>
                            ))}
                          </optgroup>
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              style={{ ...accentBtn, alignSelf: 'flex-start', opacity: canApply ? 1 : 0.5, cursor: canApply ? 'pointer' : 'not-allowed' }}
              onClick={apply}
              disabled={!canApply}
            >
              {applying ? 'Pausing…' : `Pause ${plannedItems.length} DID${plannedItems.length === 1 ? '' : 's'} across ${selected.length} store${selected.length === 1 ? '' : 's'}`}
            </button>
            {destMode === 'uniform' && plannedItems.length > 0 && (
              <span style={{ fontSize: '0.75rem', color: T.dim }}>All → {ivrLabel(uniformDest)}</span>
            )}
          </div>
        </Card>
      )}

      {/* Results */}
      {results && (
        <Card>
          <CardHeader
            title="Results"
            subtitle={`${results.filter(r => r.success).length}/${results.length} succeeded`}
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {results.map((r, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem' }}>
                <span style={{ color: r.success ? T.green : T.rose, fontWeight: 700, width: '16px' }}>{r.success ? '✓' : '✕'}</span>
                <span style={{ fontWeight: 600, color: T.text }}>{r.number}</span>
                <span style={{ color: r.success ? T.muted : T.rose }}>{r.message}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
