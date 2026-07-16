import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import * as XLSX from 'xlsx';
import { T } from '../constants/theme';
import { SM_BORDER, SM_INPUT_BG, SM_BTN, SM_LABEL, HOVER_BTN } from '../constants/storeManagerStyles';

const SCOPES = [['current', 'Current'], ['select', 'Select'], ['all', 'All']];

function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadBlob(blob, name) {
  const u = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = u; a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(u); }, 100);
}
function rowsToCsv(headers, rows) {
  return [headers.map(csvEscape).join(','), ...rows.map(r => r.map(csvEscape).join(','))].join('\n');
}
function downloadXlsx(headers, rows, name, sheet = 'Sheet1') {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  XLSX.utils.book_append_sheet(wb, ws, sheet);
  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  downloadBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name);
}

const fmtDate = (iso) => iso ? String(iso).slice(0, 10) : '';
const stripPrefix = (name) => String(name || '').replace(/^(To|From)\s+/i, '');

export function TransfersTab({ currentStore, stores = [], log, isAuthError, onAuthRetry }) {
  const [scope, setScope] = useState('current');
  const [selectedStores, setSelectedStores] = useState(new Set());
  const [withDetails, setWithDetails] = useState(false);

  const [running, setRunning] = useState(false);
  const [data, setData] = useState(null); // { store_key: { label, transfers[], details{}, error? } }
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState({ completed: 0, total: 0, last: '' });

  // Filters
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');     // all | out | in
  const [postedFilter, setPostedFilter] = useState('all'); // all | posted | unposted
  const [sdIso, setSdIso] = useState('');
  const [edIso, setEdIso] = useState('');

  // Selected transfer (for detail modal)
  const [selectedTrid, setSelectedTrid] = useState(null);
  const [selectedStoreKey, setSelectedStoreKey] = useState(null);
  const [detailData, setDetailData] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Toast
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const showToast = useCallback((kind, title, detail = '') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ kind, title, detail });
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const logRef = useRef(log);
  useEffect(() => { logRef.current = log; });

  useEffect(() => {
    if (!running) return;
    const un = listen('transfer-bulk-progress', ev => {
      const p = ev.payload || {};
      if (p.phase === 'store') {
        setProgress({ completed: p.completed, total: p.total, last: `${p.label}: ${p.message}` });
        logRef.current?.(`[${p.completed}/${p.total}] ${p.label}: ${p.message}`, p.success ? 'info' : 'error');
      } else if (p.phase === 'details') {
        setProgress(prev => ({ ...prev, last: `${p.label}: ${p.message}` }));
      }
    });
    return () => { un.then(fn => fn && fn()); };
  }, [running]);

  const buildStoreList = () => {
    if (scope === 'current') {
      if (!currentStore?.store_key) return [];
      return [{
        store_key: currentStore.store_key,
        label: `${currentStore.store_name || currentStore.store_key}${currentStore.city ? ` ${currentStore.city}` : ''}`,
      }];
    }
    const src = scope === 'all' ? stores : stores.filter(s => selectedStores.has(s.store_key));
    return src.filter(s => s.store_key).map(s => ({
      store_key: s.store_key,
      label: `${s.store_name || s.pos_store_number || s.store_key}${s.city ? ` ${s.city}` : ''}`,
    }));
  };

  const run = async () => {
    const list = buildStoreList();
    if (!list.length) { setError('No stores'); return; }
    setRunning(true); setError(null); setData(null);
    setProgress({ completed: 0, total: list.length, last: '' });
    try {
      const r = await invoke('pos_bulk_transfers', { stores: list, withDetails });
      setData(r);
      const errCount = Object.values(r).filter(v => v.error).length;
      showToast(errCount ? 'warn' : 'success', 'Transfers loaded',
        `${list.length - errCount} store(s)${errCount ? ` · ${errCount} failed` : ''}`);
    } catch (e) {
      setError(String(e));
      showToast('error', 'Load failed', String(e));
    } finally {
      setRunning(false);
    }
  };

  // Open detail modal — uses cached detail if bulk loaded with_details, else fetches
  const openDetail = async (storeKey, trid) => {
    setSelectedTrid(trid); setSelectedStoreKey(storeKey);
    setDetailLoading(true); setDetailData(null);
    try {
      const cached = data?.[storeKey]?.details?.[String(trid)];
      if (cached) {
        setDetailData(cached);
      } else {
        const r = await invoke('pos_get_transfer', { storeKey, trid });
        setDetailData(r);
      }
    } catch (e) {
      const msg = String(e);
      if (isAuthError?.(msg) && onAuthRetry) {
        logRef.current?.('Session expired loading transfer — refreshing…', 'warn');
        await onAuthRetry();
        try {
          const r = await invoke('pos_get_transfer', { storeKey, trid });
          setDetailData(r);
        } catch (e2) { showToast('error', 'Detail failed', String(e2)); }
      } else {
        showToast('error', 'Detail failed', msg);
      }
    } finally { setDetailLoading(false); }
  };

  // Materialize flat list of transfers across all stores
  const allTransfers = useMemo(() => {
    if (!data) return [];
    const rows = [];
    for (const [sk, payload] of Object.entries(data)) {
      if (payload.error) continue;
      for (const t of (payload.transfers || [])) {
        rows.push({
          store_key: sk,
          store_label: payload.label,
          ...t,
          is_out: t.type === 'Transfer Out',
        });
      }
    }
    return rows;
  }, [data]);

  const filtered = useMemo(() => {
    return allTransfers.filter(t => {
      if (typeFilter === 'out' && !t.is_out) return false;
      if (typeFilter === 'in' && t.is_out) return false;
      if (postedFilter === 'posted' && !t.is_posted) return false;
      if (postedFilter === 'unposted' && t.is_posted) return false;
      if (sdIso && fmtDate(t.bus_date) < sdIso) return false;
      if (edIso && fmtDate(t.bus_date) > edIso) return false;
      if (search) {
        const q = search.toLowerCase();
        if (!String(t.name || '').toLowerCase().includes(q) &&
            !String(t.store_label || '').toLowerCase().includes(q) &&
            !String(t.id || '').includes(q)) return false;
      }
      return true;
    }).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }, [allTransfers, typeFilter, postedFilter, sdIso, edIso, search]);

  // Aggregate analytics (only meaningful if details loaded — uses FROM/TO store ids)
  const analytics = useMemo(() => {
    if (!data) return null;

    const byStore = new Map();   // store_key → { label, total, out, in, posted, unposted }
    let totalCount = 0, outCount = 0, inCount = 0, postedCount = 0;

    for (const [sk, payload] of Object.entries(data)) {
      if (payload.error) continue;
      const sEntry = byStore.get(sk) || { label: payload.label, total: 0, out: 0, in: 0, posted: 0 };
      for (const t of (payload.transfers || [])) {
        sEntry.total += 1; totalCount += 1;
        if (t.type === 'Transfer Out') { sEntry.out += 1; outCount += 1; }
        else                            { sEntry.in  += 1; inCount  += 1; }
        if (t.is_posted) { sEntry.posted += 1; postedCount += 1; }
      }
      byStore.set(sk, sEntry);
    }

    // Item + flow analytics from details
    const byItem = new Map();    // item name → { name, sku, unit, count, qty }
    const byFlow = new Map();    // "from→to" → { from, to, count, qty }
    let detailedCount = 0;

    for (const payload of Object.values(data)) {
      if (!payload.details) continue;
      for (const d of Object.values(payload.details)) {
        detailedCount += 1;
        const fromName = d.from_store_code ? `${d.from_store_code} ${d.from_store_name || ''}`.trim() : '(?)';
        const toName   = d.to_store_code   ? `${d.to_store_code} ${d.to_store_name || ''}`.trim()   : '(?)';
        const flowKey = `${fromName} → ${toName}`;
        const f = byFlow.get(flowKey) || { from: fromName, to: toName, count: 0, qty: 0 };
        f.count += 1;
        for (const it of (d.items || [])) {
          const qty = Number(it.qty) || 0;
          f.qty += qty;
          const key = it.name || `#${it.item_id}`;
          const ie = byItem.get(key) || { name: key, sku: it.sku, unit: it.unit, count: 0, qty: 0 };
          ie.count += 1; ie.qty += qty;
          byItem.set(key, ie);
        }
        byFlow.set(flowKey, f);
      }
    }

    return {
      totalCount, outCount, inCount, postedCount,
      detailedCount,
      storeRows: Array.from(byStore.values()).sort((a,b) => b.total - a.total),
      itemRows:  Array.from(byItem.values()).sort((a,b) => b.qty - a.qty),
      flowRows:  Array.from(byFlow.values()).sort((a,b) => b.count - a.count),
    };
  }, [data]);

  // Exports
  const exportList = (format) => {
    if (!filtered.length) return;
    const headers = ['Store', 'TRID', 'Type', 'Counterparty', 'Date', 'Bus Date', 'Posted'];
    const rows = filtered.map(t => [t.store_label, t.id, t.type, stripPrefix(t.name), fmtDate(t.date), t.bus_date, t.is_posted ? 'yes' : 'no']);
    const base = `transfers_list_${new Date().toISOString().slice(0,10)}`;
    if (format === 'csv') downloadBlob(new Blob([rowsToCsv(headers, rows)], {type:'text/csv;charset=utf-8'}), `${base}.csv`);
    else downloadXlsx(headers, rows, `${base}.xlsx`, 'Transfers');
    showToast('success', 'Export complete', `${base}.${format}`);
  };
  const exportItems = (format) => {
    if (!analytics?.itemRows.length) return;
    const headers = ['Item', 'SKU', 'Unit', 'Transfer Count', 'Total Qty'];
    const rows = analytics.itemRows.map(r => [r.name, r.sku, r.unit, r.count, r.qty]);
    const base = `transfers_items_${new Date().toISOString().slice(0,10)}`;
    if (format === 'csv') downloadBlob(new Blob([rowsToCsv(headers, rows)], {type:'text/csv;charset=utf-8'}), `${base}.csv`);
    else downloadXlsx(headers, rows, `${base}.xlsx`, 'Items');
    showToast('success', 'Export complete', `${base}.${format}`);
  };
  const exportFlow = (format) => {
    if (!analytics?.flowRows.length) return;
    const headers = ['From', 'To', 'Transfer Count', 'Total Qty'];
    const rows = analytics.flowRows.map(r => [r.from, r.to, r.count, r.qty]);
    const base = `transfers_flow_${new Date().toISOString().slice(0,10)}`;
    if (format === 'csv') downloadBlob(new Blob([rowsToCsv(headers, rows)], {type:'text/csv;charset=utf-8'}), `${base}.csv`);
    else downloadXlsx(headers, rows, `${base}.xlsx`, 'Flow');
    showToast('success', 'Export complete', `${base}.${format}`);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>

      {/* Controls */}
      <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div>
          <label style={SM_LABEL}>Scope</label>
          <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '8px', border: SM_BORDER, width: 'fit-content' }}>
            {SCOPES.map(([k,label]) => (
              <button key={k} onClick={() => setScope(k)} {...HOVER_BTN}
                style={{ ...SM_BTN, padding: '5px 12px', background: scope===k ? T.accent : 'transparent', color: scope===k ? '#05181A' : T.muted }}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', color: T.text, fontSize: '0.82rem', cursor: 'pointer' }}>
          <input type="checkbox" checked={withDetails} onChange={e => setWithDetails(e.target.checked)} />
          Pull item details (slower — enables item + flow analytics)
        </label>
        <button onClick={run} disabled={running} {...HOVER_BTN}
          style={{ ...SM_BTN, background: T.glow, color: T.accent, border: `0.5px solid ${T.accent}` }}>
          {running ? 'Loading…' : 'Load Transfers'}
        </button>
      </div>

      {/* Store picker */}
      {scope === 'select' && (
        <div style={{ background: T.card, border: SM_BORDER, borderRadius: '10px', padding: '10px 12px', maxHeight: '160px', overflow: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
            <span style={{ color: T.muted, fontSize: '0.76rem' }}>{selectedStores.size}/{stores.length} selected</span>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button onClick={() => setSelectedStores(new Set(stores.map(s => s.store_key)))} {...HOVER_BTN} style={{ ...SM_BTN, fontSize: '0.72rem', padding: '3px 8px', background: T.card2, color: T.muted, border: SM_BORDER }}>All</button>
              <button onClick={() => setSelectedStores(new Set())} {...HOVER_BTN} style={{ ...SM_BTN, fontSize: '0.72rem', padding: '3px 8px', background: T.card2, color: T.muted, border: SM_BORDER }}>None</button>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '4px' }}>
            {stores.filter(s => s.store_key).map(s => {
              const isSel = selectedStores.has(s.store_key);
              return (
                <label key={s.store_key} style={{ cursor: 'pointer', fontSize: '0.78rem', color: isSel ? T.text : T.muted, display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <input type="checkbox" checked={isSel}
                    onChange={() => {
                      const n = new Set(selectedStores);
                      if (isSel) n.delete(s.store_key); else n.add(s.store_key);
                      setSelectedStores(n);
                    }} />
                  <span>{s.store_name}{s.city ? ` · ${s.city}` : ''}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Progress */}
      {running && progress.total > 0 && (
        <div style={{ background: T.card, border: SM_BORDER, borderRadius: '8px', padding: '10px 12px' }}>
          <div style={{ fontSize: '0.78rem', color: T.muted, display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
            <span>Fetching transfers per store</span>
            <span>{progress.completed}/{progress.total} ({Math.round((progress.completed/progress.total)*100)}%)</span>
          </div>
          <div style={{ height: '6px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${(progress.completed/progress.total)*100}%`, background: `linear-gradient(90deg, ${T.accent}, ${T.soft})`, transition: 'width 0.3s' }} />
          </div>
          <div style={{ fontSize: '0.72rem', color: T.dim, marginTop: '4px' }}>{progress.last}</div>
        </div>
      )}

      {error && (
        <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '8px', padding: '10px 12px', color: T.rose }}>{error}</div>
      )}

      {analytics && (
        <>
          {/* Stat cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '10px' }}>
            <StatCard label="Transfers" value={analytics.totalCount} tone="accent" icon="◆" />
            <StatCard label="Outgoing"  value={analytics.outCount}   tone="warning" icon="↗" />
            <StatCard label="Incoming"  value={analytics.inCount}    tone="info" icon="↙" />
            <StatCard label="Posted"    value={`${analytics.postedCount} / ${analytics.totalCount}`} tone="success" icon="✓" />
            {analytics.detailedCount > 0 && (
              <>
                <StatCard label="Unique Items Moved"   value={analytics.itemRows.length} tone="accent" icon="◉" />
                <StatCard label="Unique Flow Pairs"    value={analytics.flowRows.length} tone="info" icon="↔" />
              </>
            )}
          </div>

          {/* Filters */}
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', background: T.card, border: SM_BORDER, borderRadius: '10px', padding: '8px 12px' }}>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search TRID / name / store…"
              style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '5px 10px', fontSize: '0.78rem', minWidth: '220px' }} />
            <SegPick label="Type" value={typeFilter} setValue={setTypeFilter} options={[['all','All'],['out','Out'],['in','In']]} />
            <SegPick label="Status" value={postedFilter} setValue={setPostedFilter} options={[['all','All'],['posted','Posted'],['unposted','Pending']]} />
            <span style={{ color: T.muted, fontSize: '0.72rem' }}>Date range:</span>
            <input type="date" value={sdIso} onChange={e => setSdIso(e.target.value)}
              style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '4px 8px', fontSize: '0.76rem', colorScheme: 'dark' }} />
            <span style={{ color: T.muted }}>→</span>
            <input type="date" value={edIso} onChange={e => setEdIso(e.target.value)}
              style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '4px 8px', fontSize: '0.76rem', colorScheme: 'dark' }} />
            <span style={{ marginLeft: 'auto', color: T.muted, fontSize: '0.74rem' }}>{filtered.length} / {allTransfers.length} shown</span>
            <button onClick={() => exportList('csv')} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>CSV</button>
            <button onClick={() => exportList('xlsx')} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>XLSX</button>
          </div>

          {/* List */}
          <SubCard title="Transfers" accent={T.accent}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
              <thead>
                <tr>
                  {['Store','TRID','Type','Counterparty','Date','Bus Date','Posted',''].map((h,i) => (
                    <th key={i} style={{ position:'sticky', top:0, background: T.card2, padding:'7px 10px', textAlign: i===1 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, 500).map((t, idx) => {
                  const rowBg = idx % 2 ? T.surface : 'transparent';
                  return (
                    <tr key={`${t.store_key}|${t.id}`} style={{ background: rowBg, cursor: 'pointer' }}
                      onClick={() => openDetail(t.store_key, t.id)}
                      onMouseEnter={e => e.currentTarget.style.background = T.hover}
                      onMouseLeave={e => e.currentTarget.style.background = rowBg}
                    >
                      <td style={{ padding: '5px 10px', color: T.text, fontWeight: 600 }}>{t.store_label}</td>
                      <td style={{ padding: '5px 10px', color: T.dim, fontFamily: 'monospace', textAlign: 'right' }}>{t.id}</td>
                      <td style={{ padding: '5px 10px' }}>
                        <Pill tone={t.is_out ? 'warning' : 'info'}>{t.is_out ? 'OUT' : 'IN'}</Pill>
                      </td>
                      <td style={{ padding: '5px 10px', color: T.text }}>{stripPrefix(t.name)}</td>
                      <td style={{ padding: '5px 10px', color: T.muted, fontFamily: 'monospace' }}>{fmtDate(t.date)}</td>
                      <td style={{ padding: '5px 10px', color: T.muted, fontFamily: 'monospace' }}>{t.bus_date}</td>
                      <td style={{ padding: '5px 10px' }}>
                        <Pill tone={t.is_posted ? 'success' : 'muted'}>{t.is_posted ? 'Posted' : 'Pending'}</Pill>
                      </td>
                      <td style={{ padding: '5px 10px', color: T.accent, fontSize: '0.7rem' }}>view ▸</td>
                    </tr>
                  );
                })}
                {filtered.length > 500 && (
                  <tr><td colSpan={8} style={{ padding: '6px 10px', color: T.dim, fontStyle: 'italic', textAlign: 'center' }}>… +{filtered.length - 500} more. Refine filters or export to see all.</td></tr>
                )}
              </tbody>
            </table>
          </SubCard>

          {/* Item + flow analytics (only with details) */}
          {analytics.detailedCount > 0 && (
            <>
              <SubCard title={`Top Items Moved (${analytics.itemRows.length})`} accent={T.green} right={
                <>
                  <button onClick={() => exportItems('csv')} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>CSV</button>
                  <button onClick={() => exportItems('xlsx')} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>XLSX</button>
                </>
              }>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                  <thead>
                    <tr>{['Item','SKU','Unit','Transfer Count','Total Qty'].map((h,i) => (
                      <th key={i} style={{ position:'sticky', top:0, background: T.card2, padding:'7px 10px', textAlign: i>=3 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
                    ))}</tr>
                  </thead>
                  <tbody>
                    {analytics.itemRows.slice(0, 200).map((r, idx) => {
                      const max = analytics.itemRows[0]?.qty || 1;
                      const rowBg = idx % 2 ? T.surface : 'transparent';
                      return (
                        <tr key={r.name} style={{ background: rowBg }}>
                          <td style={{ padding: '5px 10px', color: T.text, fontWeight: 600 }}>
                            <div>{r.name}</div>
                            <div style={{ height: '3px', background: T.card2, borderRadius: '999px', marginTop: '3px', overflow: 'hidden' }}>
                              <div style={{ height: '100%', width: `${(r.qty/max)*100}%`, background: `linear-gradient(90deg, ${T.green}, ${T.accent})` }} />
                            </div>
                          </td>
                          <td style={{ padding: '5px 10px', color: T.dim, fontFamily: 'monospace' }}>{r.sku || '—'}</td>
                          <td style={{ padding: '5px 10px', color: T.muted }}>{r.unit || '—'}</td>
                          <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="warning" mono>{r.count}</Pill></td>
                          <td style={{ padding: '5px 10px', textAlign: 'right', color: T.text, fontWeight: 700 }}>{r.qty.toLocaleString()}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </SubCard>

              <SubCard title={`Store-to-Store Flow (${analytics.flowRows.length})`} accent={T.soft} right={
                <>
                  <button onClick={() => exportFlow('csv')} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>CSV</button>
                  <button onClick={() => exportFlow('xlsx')} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>XLSX</button>
                </>
              }>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                  <thead>
                    <tr>{['From','→','To','Transfers','Total Qty'].map((h,i) => (
                      <th key={i} style={{ position:'sticky', top:0, background: T.card2, padding:'7px 10px', textAlign: i>=3 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
                    ))}</tr>
                  </thead>
                  <tbody>
                    {analytics.flowRows.slice(0, 200).map((r, idx) => {
                      const rowBg = idx % 2 ? T.surface : 'transparent';
                      return (
                        <tr key={`${r.from}->${r.to}`} style={{ background: rowBg }}>
                          <td style={{ padding: '5px 10px', color: T.text, fontWeight: 600 }}>{r.from}</td>
                          <td style={{ padding: '5px 10px', color: T.accent }}>→</td>
                          <td style={{ padding: '5px 10px', color: T.text, fontWeight: 600 }}>{r.to}</td>
                          <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="warning" mono>{r.count}</Pill></td>
                          <td style={{ padding: '5px 10px', textAlign: 'right', color: T.text, fontWeight: 700 }}>{r.qty.toLocaleString()}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </SubCard>
            </>
          )}

          {/* Store summary */}
          <SubCard title="By Store" accent={T.amber}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
              <thead>
                <tr>{['Store','Total','Out','In','Posted'].map((h,i) => (
                  <th key={i} style={{ position:'sticky', top:0, background: T.card2, padding:'7px 10px', textAlign: i>=1 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
                ))}</tr>
              </thead>
              <tbody>
                {analytics.storeRows.map((r, idx) => (
                  <tr key={r.label} style={{ background: idx % 2 ? T.surface : 'transparent' }}>
                    <td style={{ padding: '5px 10px', color: T.text, fontWeight: 600 }}>{r.label}</td>
                    <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="accent" mono>{r.total}</Pill></td>
                    <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="warning" mono>{r.out}</Pill></td>
                    <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="info" mono>{r.in}</Pill></td>
                    <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="success" mono>{r.posted}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </SubCard>
        </>
      )}

      {/* Detail modal */}
      {selectedTrid != null && (
        <div onMouseDown={e => { if (e.target === e.currentTarget) { setSelectedTrid(null); setDetailData(null); } }}
          style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '32px' }}
        >
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: '14px', width: '92vw', maxWidth: '900px', maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ padding: '14px 18px', borderBottom: SM_BORDER, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div>
                <div style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>Transfer #{selectedTrid}</div>
                {detailData && (
                  <div style={{ color: T.muted, fontSize: '0.78rem', marginTop: '2px' }}>
                    <span style={{ color: T.amber }}>{detailData.from_store_code} {detailData.from_store_name}</span>
                    <span style={{ margin: '0 6px', color: T.accent }}>→</span>
                    <span style={{ color: T.soft }}>{detailData.to_store_code} {detailData.to_store_name}</span>
                  </div>
                )}
              </div>
              <button onClick={() => { setSelectedTrid(null); setDetailData(null); }} {...HOVER_BTN}
                style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>
                Close
              </button>
            </div>

            <div style={{ overflow: 'auto', padding: '14px' }}>
              {detailLoading && <div style={{ color: T.muted, padding: '20px', textAlign: 'center' }}>Loading…</div>}
              {detailData && (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                  <thead>
                    <tr>{['Item','SKU','Unit','Qty'].map((h,i) => (
                      <th key={i} style={{ background: T.card2, padding: '7px 10px', textAlign: i===3 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
                    ))}</tr>
                  </thead>
                  <tbody>
                    {(detailData.items || []).map((it, idx) => (
                      <tr key={idx} style={{ background: idx % 2 ? T.surface : 'transparent' }}>
                        <td style={{ padding: '5px 10px', color: T.text, fontWeight: 600 }}>{it.name || `#${it.item_id}`}</td>
                        <td style={{ padding: '5px 10px', color: T.dim, fontFamily: 'monospace' }}>{it.sku || '—'}</td>
                        <td style={{ padding: '5px 10px', color: T.muted }}>{it.unit || '—'}</td>
                        <td style={{ padding: '5px 10px', textAlign: 'right', color: T.text, fontWeight: 700 }}>{Number(it.qty).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div onClick={() => setToast(null)}
          style={{
            position: 'fixed', bottom: '24px', right: '24px', zIndex: 11000,
            background: T.card2,
            border: `1px solid ${toast.kind === 'error' ? T.roseBorder : T.borderHi}`,
            borderLeft: `4px solid ${toast.kind === 'error' ? T.rose : toast.kind === 'warn' ? T.amber : T.green}`,
            borderRadius: '10px', padding: '12px 16px', minWidth: '280px', maxWidth: '420px',
            boxShadow: '0 12px 36px rgba(0,0,0,0.6)', cursor: 'pointer',
          }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{
              width: '20px', height: '20px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: toast.kind === 'error' ? T.roseSubtle : toast.kind === 'warn' ? T.amberSubtle : T.greenSubtle,
              color: toast.kind === 'error' ? T.rose : toast.kind === 'warn' ? T.amber : T.green, fontWeight: 700, fontSize: '0.85rem',
            }}>{toast.kind === 'error' ? '✗' : toast.kind === 'warn' ? '!' : '✓'}</span>
            <span style={{ color: T.text, fontWeight: 700, fontSize: '0.88rem' }}>{toast.title}</span>
          </div>
          {toast.detail && <div style={{ color: T.muted, fontSize: '0.76rem', paddingLeft: '28px', marginTop: '2px' }}>{toast.detail}</div>}
        </div>
      )}
    </div>
  );
}

function SegPick({ label, value, setValue, options }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
      <span style={{ color: T.muted, fontSize: '0.72rem' }}>{label}:</span>
      <div style={{ display: 'flex', gap: '2px', background: T.surface, padding: '2px', borderRadius: '6px', border: SM_BORDER }}>
        {options.map(([k, l]) => (
          <button key={k} onClick={() => setValue(k)} {...HOVER_BTN}
            style={{ ...SM_BTN, padding: '3px 8px', fontSize: '0.72rem',
              background: value === k ? T.accent : 'transparent',
              color: value === k ? '#05181A' : T.muted }}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

function StatCard({ label, value, sub, tone = 'neutral', icon }) {
  const tones = {
    neutral: { bar: T.dim,    accent: T.text,  glow: 'transparent' },
    accent:  { bar: T.accent, accent: T.accent, glow: T.glow },
    success: { bar: T.green,  accent: T.green, glow: T.greenSubtle },
    warning: { bar: T.amber,  accent: T.amber, glow: T.amberSubtle },
    info:    { bar: T.soft,   accent: T.soft,  glow: T.hover },
  };
  const t = tones[tone] || tones.neutral;
  return (
    <div style={{ background: T.card, border: SM_BORDER, borderRadius: '10px', padding: '11px 14px', position: 'relative', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '3px', background: t.bar }} />
      <div style={{ position: 'absolute', right: '-30px', top: '-30px', width: '90px', height: '90px', borderRadius: '50%', background: t.glow, pointerEvents: 'none' }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', position: 'relative' }}>
        <span style={{ color: T.muted, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.07em', fontWeight: 700 }}>{label}</span>
        {icon && <span style={{ color: t.accent, fontSize: '0.85rem' }}>{icon}</span>}
      </div>
      <div style={{ color: t.accent, fontWeight: 700, fontSize: '1.4rem', marginTop: '4px', lineHeight: 1.1, position: 'relative' }}>{value}</div>
      {sub && <div style={{ color: T.muted, fontSize: '0.72rem', marginTop: '2px', position: 'relative' }}>{sub}</div>}
    </div>
  );
}

function Pill({ children, tone = 'neutral', mono = false }) {
  const palette = ({
    neutral: { bg: T.card2, fg: T.text, br: T.border },
    accent:  { bg: T.glow,  fg: T.accent, br: T.accent },
    info:    { bg: T.hover, fg: T.soft,   br: T.soft },
    success: { bg: T.greenSubtle, fg: T.green, br: T.green },
    warning: { bg: T.amberSubtle, fg: T.amber, br: T.amber },
    danger:  { bg: T.roseSubtle, fg: T.rose, br: T.rose },
    muted:   { bg: T.card2, fg: T.muted, br: T.border },
  })[tone] || { bg: T.card2, fg: T.text, br: T.border };
  return (
    <span style={{
      display: 'inline-flex', padding: '2px 8px', borderRadius: '999px', fontSize: '0.72rem',
      fontWeight: 600, fontFamily: mono ? 'monospace' : 'inherit',
      background: palette.bg, color: palette.fg, border: `0.5px solid ${palette.br}`,
      whiteSpace: 'nowrap',
    }}>{children}</span>
  );
}

function SubCard({ title, accent, right, children }) {
  return (
    <div style={{ background: T.card, border: SM_BORDER, borderRadius: '12px', overflow: 'hidden' }}>
      <div style={{ padding: '10px 14px', borderBottom: SM_BORDER, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', background: `linear-gradient(180deg, ${accent}10 0%, transparent 100%)`, borderLeft: `3px solid ${accent || T.accent}` }}>
        <span style={{ color: T.text, fontWeight: 700, fontSize: '0.9rem' }}>{title}</span>
        {right && <div style={{ display: 'flex', gap: '6px' }}>{right}</div>}
      </div>
      <div style={{ maxHeight: '50vh', overflow: 'auto' }}>{children}</div>
    </div>
  );
}
