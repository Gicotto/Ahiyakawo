import React, { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { T } from '../constants/theme';
import { SM_BORDER, SM_INPUT_BG, SM_BTN, SM_LABEL, HOVER_BTN } from '../constants/storeManagerStyles';
import { PauseDatePicker } from './PauseDatePicker';

const ALL_TIME_SD = '1/1/2000';

function isoToMDY(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${parseInt(m, 10)}/${parseInt(d, 10)}/${y}`;
}

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toMDY(iso) { return isoToMDY(iso); }

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
}

function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function rowsToCsv(headers, rows) {
  const head = headers.map(csvEscape).join(',');
  const body = rows.map(r => r.map(csvEscape).join(',')).join('\n');
  return `${head}\n${body}\n`;
}

// Format a single store's fundraisers + reports into a flat array of arrays for CSV/XLSX
function buildStoreSheet(storeKey, storeLabel, fundraisers, reports) {
  const headers = [
    'Store Key', 'Store', 'Fundraiser ID', 'Fundraiser Name', 'Code',
    'Start', 'End', 'Active', 'Open', 'Transaction Store Info',
    'Transaction No', 'Order Total', 'Items Minus Discount', 'Fund Amount',
  ];
  const rows = [];
  const reportMap = new Map((reports || []).map(r => [r.id, r]));

  for (const f of fundraisers || []) {
    const r = reportMap.get(f.id);
    const txns = r && r.report?.reports?.[0]?.data;
    if (!txns || txns.length === 0) {
      rows.push([
        storeKey, storeLabel, f.id, f.name, f.code,
        f.start || '', f.end || '', f.is_active ?? '', f.is_open ?? '',
        '', '', '', '', '',
      ]);
    } else {
      for (const t of txns) {
        rows.push([
          storeKey, storeLabel, f.id, f.name, f.code,
          f.start || '', f.end || '', f.is_active ?? '', f.is_open ?? '',
          t.c1 ?? '', t.c2 ?? '', t.c3 ?? '', t.c4 ?? '', t.c5 ?? '',
        ]);
      }
    }
  }
  return { headers, rows };
}

export function FundraisersTab({ currentStore, stores = [], log, isAuthError, onAuthRetry }) {
  const [fundraisers, setFundraisers] = useState([]);
  const [loading, setLoading]         = useState(false);
  const [error, setError]             = useState(null);

  const [allTime, setAllTime]   = useState(true);
  const [sdIso, setSdIso]       = useState(`${new Date().getFullYear()}-01-01`);
  const [edIso, setEdIso]       = useState(todayIso());

  const [selected, setSelected]       = useState(null); // fundraiser entry
  const [modalConfig, setModalConfig] = useState(null);
  const [modalReport, setModalReport] = useState(null);
  const [modalLoading, setModalLoading] = useState(false);
  const [modalError, setModalError]   = useState(null);

  const [downloading, setDownloading] = useState(false);
  const [toast, setToast]             = useState(null); // { kind, title, detail }
  const toastTimer                    = useRef(null);

  const showToast = useCallback((kind, title, detail = '') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ kind, title, detail });
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  // Bulk
  const [bulkOpen, setBulkOpen]       = useState(false);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ completed: 0, total: 0, last: '' });
  const [bulkMode, setBulkMode]       = useState('combined'); // 'combined' | 'separate'
  const [bulkFormat, setBulkFormat]   = useState('xlsx');     // 'xlsx' | 'csv'

  const styles = {
    input:  { background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '7px 10px', fontSize: '0.82rem', outline: 'none', boxSizing: 'border-box' },
    btn:    { ...SM_BTN, background: T.glow, color: T.accent, border: `0.5px solid ${T.accent}` },
    btnAlt: { ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER },
  };

  const sdForApi = allTime ? ALL_TIME_SD : toMDY(sdIso);
  const edForApi = allTime ? toMDY(todayIso()) : toMDY(edIso);

  // True time-range filter: a fundraiser is in range when its active window
  // [start,end] overlaps [sdIso,edIso]. (Report rows have no per-order dates, but
  // every order falls within the fundraiser's own window.) ISO dates compare as strings.
  const inRange = (f) => {
    if (allTime) return true;
    const fs = (f.start || '').slice(0, 10);
    const fe = (f.end || '').slice(0, 10);
    return (fe ? fe >= sdIso : true) && (fs ? fs <= edIso : true);
  };
  const visibleFundraisers = (fundraisers || []).filter(inRange);

  // Refs for unstable callbacks so loadFundraisers can stay referentially stable.
  const logRef        = useRef(log);
  const isAuthErrRef  = useRef(isAuthError);
  const authRetryRef  = useRef(onAuthRetry);
  useEffect(() => { logRef.current = log; });
  useEffect(() => { isAuthErrRef.current = isAuthError; });
  useEffect(() => { authRetryRef.current = onAuthRetry; });

  const storeKey  = currentStore?.store_key || null;
  const storeName = currentStore?.store_name || '';

  const loadFundraisers = useCallback(async () => {
    if (!storeKey) return;
    setLoading(true); setError(null);
    try {
      let list = await invoke('pos_get_fundraisers', { storeKey });
      setFundraisers(list);
      logRef.current?.(`Loaded ${list.length} fundraiser(s) for ${storeName}`, 'success');
    } catch (e) {
      const msg = String(e);
      if (isAuthErrRef.current?.(msg) && authRetryRef.current) {
        logRef.current?.('Session expired loading fundraisers — refreshing…', 'warn');
        await authRetryRef.current();
        try {
          const list = await invoke('pos_get_fundraisers', { storeKey });
          setFundraisers(list);
          return;
        } catch (e2) { setError(String(e2)); logRef.current?.(`Fundraisers load failed: ${e2}`, 'error'); }
      } else {
        setError(msg);
        logRef.current?.(`Fundraisers load failed: ${msg}`, 'error');
      }
    } finally { setLoading(false); }
  }, [storeKey, storeName]);

  useEffect(() => { loadFundraisers(); }, [loadFundraisers]);

  // Open modal: fetch config + report side-by-side
  const openModal = async (f) => {
    setSelected(f);
    setModalConfig(null); setModalReport(null);
    setModalError(null); setModalLoading(true);
    try {
      const [cfg, rep] = await Promise.all([
        invoke('pos_get_fundraiser_config', { storeKey: currentStore.store_key, fundraiserId: f.id }),
        invoke('pos_get_fundraiser_report', { storeKey: currentStore.store_key, fundraiserId: f.id, sd: sdForApi, ed: edForApi }),
      ]);
      setModalConfig(cfg); setModalReport(rep);
    } catch (e) { setModalError(String(e)); log?.(`Fundraiser detail failed: ${e}`, 'error'); }
    finally { setModalLoading(false); }
  };

  const closeModal = () => { setSelected(null); setModalConfig(null); setModalReport(null); setModalError(null); };

  // Build report data array for current store (per-fundraiser)
  const fetchCurrentStoreReports = async () => {
    const reports = [];
    for (const f of visibleFundraisers) {
      try {
        const rep = await invoke('pos_get_fundraiser_report', {
          storeKey: currentStore.store_key, fundraiserId: f.id, sd: sdForApi, ed: edForApi,
        });
        reports.push({ id: f.id, name: f.name, report: rep });
      } catch (e) { reports.push({ id: f.id, name: f.name, error: String(e) }); }
    }
    return reports;
  };

  const downloadCurrent = async (format) => {
    if (!currentStore?.store_key || visibleFundraisers.length === 0) return;
    setDownloading(true);
    try {
      log?.(`Building ${format.toUpperCase()} for ${currentStore.store_name}…`);
      const reports = await fetchCurrentStoreReports();
      const label = `${currentStore.store_name || currentStore.pos_store_number || currentStore.store_key}${currentStore.city ? ` ${currentStore.city}` : ''}`;
      const { headers, rows } = buildStoreSheet(currentStore.store_key, label, visibleFundraisers, reports);

      const base = `fundraisers_${currentStore.pos_store_number || currentStore.store_key}_${todayIso()}`;
      if (format === 'csv') {
        const csv = rowsToCsv(headers, rows);
        downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${base}.csv`);
      } else {
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
        XLSX.utils.book_append_sheet(wb, ws, 'Fundraisers');
        const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        downloadBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${base}.xlsx`);
      }
      log?.(`Exported ${base}.${format}`, 'success');
      showToast('success', 'Download complete', `${base}.${format} · ${visibleFundraisers.length} fundraiser(s)`);
    } catch (e) {
      log?.(`Export failed: ${e}`, 'error');
      showToast('error', 'Download failed', String(e));
    }
    finally { setDownloading(false); }
  };

  // Bulk: subscribe to progress events while running
  useEffect(() => {
    if (!bulkRunning) return;
    const un = listen('fundraiser-bulk-progress', (ev) => {
      const p = ev.payload || {};
      setBulkProgress({ completed: p.completed, total: p.total, last: `${p.store_label}: ${p.message}` });
      logRef.current?.(
        `[${p.completed}/${p.total}] ${p.store_label} (${p.store_key}): ${p.message}`,
        p.success ? 'info' : 'error',
      );
    });
    return () => { un.then(fn => fn && fn()); };
  }, [bulkRunning]);

  const runBulk = async () => {
    if (bulkRunning) return;
    const list = (stores || []).filter(s => s.store_key).map(s => ({
      store_key: s.store_key,
      label: `${s.store_name || s.pos_store_number || s.store_key}${s.city ? ` ${s.city}` : ''}`.trim(),
    }));
    if (list.length === 0) { log?.('No stores with store_key — load UWU store list first', 'warn'); return; }

    setBulkRunning(true);
    setBulkProgress({ completed: 0, total: list.length, last: '' });
    log?.(`Bulk fundraiser fetch: ${list.length} stores…`);

    try {
      const result = await invoke('pos_bulk_fundraisers', { stores: list, sd: sdForApi, ed: edForApi });
      // result: { storeKey: { store_key, label, fundraisers, reports, error } }
      const entries = Object.values(result);

      if (bulkFormat === 'csv' && bulkMode === 'combined') {
        const allRows = [];
        let headers = null;
        for (const e of entries) {
          if (e.error) continue;
          const sheet = buildStoreSheet(e.store_key, e.label, e.fundraisers, e.reports);
          if (!headers) headers = sheet.headers;
          allRows.push(...sheet.rows);
        }
        const csv = rowsToCsv(headers || [], allRows);
        downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `fundraisers_all_${todayIso()}.csv`);
      }
      else if (bulkFormat === 'xlsx' && bulkMode === 'combined') {
        const allRows = [];
        let headers = null;
        for (const e of entries) {
          if (e.error) continue;
          const sheet = buildStoreSheet(e.store_key, e.label, e.fundraisers, e.reports);
          if (!headers) headers = sheet.headers;
          allRows.push(...sheet.rows);
        }
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet([headers || [], ...allRows]);
        XLSX.utils.book_append_sheet(wb, ws, 'Fundraisers');
        const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        downloadBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `fundraisers_all_${todayIso()}.xlsx`);
      }
      else { // separate → zip
        const zip = new JSZip();
        for (const e of entries) {
          if (e.error) continue;
          const sheet = buildStoreSheet(e.store_key, e.label, e.fundraisers, e.reports);
          const baseName = e.label.replace(/[^A-Za-z0-9_\-]+/g, '_');
          if (bulkFormat === 'csv') {
            zip.file(`${baseName}.csv`, rowsToCsv(sheet.headers, sheet.rows));
          } else {
            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet([sheet.headers, ...sheet.rows]);
            XLSX.utils.book_append_sheet(wb, ws, 'Fundraisers');
            const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
            zip.file(`${baseName}.xlsx`, buf);
          }
        }
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        downloadBlob(zipBlob, `fundraisers_all_${todayIso()}.zip`);
      }

      const errCount = entries.filter(x => x.error).length;
      log?.(`Bulk export complete: ${entries.length} stores`, errCount ? 'warn' : 'success');
      showToast(
        errCount ? 'warn' : 'success',
        'Bulk download complete',
        `${entries.length - errCount} succeeded${errCount ? ` · ${errCount} failed` : ''}`,
      );
    } catch (e) {
      log?.(`Bulk export failed: ${e}`, 'error');
      showToast('error', 'Bulk download failed', String(e));
    }
    finally { setBulkRunning(false); setBulkOpen(false); }
  };

  if (!currentStore?.store_key) {
    return <div style={{ color: T.muted, fontSize: '0.85rem' }}>No store selected.</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>

      {/* Header / controls */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '12px' }}>
        <div>
          <label style={SM_LABEL}>Report Range</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', color: T.text, cursor: 'pointer' }}>
              <input type="checkbox" checked={allTime} onChange={e => setAllTime(e.target.checked)} />
              All time
            </label>
            <div style={{ opacity: allTime ? 0.4 : 1, pointerEvents: allTime ? 'none' : 'auto', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <PauseDatePicker value={sdIso} onChange={setSdIso} />
              <span style={{ color: T.muted }}>→</span>
              <PauseDatePicker value={edIso} onChange={setEdIso} />
            </div>
          </div>
        </div>

        <button onClick={loadFundraisers} disabled={loading} {...HOVER_BTN} style={styles.btnAlt}>
          {loading ? 'Loading…' : 'Refresh List'}
        </button>

        <div style={{ display: 'flex', gap: '6px', marginLeft: 'auto' }}>
          <button disabled={downloading || visibleFundraisers.length === 0} onClick={() => downloadCurrent('csv')} {...HOVER_BTN} style={styles.btnAlt}>
            {downloading ? 'Working…' : 'Download CSV'}
          </button>
          <button disabled={downloading || visibleFundraisers.length === 0} onClick={() => downloadCurrent('xlsx')} {...HOVER_BTN} style={styles.btnAlt}>
            {downloading ? 'Working…' : 'Download XLSX'}
          </button>
          <button onClick={() => setBulkOpen(true)} {...HOVER_BTN} style={styles.btn}>
            Bulk: All Stores
          </button>
        </div>
      </div>

      {error && (
        <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '7px', padding: '10px 12px', color: T.rose, fontSize: '0.82rem' }}>
          {error}
        </div>
      )}

      {/* List */}
      {!loading && fundraisers.length === 0 && !error && (
        <div style={{ color: T.muted, fontSize: '0.85rem', padding: '12px' }}>No fundraisers for this store.</div>
      )}
      {!loading && fundraisers.length > 0 && visibleFundraisers.length === 0 && !error && (
        <div style={{ color: T.muted, fontSize: '0.85rem', padding: '12px' }}>
          None of this store's {fundraisers.length} fundraiser(s) fall within {sdIso} → {edIso}. Adjust the range or use “All time”.
        </div>
      )}

      {visibleFundraisers.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '8px' }}>
          {!allTime && (
            <div style={{ gridColumn: '1 / -1', fontSize: '0.74rem', color: T.muted }}>
              Showing {visibleFundraisers.length} of {fundraisers.length} fundraiser(s) active in {sdIso} → {edIso}
            </div>
          )}
          {visibleFundraisers.map(f => (
            <div
              key={f.id}
              onClick={() => openModal(f)}
              style={{
                background: T.card, border: SM_BORDER, borderRadius: '8px',
                padding: '10px 12px', cursor: 'pointer',
                transition: 'border-color 0.1s, transform 0.1s',
              }}
              onMouseEnter={e => { e.currentTarget.style.borderColor = T.borderHi; }}
              onMouseLeave={e => { e.currentTarget.style.borderColor = ''; }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '6px' }}>
                <span style={{ color: T.text, fontWeight: 700, fontSize: '0.88rem' }}>{f.name}</span>
                <span style={{ color: T.dim, fontSize: '0.72rem' }}>#{f.id}</span>
              </div>
              {f.code && <div style={{ color: T.muted, fontSize: '0.76rem', marginTop: '2px' }}>{f.code}</div>}
              <div style={{ display: 'flex', gap: '8px', marginTop: '6px', fontSize: '0.74rem', color: T.muted }}>
                <span>{(f.start || '').slice(0, 10)} → {(f.end || '').slice(0, 10)}</span>
                {f.is_active ? <span style={{ color: T.green }}>Active</span> : <span style={{ color: T.dim }}>Inactive</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Detail modal — side-by-side */}
      {selected && (
        <div
          onMouseDown={(e) => { if (e.target === e.currentTarget) closeModal(); }}
          style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '32px' }}
        >
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: '14px', width: '92vw', maxWidth: '1200px', maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ padding: '14px 18px', borderBottom: SM_BORDER, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div>
                <div style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>{selected.name}</div>
                <div style={{ color: T.muted, fontSize: '0.76rem' }}>#{selected.id} · {selected.code || '—'}</div>
              </div>
              <button onClick={closeModal} {...HOVER_BTN} style={styles.btnAlt}>Close</button>
            </div>

            {modalLoading && <div style={{ padding: '24px', color: T.muted }}>Loading…</div>}
            {modalError && <div style={{ padding: '24px', color: T.rose }}>{modalError}</div>}

            {!modalLoading && !modalError && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', padding: '14px', overflow: 'hidden', flex: 1, minHeight: 0 }}>
                {/* Config */}
                <div style={{ background: T.card, border: SM_BORDER, borderRadius: '10px', padding: '12px', overflow: 'auto' }}>
                  <div style={{ fontWeight: 700, color: T.text, marginBottom: '8px' }}>Configuration</div>
                  {modalConfig?.FUN ? (
                    <ConfigView fun={modalConfig.FUN} icat={modalConfig.ICAT || []} lvl={modalConfig.LVL || []} />
                  ) : <div style={{ color: T.muted, fontSize: '0.82rem' }}>No config data.</div>}
                </div>
                {/* Report */}
                <div style={{ background: T.card, border: SM_BORDER, borderRadius: '10px', padding: '12px', overflow: 'auto' }}>
                  <div style={{ fontWeight: 700, color: T.text, marginBottom: '8px' }}>
                    Transactions
                    <span style={{ color: T.muted, fontWeight: 400, marginLeft: '8px', fontSize: '0.76rem' }}>
                      {allTime ? 'All time' : `${sdIso} → ${edIso}`}
                    </span>
                  </div>
                  <ReportView report={modalReport} />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Bulk modal */}
      {bulkOpen && (
        <div
          onMouseDown={(e) => { if (e.target === e.currentTarget && !bulkRunning) setBulkOpen(false); }}
          style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: '14px', width: '460px', maxWidth: '92vw', padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>Bulk Fundraiser Export</div>
            <div style={{ color: T.muted, fontSize: '0.82rem' }}>
              Fetches fundraisers + detail report for every UWU store. Runs 8 stores in parallel.
            </div>

            <div style={{ display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
              <div>
                <div style={SM_LABEL}>Output</div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {['combined', 'separate'].map(m => (
                    <button key={m} onClick={() => setBulkMode(m)} {...HOVER_BTN}
                      style={{ ...SM_BTN, background: bulkMode === m ? T.accent : T.card2, color: bulkMode === m ? '#05181A' : T.muted }}>
                      {m === 'combined' ? 'One file' : 'Zip (per store)'}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div style={SM_LABEL}>Format</div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {['xlsx', 'csv'].map(f => (
                    <button key={f} onClick={() => setBulkFormat(f)} {...HOVER_BTN}
                      style={{ ...SM_BTN, background: bulkFormat === f ? T.accent : T.card2, color: bulkFormat === f ? '#05181A' : T.muted }}>
                      {f.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Report range — applies to this export (defaults to the tab's range). */}
            <div>
              <div style={SM_LABEL}>Report Range</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', color: T.text, cursor: 'pointer' }}>
                  <input type="checkbox" checked={allTime} disabled={bulkRunning} onChange={e => setAllTime(e.target.checked)} />
                  All time
                </label>
                <div style={{ opacity: allTime ? 0.4 : 1, pointerEvents: allTime || bulkRunning ? 'none' : 'auto', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <PauseDatePicker value={sdIso} onChange={setSdIso} />
                  <span style={{ color: T.muted }}>→</span>
                  <PauseDatePicker value={edIso} onChange={setEdIso} />
                </div>
              </div>
              <div style={{ fontSize: '0.74rem', color: T.dim, marginTop: '4px' }}>
                Export covers: {allTime ? 'All time' : `${sdForApi} → ${edForApi}`}
              </div>
            </div>

            {bulkRunning && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ fontSize: '0.78rem', color: T.muted, display: 'flex', justifyContent: 'space-between' }}>
                  <span>{bulkProgress.completed} / {bulkProgress.total}</span>
                  <span>{bulkProgress.total > 0 ? Math.round((bulkProgress.completed / bulkProgress.total) * 100) : 0}%</span>
                </div>
                <div style={{ height: '6px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: bulkProgress.total > 0 ? `${(bulkProgress.completed / bulkProgress.total) * 100}%` : '0%', background: `linear-gradient(90deg, ${T.accent}, ${T.soft})`, transition: 'width 0.3s' }} />
                </div>
                <div style={{ fontSize: '0.74rem', color: T.dim }}>{bulkProgress.last}</div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button onClick={() => setBulkOpen(false)} disabled={bulkRunning} {...HOVER_BTN} style={styles.btnAlt}>
                {bulkRunning ? 'Working…' : 'Cancel'}
              </button>
              <button onClick={runBulk} disabled={bulkRunning} {...HOVER_BTN} style={styles.btn}>
                {bulkRunning ? 'Fetching…' : 'Run'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          onClick={() => setToast(null)}
          style={{
            position: 'fixed', bottom: '24px', right: '24px', zIndex: 11000,
            background: T.card2,
            border: `1px solid ${toast.kind === 'error' ? T.roseBorder : toast.kind === 'warn' ? T.borderHi : T.borderHi}`,
            borderLeft: `4px solid ${toast.kind === 'error' ? T.rose : toast.kind === 'warn' ? T.amber : T.green}`,
            borderRadius: '10px', padding: '12px 16px', minWidth: '280px', maxWidth: '420px',
            boxShadow: '0 12px 36px rgba(0,0,0,0.6)',
            display: 'flex', flexDirection: 'column', gap: '4px', cursor: 'pointer',
            animation: 'fundraiserToastIn 0.2s ease-out',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{
              width: '20px', height: '20px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem',
              background: toast.kind === 'error' ? T.roseSubtle : toast.kind === 'warn' ? T.amberSubtle : T.greenSubtle,
              color: toast.kind === 'error' ? T.rose : toast.kind === 'warn' ? T.amber : T.green,
              fontWeight: 700,
            }}>
              {toast.kind === 'error' ? '✗' : toast.kind === 'warn' ? '!' : '✓'}
            </span>
            <span style={{ color: T.text, fontWeight: 700, fontSize: '0.88rem' }}>{toast.title}</span>
          </div>
          {toast.detail && (
            <div style={{ color: T.muted, fontSize: '0.76rem', paddingLeft: '28px', wordBreak: 'break-word' }}>{toast.detail}</div>
          )}
        </div>
      )}
    </div>
  );
}

function ConfigView({ fun, icat, lvl }) {
  const lvlName = lvl.find(l => l.LVLID === fun.LVLID)?.LVLNAM || `Level ${fun.LVLID}`;
  const catNames = (fun.SICAT || [])
    .map(s => icat.find(c => c.ICID === s.ICID)?.CNAM)
    .filter(Boolean);
  return (
    <div style={{ fontSize: '0.82rem', color: T.text, display: 'flex', flexDirection: 'column', gap: '6px' }}>
      <Row k="Name"        v={fun.NAME} />
      <Row k="Code"        v={fun.CODE} />
      <Row k="Level"       v={lvlName} />
      <Row k="Reimbursement %" v={fun.REIM} />
      <Row k="Start"       v={(fun.SDT || '').slice(0, 10)} />
      <Row k="End"         v={(fun.EDT || '').slice(0, 10)} />
      <Row k="Open"        v={String(fun.IOPN)} />
      <Row k="Active"      v={String(fun.ICA)} />
      <Row k="Online Order"      v={String(fun.IOO)} />
      <Row k="Franchise Cust Fund" v={String(fun.IFCF)} />
      <Row k="Store Cust Fund"     v={String(fun.ISCF)} />
      {fun.COM && <Row k="Comment" v={fun.COM} />}
      {catNames.length > 0 && (
        <div>
          <div style={{ color: T.muted, fontSize: '0.74rem', marginBottom: '3px' }}>Item Categories</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
            {catNames.map(n => (
              <span key={n} style={{ background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '5px', padding: '2px 7px', fontSize: '0.72rem', color: T.text }}>{n}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ k, v }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: '8px' }}>
      <span style={{ color: T.muted, fontSize: '0.76rem' }}>{k}</span>
      <span style={{ color: T.text, fontSize: '0.82rem', wordBreak: 'break-word' }}>{v || '—'}</span>
    </div>
  );
}

function ReportView({ report }) {
  const r = report?.reports?.[0];
  if (!r) return <div style={{ color: T.muted, fontSize: '0.82rem' }}>No report.</div>;
  const headers = (r.headers?.[0] || []).map(h => h.hText);
  const rows = r.data || [];
  if (rows.length === 0) return <div style={{ color: T.muted, fontSize: '0.82rem' }}>No transactions for this range.</div>;
  return (
    <div style={{ overflow: 'auto', maxHeight: '60vh' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
        <thead>
          <tr>
            {headers.map((h, i) => (
              <th key={i} style={{ textAlign: 'left', padding: '6px 8px', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 600, position: 'sticky', top: 0, background: T.card }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, ri) => (
            <tr key={ri}>
              {Object.values(row).map((v, ci) => (
                <td key={ci} style={{ padding: '5px 8px', borderBottom: `0.5px solid ${T.border}`, color: T.text }}>
                  {typeof v === 'number' && ci >= 2 ? v.toFixed(2) : String(v ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
