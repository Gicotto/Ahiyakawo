import React, { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import * as XLSX from 'xlsx';
import { T } from '../constants/theme';
import { SM_BORDER, SM_INPUT_BG, SM_BTN, SM_LABEL, HOVER_BTN } from '../constants/storeManagerStyles';
import { PauseDatePicker } from './PauseDatePicker';

const SUB_TABS = [
  ['active',    'Active Coupons'],
  ['usage',     'Order Coupon Usage'],
  ['audit',     'Discount Audit (multi)'],
  ['analysis',  'Discount Analysis'],
  ['employee',  'Employee'],
  ['late',      'Late Coupons'],
  ['manager',   'Manager'],
  ['single',    'Single Use'],
];

// RID map — derived from coupon.har
const REPORT_RIDS = {
  analysis: 150094,
  employee: 150095,
  late:     150024,
  manager:  150062,
  single:   150113,
};

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function toMDY(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${parseInt(m, 10)}/${parseInt(d, 10)}/${y}`;
}
function isWithin(now, start, end) {
  if (!start && !end) return true;
  const s = start ? new Date(start) : null;
  const e = end   ? new Date(end)   : null;
  if (s && now < s) return false;
  if (e && now > e) return false;
  return true;
}
function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
}

export function CouponsTab({ currentStore, stores = [], log }) {
  const [activeSub, setActiveSub] = useState('active');
  const storeKey = currentStore?.store_key || null;

  // Active coupons cache
  const [data, setData]           = useState(null);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState(null);
  const [search, setSearch]       = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [filterCategory, setFilterCategory] = useState('');

  // Reports
  const [sdIso, setSdIso] = useState(todayIso());
  const [edIso, setEdIso] = useState(todayIso());
  const [reports, setReports] = useState({}); // { activeSub: { name, headers, rows, error } }
  const [reportLoading, setReportLoading] = useState(false);

  // Toast
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const showToast = useCallback((kind, title, detail = '') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ kind, title, detail });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  // refs for stable callbacks
  const logRef = useRef(log);
  useEffect(() => { logRef.current = log; });

  const loadCoupons = useCallback(async () => {
    if (!storeKey) return;
    setLoadingData(true); setDataError(null);
    try {
      const r = await invoke('pos_get_coupons', { storeKey });
      setData(r);
      logRef.current?.(`Loaded ${r.coupons.length} coupon(s) / ${r.codes.length} code(s)`, 'success');
    } catch (e) {
      setDataError(String(e));
      logRef.current?.(`Coupons load failed: ${e}`, 'error');
    } finally { setLoadingData(false); }
  }, [storeKey]);

  useEffect(() => { loadCoupons(); }, [loadCoupons]);

  const runReport = useCallback(async (subKey) => {
    if (!storeKey || subKey === 'active') return;
    const rid = REPORT_RIDS[subKey];
    if (!rid) return;
    setReportLoading(true);
    try {
      const inner = await invoke('pos_get_discount_report', {
        storeKey, rid, sd: toMDY(sdIso), ed: toMDY(edIso),
      });
      const rep = inner?.reports?.[0];
      const headers = (rep?.headers?.[0] || []).map(h => h.hText);
      const rows = rep?.data || [];
      setReports(p => ({ ...p, [subKey]: { name: inner.name, headers, rows } }));
      logRef.current?.(`${inner.name}: ${rows.length} row(s)`, 'success');
    } catch (e) {
      setReports(p => ({ ...p, [subKey]: { error: String(e) } }));
      logRef.current?.(`Report failed: ${e}`, 'error');
    } finally { setReportLoading(false); }
  }, [storeKey, sdIso, edIso]);

  useEffect(() => {
    if (activeSub !== 'active' && !reports[activeSub] && storeKey) runReport(activeSub);
  }, [activeSub, storeKey, reports, runReport]);

  const exportReport = (format) => {
    const r = reports[activeSub];
    if (!r || !r.rows?.length) return;
    const base = `${r.name.replace(/\s+/g, '_')}_${currentStore.store_name || currentStore.store_key}_${todayIso()}`;
    const rowsAsArrays = r.rows.map(row => Object.values(row));
    if (format === 'csv') {
      const csv = [r.headers.map(csvEscape).join(','), ...rowsAsArrays.map(a => a.map(csvEscape).join(','))].join('\n');
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${base}.csv`);
    } else {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([r.headers, ...rowsAsArrays]);
      XLSX.utils.book_append_sheet(wb, ws, 'Report');
      const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      downloadBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${base}.xlsx`);
    }
    showToast('success', 'Export complete', `${base}.${format}`);
  };

  if (!storeKey) {
    return <div style={{ color: T.muted, fontSize: '0.85rem' }}>No store selected.</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>

      {/* Sub-tab bar */}
      <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '10px', border: SM_BORDER, width: 'fit-content', flexWrap: 'wrap' }}>
        {SUB_TABS.map(([k, label]) => (
          <button key={k} onClick={() => setActiveSub(k)} {...HOVER_BTN}
            style={{
              ...SM_BTN, padding: '5px 12px',
              background: activeSub === k ? T.accent : 'transparent',
              color: activeSub === k ? '#05181A' : T.muted,
            }}>
            {label}
          </button>
        ))}
      </div>

      {activeSub === 'active' && (
        <ActiveCoupons
          data={data}
          loading={loadingData}
          error={dataError}
          search={search} setSearch={setSearch}
          showInactive={showInactive} setShowInactive={setShowInactive}
          filterCategory={filterCategory} setFilterCategory={setFilterCategory}
          onRefresh={loadCoupons}
        />
      )}

      {activeSub === 'usage' && (
        <OrderCouponUsage
          storeKey={storeKey}
          currentStore={currentStore}
          coupons={data?.coupons || []}
          showToast={showToast}
          log={logRef}
        />
      )}

      {activeSub === 'audit' && (
        <DiscountAudit
          currentStore={currentStore}
          stores={stores}
          showToast={showToast}
          log={logRef}
        />
      )}

      {activeSub !== 'active' && activeSub !== 'usage' && activeSub !== 'audit' && (
        <ReportSubview
          subKey={activeSub}
          sdIso={sdIso} setSdIso={setSdIso}
          edIso={edIso} setEdIso={setEdIso}
          loading={reportLoading}
          report={reports[activeSub]}
          onRun={() => runReport(activeSub)}
          onExport={exportReport}
        />
      )}

      {toast && (
        <div onClick={() => setToast(null)}
          style={{
            position: 'fixed', bottom: '24px', right: '24px', zIndex: 11000,
            background: T.card2,
            border: `1px solid ${toast.kind === 'error' ? T.roseBorder : T.borderHi}`,
            borderLeft: `4px solid ${toast.kind === 'error' ? T.rose : T.green}`,
            borderRadius: '10px', padding: '12px 16px', minWidth: '280px', maxWidth: '420px',
            boxShadow: '0 12px 36px rgba(0,0,0,0.6)', cursor: 'pointer',
          }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{
              width: '20px', height: '20px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: toast.kind === 'error' ? T.roseSubtle : T.greenSubtle,
              color: toast.kind === 'error' ? T.rose : T.green, fontWeight: 700, fontSize: '0.85rem',
            }}>{toast.kind === 'error' ? '✗' : '✓'}</span>
            <span style={{ color: T.text, fontWeight: 700, fontSize: '0.88rem' }}>{toast.title}</span>
          </div>
          {toast.detail && <div style={{ color: T.muted, fontSize: '0.76rem', paddingLeft: '28px', marginTop: '2px' }}>{toast.detail}</div>}
        </div>
      )}
    </div>
  );
}

function ActiveCoupons({ data, loading, error, search, setSearch, showInactive, setShowInactive, filterCategory, setFilterCategory, onRefresh }) {
  if (loading && !data) return <div style={{ color: T.muted, padding: '12px' }}>Loading coupons…</div>;
  if (error)            return <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '7px', padding: '10px 12px', color: T.rose }}>{error}</div>;
  if (!data)            return null;

  const now = new Date();
  const codesByCoupon = new Map();
  for (const c of data.codes) {
    const id = c.coupon_id;
    if (!codesByCoupon.has(id)) codesByCoupon.set(id, []);
    codesByCoupon.get(id).push(c);
  }

  const totalCodes = data.codes.length;
  const cats = data.category_totals || {};
  const sortedCats = Object.entries(cats).sort((a, b) => b[1] - a[1]);

  // Coupon visibility filter
  const filtered = data.coupons.filter(c => {
    if (!showInactive) {
      if (!c.is_active) return false;
      if (!isWithin(now, c.start_date, c.end_date)) return false;
    }
    if (filterCategory) {
      const codeMatch = (codesByCoupon.get(c.id) || []).some(cc => cc.category === filterCategory);
      if (!codeMatch) return false;
    }
    if (search) {
      const q = search.toLowerCase();
      if (!String(c.id).includes(q) && !(c.name || '').toLowerCase().includes(q)) {
        const codes = codesByCoupon.get(c.id) || [];
        if (!codes.some(cc => (cc.code || '').toLowerCase().includes(q))) return false;
      }
    }
    return true;
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>

      {/* Summary + category chart */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '8px' }}>
        <StatCard label="Coupons" value={data.coupons.length} sub={`${data.coupons.filter(c => c.is_active).length} active`} />
        <StatCard label="Coupon Codes" value={totalCodes} />
        <StatCard label="Manager Reasons" value={(data.discount_reasons || []).length} />
        <StatCard label="Categories" value={sortedCats.length} />
      </div>

      <div style={{ background: T.card, border: SM_BORDER, borderRadius: '10px', padding: '12px' }}>
        <div style={{ color: T.text, fontWeight: 700, fontSize: '0.88rem', marginBottom: '8px' }}>Code Category Breakdown</div>
        {sortedCats.length === 0 && <div style={{ color: T.muted, fontSize: '0.8rem' }}>No coupon codes.</div>}
        {sortedCats.map(([cat, n]) => (
          <div key={cat} style={{ marginBottom: '6px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', marginBottom: '2px' }}>
              <span style={{ color: T.text }}>{cat}</span>
              <span style={{ color: T.muted }}>{n} ({((n / totalCodes) * 100).toFixed(1)}%)</span>
            </div>
            <div style={{ height: '6px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${(n / totalCodes) * 100}%`, background: `linear-gradient(90deg, ${T.accent}, ${T.soft})` }} />
            </div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
        <input
          value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Search id, name, or code…"
          style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '7px 10px', fontSize: '0.82rem', outline: 'none', minWidth: '240px' }}
        />
        <select
          value={filterCategory} onChange={e => setFilterCategory(e.target.value)}
          style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '7px 10px', fontSize: '0.82rem' }}
        >
          <option value="">All categories</option>
          {sortedCats.map(([k]) => <option key={k} value={k}>{k}</option>)}
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', color: T.text, fontSize: '0.8rem', cursor: 'pointer' }}>
          <input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} />
          Show inactive/expired
        </label>
        <button onClick={onRefresh} {...HOVER_BTN} style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER, marginLeft: 'auto' }}>
          Refresh
        </button>
      </div>

      {/* Coupon list */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '60vh', overflow: 'auto' }}>
        {filtered.map(c => {
          const codes = codesByCoupon.get(c.id) || [];
          return (
            <CouponRow key={c.id} coupon={c} codes={codes} />
          );
        })}
        {filtered.length === 0 && <div style={{ color: T.muted, padding: '12px', fontSize: '0.82rem' }}>No matches.</div>}
      </div>
    </div>
  );
}

function CouponRow({ coupon, codes }) {
  const [open, setOpen] = useState(false);
  const stale = !coupon.is_active || (coupon.end_date && new Date(coupon.end_date) < new Date());
  return (
    <div style={{ background: T.card, border: SM_BORDER, borderRadius: '8px' }}>
      <div onClick={() => setOpen(o => !o)}
        style={{ padding: '8px 12px', cursor: 'pointer', display: 'grid', gridTemplateColumns: '48px 1fr auto auto auto', alignItems: 'center', gap: '8px' }}
      >
        <div style={{ background: coupon.color || T.dim, height: '24px', borderRadius: '4px', border: `0.5px solid ${T.border}` }} />
        <div>
          <div style={{ color: T.text, fontWeight: 600, fontSize: '0.86rem' }}>{coupon.name || `#${coupon.id}`}</div>
          <div style={{ color: T.muted, fontSize: '0.72rem' }}>#{coupon.id} · {(coupon.start_date || '').slice(0,10)} → {(coupon.end_date || '').slice(0,10)}</div>
        </div>
        <span style={{ fontSize: '0.72rem', color: T.muted }}>{codes.length} code(s)</span>
        <span style={{
          fontSize: '0.7rem', padding: '2px 7px', borderRadius: '999px',
          background: stale ? T.dimSubtle : T.greenSubtle,
          color: stale ? T.muted : T.green, fontWeight: 600,
        }}>{stale ? 'Inactive' : 'Active'}</span>
        <span style={{ color: T.muted, fontSize: '0.7rem' }}>{open ? '▲' : '▼'}</span>
      </div>
      {open && (
        <div style={{ borderTop: SM_BORDER, padding: '10px 14px', background: T.surface }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '4px 12px', fontSize: '0.78rem' }}>
            <Detail k="Min Amount" v={coupon.min_amount} />
            <Detail k="Max Amount" v={coupon.max_amount} />
            <Detail k="Value"      v={coupon.value} />
            <Detail k="Auto Apply" v={String(coupon.auto_apply)} />
            <Detail k="Online"     v={String(coupon.is_online)} />
            <Detail k="Loyalty"    v={String(coupon.is_loyalty)} />
            <Detail k="Limit/Order" v={coupon.limit_per_order} />
            <Detail k="Category ID" v={coupon.category_id} />
          </div>
          {codes.length > 0 && (
            <div style={{ marginTop: '10px' }}>
              <div style={{ color: T.muted, fontSize: '0.72rem', marginBottom: '4px' }}>Codes ({codes.length})</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', maxHeight: '180px', overflow: 'auto' }}>
                {codes.slice(0, 200).map((cc, i) => (
                  <span key={i} onClick={() => navigator.clipboard?.writeText(cc.code)}
                    title={`${cc.category} · expires ${cc.expiry || '—'}`}
                    style={{ background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '5px', padding: '3px 8px', fontSize: '0.74rem', color: T.text, cursor: 'pointer', fontFamily: 'monospace' }}>
                    {cc.code}
                  </span>
                ))}
                {codes.length > 200 && <span style={{ color: T.muted, fontSize: '0.72rem' }}>… +{codes.length - 200} more</span>}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Detail({ k, v }) {
  return (
    <div>
      <span style={{ color: T.muted, marginRight: '6px' }}>{k}:</span>
      <span style={{ color: T.text }}>{v ?? '—'}</span>
    </div>
  );
}

function StatCard({ label, value, sub }) {
  return (
    <div style={{ background: T.card, border: SM_BORDER, borderRadius: '8px', padding: '10px 14px' }}>
      <div style={{ color: T.muted, fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</div>
      <div style={{ color: T.text, fontWeight: 700, fontSize: '1.4rem', marginTop: '2px' }}>{value}</div>
      {sub && <div style={{ color: T.dim, fontSize: '0.72rem' }}>{sub}</div>}
    </div>
  );
}

function ReportSubview({ subKey, sdIso, setSdIso, edIso, setEdIso, loading, report, onRun, onExport }) {
  const rep = report;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <label style={SM_LABEL}>Range</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <PauseDatePicker value={sdIso} onChange={setSdIso} />
            <span style={{ color: T.muted }}>→</span>
            <PauseDatePicker value={edIso} onChange={setEdIso} />
          </div>
        </div>
        <button onClick={onRun} disabled={loading} {...HOVER_BTN}
          style={{ ...SM_BTN, background: T.glow, color: T.accent, border: `0.5px solid ${T.accent}` }}>
          {loading ? 'Running…' : 'Run Report'}
        </button>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px' }}>
          <button disabled={!rep?.rows?.length} onClick={() => onExport('csv')} {...HOVER_BTN} style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>CSV</button>
          <button disabled={!rep?.rows?.length} onClick={() => onExport('xlsx')} {...HOVER_BTN} style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>XLSX</button>
        </div>
      </div>

      {rep?.error && (
        <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '7px', padding: '10px 12px', color: T.rose }}>{rep.error}</div>
      )}

      {!loading && rep && !rep.error && (
        <div style={{ background: T.card, border: SM_BORDER, borderRadius: '10px', overflow: 'hidden' }}>
          <div style={{ padding: '10px 14px', borderBottom: SM_BORDER, display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: T.text, fontWeight: 700, fontSize: '0.9rem' }}>{rep.name}</span>
            <span style={{ color: T.muted, fontSize: '0.78rem' }}>{rep.rows.length} row(s)</span>
          </div>
          {rep.rows.length === 0 ? (
            <div style={{ padding: '14px', color: T.muted, fontSize: '0.82rem' }}>No data for this range.</div>
          ) : (
            <div style={{ overflow: 'auto', maxHeight: '64vh' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.76rem' }}>
                <thead>
                  <tr>
                    {rep.headers.map((h, i) => (
                      <th key={i} style={{ position: 'sticky', top: 0, background: T.card2, padding: '6px 10px', textAlign: 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rep.rows.map((row, ri) => (
                    <tr key={ri}>
                      {Object.values(row).map((v, ci) => (
                        <td key={ci} style={{ padding: '4px 10px', borderBottom: `0.5px solid ${T.border}`, color: T.text, whiteSpace: 'nowrap' }}>
                          {typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : String(v ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {!loading && !rep && (
        <div style={{ color: T.muted, fontSize: '0.85rem', padding: '12px' }}>Pick a date range and run the report.</div>
      )}
    </div>
  );
}

function OrderCouponUsage({ storeKey, currentStore, coupons, showToast, log }) {
  const [sdIso, setSdIso] = useState(todayIso());
  const [edIso, setEdIso] = useState(todayIso());
  const [running, setRunning] = useState(false);
  const [result, setResult]   = useState(null);
  const [error, setError]     = useState(null);
  const [progress, setProgress] = useState({ phase: '', completed: 0, total: 0, message: '' });

  useEffect(() => {
    if (!running) return;
    const un = listen('coupon-usage-progress', ev => {
      const p = ev.payload || {};
      setProgress({ phase: p.phase, completed: p.completed, total: p.total, message: p.message });
    });
    return () => { un.then(fn => fn && fn()); };
  }, [running]);

  const run = async () => {
    if (!storeKey || running) return;
    setRunning(true); setError(null); setResult(null);
    setProgress({ phase: 'list', completed: 0, total: 0, message: 'Starting…' });
    try {
      const r = await invoke('pos_aggregate_coupon_usage', { storeKey, sdIso, edIso });
      setResult(r);
      log.current?.(`Coupon usage: ${r.by_coupon.length} coupons across ${r.orders_discounted}/${r.orders_total} orders`, 'success');
      showToast('success', 'Aggregation complete', `${r.orders_discounted}/${r.orders_total} orders had discounts`);
    } catch (e) {
      setError(String(e));
      log.current?.(`Coupon usage failed: ${e}`, 'error');
      showToast('error', 'Aggregation failed', String(e));
    } finally {
      setRunning(false);
    }
  };

  const couponName = (id) => coupons.find(c => c.id === id)?.name || `#${id}`;

  const sorted = (result?.by_coupon || []).slice().sort((a, b) => (b.amount || 0) - (a.amount || 0));

  const exportRows = (format) => {
    if (!sorted.length) return;
    const headers = ['Coupon ID', 'Coupon Name', 'Code', 'Count', 'Total Amount', 'Avg Per Use', 'Order Count'];
    const rows = [];
    for (const r of sorted) {
      const codes = r.by_code || {};
      const codeEntries = Object.entries(codes);
      if (codeEntries.length === 0) {
        rows.push([r.coupon_id, couponName(r.coupon_id), '', r.count, Number(r.amount || 0).toFixed(2),
          r.count > 0 ? (Number(r.amount || 0) / r.count).toFixed(2) : '0.00', (r.orders || []).length]);
      } else {
        for (const [code, info] of codeEntries) {
          rows.push([
            r.coupon_id, couponName(r.coupon_id), code,
            info.count, Number(info.amount || 0).toFixed(2),
            info.count > 0 ? (Number(info.amount || 0) / info.count).toFixed(2) : '0.00',
            (info.orders || []).length,
          ]);
        }
      }
    }
    const base = `coupon_usage_${currentStore.store_name || currentStore.store_key}_${sdIso}_${edIso}`;
    if (format === 'csv') {
      const csv = [headers.map(csvEscape).join(','), ...rows.map(r => r.map(csvEscape).join(','))].join('\n');
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${base}.csv`);
    } else {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
      XLSX.utils.book_append_sheet(wb, ws, 'Usage');
      const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      downloadBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${base}.xlsx`);
    }
    showToast('success', 'Export complete', `${base}.${format}`);
  };

  const pct = progress.total > 0 ? (progress.completed / progress.total) * 100 : 0;
  const maxAmt = sorted.length > 0 ? sorted[0].amount : 1;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>

      <div style={{ display: 'flex', alignItems: 'flex-end', gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <label style={SM_LABEL}>Range</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <PauseDatePicker value={sdIso} onChange={setSdIso} />
            <span style={{ color: T.muted }}>→</span>
            <PauseDatePicker value={edIso} onChange={setEdIso} />
          </div>
        </div>
        <button onClick={run} disabled={running} {...HOVER_BTN}
          style={{ ...SM_BTN, background: T.glow, color: T.accent, border: `0.5px solid ${T.accent}` }}>
          {running ? 'Running…' : 'Aggregate'}
        </button>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px' }}>
          <button disabled={!sorted.length} onClick={() => exportRows('csv')} {...HOVER_BTN} style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>CSV</button>
          <button disabled={!sorted.length} onClick={() => exportRows('xlsx')} {...HOVER_BTN} style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>XLSX</button>
        </div>
      </div>

      {running && (
        <div style={{ background: T.card, border: SM_BORDER, borderRadius: '8px', padding: '10px 12px' }}>
          <div style={{ fontSize: '0.78rem', color: T.muted, display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
            <span>{progress.phase === 'list' ? 'Fetching day order lists' : 'Fetching discounted order details'}</span>
            <span>{progress.completed}/{progress.total}{progress.total > 0 ? ` (${pct.toFixed(0)}%)` : ''}</span>
          </div>
          <div style={{ height: '6px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${pct}%`, background: `linear-gradient(90deg, ${T.accent}, ${T.soft})`, transition: 'width 0.3s' }} />
          </div>
          <div style={{ fontSize: '0.72rem', color: T.dim, marginTop: '4px' }}>{progress.message}</div>
        </div>
      )}

      {error && (
        <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '7px', padding: '10px 12px', color: T.rose }}>{error}</div>
      )}

      {result && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '8px' }}>
            <StatCard label="Orders" value={result.orders_total}
              sub={`${result.orders_discounted} discounted · ${result.pct_discounted.toFixed(1)}%`} />
            <StatCard label="Gross $ (pre-discount)" value={`$${(result.gross_revenue ?? 0).toFixed(2)}`}
              sub="Sum of OrderTotal" />
            <StatCard label="Discount $ (taken off)" value={`$${result.discount_total.toFixed(2)}`}
              sub={result.gross_revenue > 0 ? `${((result.discount_total / result.gross_revenue) * 100).toFixed(1)}% of gross` : ''} />
            <StatCard label="Net $ (collected)" value={`$${(result.net_revenue ?? 0).toFixed(2)}`}
              sub="Sum of Total (gross − discount)" />
          </div>

          <div style={{ background: T.card, border: SM_BORDER, borderRadius: '10px', overflow: 'hidden' }}>
            <div style={{ padding: '10px 14px', borderBottom: SM_BORDER }}>
              <span style={{ color: T.text, fontWeight: 700, fontSize: '0.9rem' }}>Coupons Used</span>
              <span style={{ color: T.muted, fontSize: '0.78rem', marginLeft: '10px' }}>{sorted.length} unique coupon(s)</span>
            </div>
            {sorted.length === 0 ? (
              <div style={{ padding: '14px', color: T.muted, fontSize: '0.82rem' }}>No coupons applied in this range.</div>
            ) : (
              <div style={{ maxHeight: '60vh', overflow: 'auto' }}>
                <UsageTable sorted={sorted} result={result} couponName={couponName} maxAmt={maxAmt} />
              </div>
            )}
          </div>
        </>
      )}

      {!result && !running && !error && (
        <div style={{ color: T.muted, fontSize: '0.85rem', padding: '12px' }}>
          Pick a date range and click Aggregate. Day-by-day order lists fetch first, then discounted orders pull in parallel for coupon attribution.
        </div>
      )}
    </div>
  );
}

function UsageTable({ sorted, result, couponName, maxAmt }) {
  const [expanded, setExpanded] = useState(() => new Set());
  const toggle = (id) => setExpanded(prev => {
    const n = new Set(prev);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
      <thead>
        <tr>
          {['Coupon', 'Count', 'Amount', 'Avg', 'Orders', '% of $', ''].map((h, i) => (
            <th key={i} style={{ position: 'sticky', top: 0, background: T.card2, padding: '6px 10px', textAlign: i >= 1 && i <= 5 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 600 }}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sorted.map(r => {
          const name = couponName(r.coupon_id);
          const pctAmt = result.discount_total > 0 ? (r.amount / result.discount_total) * 100 : 0;
          const orderCount = (r.orders || []).length;
          const codes = r.by_code || {};
          const codeEntries = Object.entries(codes).sort((a, b) => (b[1].amount || 0) - (a[1].amount || 0));
          const hasMultipleCodes = codeEntries.length > 1 || (codeEntries.length === 1 && codeEntries[0][0] !== '(no code)');
          const isOpen = expanded.has(r.coupon_id);

          return (
            <React.Fragment key={r.coupon_id}>
              <tr style={{ cursor: hasMultipleCodes ? 'pointer' : 'default' }} onClick={() => hasMultipleCodes && toggle(r.coupon_id)}>
                <td style={{ padding: '6px 10px', borderBottom: `0.5px solid ${T.border}`, color: T.text }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {hasMultipleCodes && (
                      <span style={{ color: T.accent, fontSize: '0.72rem', width: '12px' }}>{isOpen ? '▾' : '▸'}</span>
                    )}
                    {!hasMultipleCodes && <span style={{ width: '12px' }} />}
                    <span>{name}</span>
                    <span style={{ color: T.dim, fontSize: '0.7rem' }}>#{r.coupon_id}</span>
                    {codeEntries.length > 0 && (
                      <span style={{ color: T.muted, fontSize: '0.7rem', background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '4px', padding: '1px 6px' }}>
                        {codeEntries.length} code{codeEntries.length === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                  <div style={{ height: '3px', background: T.card2, borderRadius: '999px', marginTop: '4px', overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${maxAmt > 0 ? (r.amount / maxAmt) * 100 : 0}%`, background: `linear-gradient(90deg, ${T.accent}, ${T.soft})` }} />
                  </div>
                </td>
                <td style={{ padding: '6px 10px', borderBottom: `0.5px solid ${T.border}`, color: T.text, textAlign: 'right' }}>{r.count}</td>
                <td style={{ padding: '6px 10px', borderBottom: `0.5px solid ${T.border}`, color: T.green, textAlign: 'right', fontWeight: 600 }}>${(r.amount || 0).toFixed(2)}</td>
                <td style={{ padding: '6px 10px', borderBottom: `0.5px solid ${T.border}`, color: T.muted, textAlign: 'right' }}>${r.count > 0 ? (r.amount / r.count).toFixed(2) : '0.00'}</td>
                <td style={{ padding: '6px 10px', borderBottom: `0.5px solid ${T.border}`, color: T.muted, textAlign: 'right' }}>{orderCount}</td>
                <td style={{ padding: '6px 10px', borderBottom: `0.5px solid ${T.border}`, color: T.muted, textAlign: 'right' }}>{pctAmt.toFixed(1)}%</td>
                <td style={{ borderBottom: `0.5px solid ${T.border}` }} />
              </tr>
              {isOpen && hasMultipleCodes && (
                <tr>
                  <td colSpan={7} style={{ background: T.surface, padding: '8px 10px 12px 36px', borderBottom: `0.5px solid ${T.border}` }}>
                    <div style={{ color: T.muted, fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '4px' }}>Codes used</div>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.75rem' }}>
                      <thead>
                        <tr>
                          <th style={{ padding: '3px 8px', textAlign: 'left',  color: T.dim, fontWeight: 500 }}>Code</th>
                          <th style={{ padding: '3px 8px', textAlign: 'right', color: T.dim, fontWeight: 500 }}>Count</th>
                          <th style={{ padding: '3px 8px', textAlign: 'right', color: T.dim, fontWeight: 500 }}>Amount</th>
                          <th style={{ padding: '3px 8px', textAlign: 'right', color: T.dim, fontWeight: 500 }}>Orders</th>
                          <th style={{ padding: '3px 8px', textAlign: 'right', color: T.dim, fontWeight: 500 }}>% of Coupon $</th>
                        </tr>
                      </thead>
                      <tbody>
                        {codeEntries.map(([code, info]) => {
                          const pct = r.amount > 0 ? (info.amount / r.amount) * 100 : 0;
                          const ords = (info.orders || []).length;
                          const empty = code === '(no code)';
                          return (
                            <tr key={code}>
                              <td style={{ padding: '3px 8px', color: empty ? T.muted : T.text, fontFamily: empty ? 'inherit' : 'monospace', fontStyle: empty ? 'italic' : 'normal' }}>
                                {empty ? code : (
                                  <span onClick={(ev) => { ev.stopPropagation(); navigator.clipboard?.writeText(code); }}
                                    title="Click to copy"
                                    style={{ cursor: 'pointer', background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '4px', padding: '1px 6px' }}>
                                    {code}
                                  </span>
                                )}
                              </td>
                              <td style={{ padding: '3px 8px', color: T.text, textAlign: 'right' }}>{info.count}</td>
                              <td style={{ padding: '3px 8px', color: T.green, textAlign: 'right', fontWeight: 600 }}>${(info.amount || 0).toFixed(2)}</td>
                              <td style={{ padding: '3px 8px', color: T.muted, textAlign: 'right' }}>{ords}</td>
                              <td style={{ padding: '3px 8px', color: T.muted, textAlign: 'right' }}>{pct.toFixed(1)}%</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

// ── Multi-store Discount Audit ──────────────────────────────────────────────

const DISCOUNT_RIDS = {
  manager:  { rid: 150062, label: 'Manager Discounts', cols: { reason: 'c7', gl: 'c8', operator: 'c6', op_no: 'c5', amount: 'c9', date: 'c2', txn: 'c1' } },
  employee: { rid: 150095, label: 'Employee Discounts', cols: { reason: 'c4', gl: null, operator: 'c8', op_no: null, amount: 'c6', date: 'c3', txn: 'c1' } },
  late:     { rid: 150024, label: 'Late Coupons',      cols: { reason: 'c12', gl: null, operator: 'c13', op_no: null, amount: 'c15', date: 'c5', txn: 'c1' } },
};

function DiscountAudit({ currentStore, stores = [], showToast, log }) {
  const [reportKey, setReportKey] = useState('manager');
  const [scope, setScope]         = useState('current'); // current | select | all
  const [selectedStores, setSelectedStores] = useState(new Set());

  const [sdIso, setSdIso] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() - 30);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  });
  const [edIso, setEdIso] = useState(todayIso());

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ completed: 0, total: 0, last: '' });
  const [data, setData]       = useState(null); // { storeKey: { label, name, headers, rows[], error } }
  const [error, setError]     = useState(null);

  // Filters on aggregated view
  const [filterReason, setFilterReason] = useState('');
  const [filterOperator, setFilterOperator] = useState('');

  useEffect(() => {
    if (!running) return;
    const un = listen('discount-bulk-progress', ev => {
      const p = ev.payload || {};
      setProgress({ completed: p.completed, total: p.total, last: `${p.label}: ${p.message}` });
      log.current?.(`[${p.completed}/${p.total}] ${p.label}: ${p.message}`, p.success ? 'info' : 'error');
    });
    return () => { un.then(fn => fn && fn()); };
  }, [running, log]);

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
    const cfg = DISCOUNT_RIDS[reportKey];
    setRunning(true); setError(null); setData(null);
    setProgress({ completed: 0, total: list.length, last: '' });
    try {
      const r = await invoke('pos_bulk_discount_reports', {
        stores: list, rid: cfg.rid, sd: toMDY(sdIso), ed: toMDY(edIso),
      });
      setData(r);
      const errCount = Object.values(r).filter(v => v.error).length;
      showToast(errCount ? 'warn' : 'success', 'Audit complete',
        `${list.length - errCount} succeeded${errCount ? ` · ${errCount} failed` : ''}`);
    } catch (e) {
      setError(String(e));
      showToast('error', 'Audit failed', String(e));
    } finally {
      setRunning(false);
    }
  };

  // Aggregate
  const agg = useMemo(() => {
    if (!data) return null;
    const cfg = DISCOUNT_RIDS[reportKey];
    const cols = cfg.cols;

    const byReason   = new Map();   // "Reason | GL" → { reason, gl, count, total, stores: Set, operators: Map }
    const byOperator = new Map();   // operator → { name, op_no, count, total, reasons: Map, stores: Set }
    const byStore    = new Map();   // store_key → { label, count, total, reasons: Map, operators: Map }
    let totalCount = 0, totalAmount = 0, rowsFlat = [];

    for (const [storeKey, payload] of Object.entries(data)) {
      if (payload.error) continue;
      const sLabel = payload.label || storeKey;
      const sEntry = byStore.get(storeKey) || { label: sLabel, count: 0, total: 0, reasons: new Map(), operators: new Map() };
      byStore.set(storeKey, sEntry);

      for (const row of (payload.rows || [])) {
        const reason = row[cols.reason] != null ? String(row[cols.reason]) : '(none)';
        const gl     = cols.gl ? String(row[cols.gl] || '') : '';
        const op     = cols.operator ? String(row[cols.operator] || '(unknown)') : '(unknown)';
        const opNo   = cols.op_no ? String(row[cols.op_no] || '') : '';
        const amt    = Number(row[cols.amount]) || 0;

        totalCount += 1;
        totalAmount += amt;
        sEntry.count += 1; sEntry.total += amt;

        const rKey = gl ? `${reason} (${gl})` : reason;
        const rEntry = byReason.get(rKey) || { reason, gl, count: 0, total: 0, stores: new Set(), operators: new Map() };
        rEntry.count += 1; rEntry.total += amt;
        rEntry.stores.add(storeKey);
        const opR = rEntry.operators.get(op) || { count: 0, total: 0 };
        opR.count += 1; opR.total += amt;
        rEntry.operators.set(op, opR);
        byReason.set(rKey, rEntry);

        const oEntry = byOperator.get(op) || { name: op, op_no: opNo, count: 0, total: 0, reasons: new Map(), stores: new Set() };
        oEntry.count += 1; oEntry.total += amt;
        oEntry.stores.add(storeKey);
        const rO = oEntry.reasons.get(rKey) || { count: 0, total: 0 };
        rO.count += 1; rO.total += amt;
        oEntry.reasons.set(rKey, rO);
        byOperator.set(op, oEntry);

        const sR = sEntry.reasons.get(rKey) || { count: 0, total: 0 };
        sR.count += 1; sR.total += amt;
        sEntry.reasons.set(rKey, sR);
        const sO = sEntry.operators.get(op) || { count: 0, total: 0 };
        sO.count += 1; sO.total += amt;
        sEntry.operators.set(op, sO);

        rowsFlat.push({ store_key: storeKey, store_label: sLabel, reason: rKey, operator: op, amount: amt, raw: row });
      }
    }

    const reasonRows = Array.from(byReason.entries()).map(([k, v]) => ({
      key: k, reason: v.reason, gl: v.gl, count: v.count, total: v.total,
      store_count: v.stores.size,
      top_operator: Array.from(v.operators.entries()).sort((a,b) => b[1].count - a[1].count)[0],
    })).sort((a,b) => b.count - a.count);

    const operatorRows = Array.from(byOperator.entries()).map(([k, v]) => ({
      key: k, name: v.name, op_no: v.op_no, count: v.count, total: v.total,
      store_count: v.stores.size,
      top_reason: Array.from(v.reasons.entries()).sort((a,b) => b[1].count - a[1].count)[0],
    })).sort((a,b) => b.count - a.count);

    const storeRows = Array.from(byStore.entries()).map(([k, v]) => ({
      store_key: k, label: v.label, count: v.count, total: v.total,
      top_reason:   Array.from(v.reasons.entries()).sort((a,b) => b[1].count - a[1].count)[0],
      top_operator: Array.from(v.operators.entries()).sort((a,b) => b[1].count - a[1].count)[0],
    })).sort((a,b) => b.count - a.count);

    return { totalCount, totalAmount, reasonRows, operatorRows, storeRows, rowsFlat };
  }, [data, reportKey]);

  const filteredFlat = useMemo(() => {
    if (!agg) return [];
    return agg.rowsFlat.filter(r =>
      (!filterReason || r.reason === filterReason) &&
      (!filterOperator || r.operator === filterOperator)
    );
  }, [agg, filterReason, filterOperator]);

  const exportAudit = (format, kind) => {
    if (!agg) return;
    const base = `discount_audit_${reportKey}_${kind}_${sdIso}_${edIso}`;
    let headers = [], rows = [];
    if (kind === 'reasons') {
      headers = ['Reason', 'GL', 'Count', 'Total $', 'Stores', 'Top Operator', 'Top Op Count'];
      rows = agg.reasonRows.map(r => [r.reason, r.gl || '', r.count, r.total.toFixed(2), r.store_count, r.top_operator?.[0] || '', r.top_operator?.[1].count || 0]);
    } else if (kind === 'operators') {
      headers = ['Operator', 'Op No', 'Count', 'Total $', 'Stores', 'Top Reason', 'Top Reason Count'];
      rows = agg.operatorRows.map(r => [r.name, r.op_no, r.count, r.total.toFixed(2), r.store_count, r.top_reason?.[0] || '', r.top_reason?.[1].count || 0]);
    } else if (kind === 'stores') {
      headers = ['Store', 'Count', 'Total $', 'Top Reason', 'Top Operator'];
      rows = agg.storeRows.map(r => [r.label, r.count, r.total.toFixed(2), r.top_reason?.[0] || '', r.top_operator?.[0] || '']);
    } else if (kind === 'rows') {
      headers = ['Store', 'Reason', 'Operator', 'Amount $'];
      rows = filteredFlat.map(r => [r.store_label, r.reason, r.operator, r.amount.toFixed(2)]);
    }
    if (format === 'csv') {
      const csv = [headers.map(csvEscape).join(','), ...rows.map(r => r.map(csvEscape).join(','))].join('\n');
      downloadBlob(new Blob([csv], {type:'text/csv;charset=utf-8'}), `${base}.csv`);
    } else {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
      XLSX.utils.book_append_sheet(wb, ws, kind);
      const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      downloadBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${base}.xlsx`);
    }
    showToast('success', 'Export complete', `${base}.${format}`);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>

      {/* Controls */}
      <div style={{ display: 'grid', gridTemplateColumns: 'auto auto 1fr auto', gap: '12px', alignItems: 'end' }}>
        <div>
          <label style={SM_LABEL}>Report</label>
          <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '8px', border: SM_BORDER, width: 'fit-content' }}>
            {Object.entries(DISCOUNT_RIDS).map(([k, cfg]) => (
              <button key={k} onClick={() => { setReportKey(k); setData(null); }} {...HOVER_BTN}
                style={{ ...SM_BTN, padding: '5px 12px', background: reportKey===k ? T.accent : 'transparent', color: reportKey===k ? '#05181A' : T.muted }}>
                {cfg.label}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label style={SM_LABEL}>Scope</label>
          <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '8px', border: SM_BORDER, width: 'fit-content' }}>
            {[['current','Current'],['select','Select'],['all','All']].map(([k,label]) => (
              <button key={k} onClick={() => setScope(k)} {...HOVER_BTN}
                style={{ ...SM_BTN, padding: '5px 12px', background: scope===k ? T.accent : 'transparent', color: scope===k ? '#05181A' : T.muted }}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label style={SM_LABEL}>Range</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <PauseDatePicker value={sdIso} onChange={setSdIso} />
            <span style={{ color: T.muted }}>→</span>
            <PauseDatePicker value={edIso} onChange={setEdIso} />
            <button onClick={() => { const d = new Date(); d.setDate(d.getDate() - 7); setSdIso(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`); setEdIso(todayIso()); }} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 8px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>7d</button>
            <button onClick={() => { const d = new Date(); d.setDate(d.getDate() - 30); setSdIso(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`); setEdIso(todayIso()); }} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 8px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>30d</button>
            <button onClick={() => { const d = new Date(); d.setDate(d.getDate() - 90); setSdIso(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`); setEdIso(todayIso()); }} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 8px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>90d</button>
          </div>
        </div>
        <button onClick={run} disabled={running} {...HOVER_BTN}
          style={{ ...SM_BTN, background: T.glow, color: T.accent, border: `0.5px solid ${T.accent}` }}>
          {running ? 'Running…' : 'Run Audit'}
        </button>
      </div>

      {/* Store picker */}
      {scope === 'select' && (
        <div style={{ background: T.card, border: SM_BORDER, borderRadius: '10px', padding: '10px 12px', maxHeight: '160px', overflow: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
            <span style={{ color: T.muted, fontSize: '0.76rem' }}>{selectedStores.size}/{stores.length} stores</span>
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
            <span>Fetching report per store</span>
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

      {agg && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '10px' }}>
            <StatCard label="Discount Events" value={agg.totalCount} />
            <StatCard label="Total $" value={`$${agg.totalAmount.toFixed(2)}`} />
            <StatCard label="Unique Reasons" value={agg.reasonRows.length} />
            <StatCard label="Unique Operators" value={agg.operatorRows.length} />
            <StatCard label="Stores Affected" value={agg.storeRows.length} />
            <StatCard label="Avg $ / Event" value={`$${agg.totalCount ? (agg.totalAmount/agg.totalCount).toFixed(2) : '0.00'}`} />
          </div>

          {/* Reasons */}
          <SubCard title="Reason Codes (frequency + $)" exportFn={exportAudit} kind="reasons">
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
              <thead><tr>{['Reason','GL','Count','Total $','Avg','Stores','Top Operator',''].map((h,i) => (
                <th key={i} style={{ padding:'6px 10px', textAlign: i>=2 && i<=5 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em', background: T.card2 }}>{h}</th>
              ))}</tr></thead>
              <tbody>
                {agg.reasonRows.map((r, i) => {
                  const maxC = agg.reasonRows[0]?.count || 1;
                  return (
                    <tr key={r.key} style={{ background: i % 2 ? T.surface : 'transparent' }}>
                      <td style={{ padding: '5px 10px', color: T.text, fontWeight: 600 }}>
                        <div>{r.reason}</div>
                        <div style={{ height: '3px', background: T.card2, borderRadius: '999px', marginTop: '3px', overflow: 'hidden' }}>
                          <div style={{ height: '100%', width: `${(r.count/maxC)*100}%`, background: `linear-gradient(90deg, ${T.accent}, ${T.soft})` }} />
                        </div>
                      </td>
                      <td style={{ padding: '5px 10px', color: T.dim, fontFamily: 'monospace' }}>{r.gl}</td>
                      <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="warning" mono>{r.count}</Pill></td>
                      <td style={{ padding: '5px 10px', textAlign: 'right' }}><span style={{ color: T.green, fontWeight: 700 }}>${r.total.toFixed(2)}</span></td>
                      <td style={{ padding: '5px 10px', textAlign: 'right', color: T.muted }}>${(r.total/r.count).toFixed(2)}</td>
                      <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="info" mono>{r.store_count}</Pill></td>
                      <td style={{ padding: '5px 10px', color: T.muted }}>
                        {r.top_operator ? `${r.top_operator[0]} (${r.top_operator[1].count})` : '—'}
                      </td>
                      <td style={{ padding: '5px 10px', textAlign: 'right' }}>
                        <button onClick={() => { setFilterReason(r.key); setFilterOperator(''); }}
                          {...HOVER_BTN} style={{ ...SM_BTN, padding: '3px 8px', fontSize: '0.7rem', background: T.card2, color: T.accent, border: SM_BORDER }}>
                          Drill
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </SubCard>

          {/* Operators */}
          <SubCard title="Operators (who issues discounts)" exportFn={exportAudit} kind="operators">
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
              <thead><tr>{['Operator','Op No','Count','Total $','Avg','Stores','Top Reason',''].map((h,i) => (
                <th key={i} style={{ padding:'6px 10px', textAlign: i>=2 && i<=5 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em', background: T.card2 }}>{h}</th>
              ))}</tr></thead>
              <tbody>
                {agg.operatorRows.map((r, i) => {
                  const maxC = agg.operatorRows[0]?.count || 1;
                  return (
                    <tr key={r.key} style={{ background: i % 2 ? T.surface : 'transparent' }}>
                      <td style={{ padding: '5px 10px', color: T.text, fontWeight: 600 }}>
                        <div>{r.name}</div>
                        <div style={{ height: '3px', background: T.card2, borderRadius: '999px', marginTop: '3px', overflow: 'hidden' }}>
                          <div style={{ height: '100%', width: `${(r.count/maxC)*100}%`, background: `linear-gradient(90deg, ${T.soft}, ${T.accent})` }} />
                        </div>
                      </td>
                      <td style={{ padding: '5px 10px', color: T.dim, fontFamily: 'monospace' }}>{r.op_no}</td>
                      <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="warning" mono>{r.count}</Pill></td>
                      <td style={{ padding: '5px 10px', textAlign: 'right' }}><span style={{ color: T.green, fontWeight: 700 }}>${r.total.toFixed(2)}</span></td>
                      <td style={{ padding: '5px 10px', textAlign: 'right', color: T.muted }}>${(r.total/r.count).toFixed(2)}</td>
                      <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="info" mono>{r.store_count}</Pill></td>
                      <td style={{ padding: '5px 10px', color: T.muted }}>
                        {r.top_reason ? `${r.top_reason[0]} (${r.top_reason[1].count})` : '—'}
                      </td>
                      <td style={{ padding: '5px 10px', textAlign: 'right' }}>
                        <button onClick={() => { setFilterOperator(r.name); setFilterReason(''); }}
                          {...HOVER_BTN} style={{ ...SM_BTN, padding: '3px 8px', fontSize: '0.7rem', background: T.card2, color: T.accent, border: SM_BORDER }}>
                          Drill
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </SubCard>

          {/* By Store */}
          <SubCard title="By Store" exportFn={exportAudit} kind="stores">
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
              <thead><tr>{['Store','Count','Total $','Avg','Top Reason','Top Operator'].map((h,i) => (
                <th key={i} style={{ padding:'6px 10px', textAlign: i>=1 && i<=3 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em', background: T.card2 }}>{h}</th>
              ))}</tr></thead>
              <tbody>
                {agg.storeRows.map((r, i) => (
                  <tr key={r.store_key} style={{ background: i % 2 ? T.surface : 'transparent' }}>
                    <td style={{ padding: '5px 10px', color: T.text, fontWeight: 600 }}>{r.label}</td>
                    <td style={{ padding: '5px 10px', textAlign: 'right' }}><Pill tone="warning" mono>{r.count}</Pill></td>
                    <td style={{ padding: '5px 10px', textAlign: 'right' }}><span style={{ color: T.green, fontWeight: 700 }}>${r.total.toFixed(2)}</span></td>
                    <td style={{ padding: '5px 10px', textAlign: 'right', color: T.muted }}>${(r.total/r.count).toFixed(2)}</td>
                    <td style={{ padding: '5px 10px', color: T.muted }}>{r.top_reason?.[0] || '—'} <span style={{ color: T.dim }}>{r.top_reason ? `(${r.top_reason[1].count})` : ''}</span></td>
                    <td style={{ padding: '5px 10px', color: T.muted }}>{r.top_operator?.[0] || '—'} <span style={{ color: T.dim }}>{r.top_operator ? `(${r.top_operator[1].count})` : ''}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </SubCard>

          {/* Drilldown rows */}
          {(filterReason || filterOperator) && (
            <SubCard
              title={`Drilldown — ${filterReason ? `Reason: ${filterReason}` : ''}${filterReason && filterOperator ? ' · ' : ''}${filterOperator ? `Operator: ${filterOperator}` : ''} (${filteredFlat.length} rows)`}
              exportFn={exportAudit} kind="rows"
              right={
                <button onClick={() => { setFilterReason(''); setFilterOperator(''); }} {...HOVER_BTN}
                  style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.74rem', background: T.card2, color: T.muted, border: SM_BORDER }}>
                  Clear filter
                </button>
              }
            >
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                <thead><tr>{['Store','Reason','Operator','Amount $'].map((h,i) => (
                  <th key={i} style={{ padding:'6px 10px', textAlign: i===3 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em', background: T.card2 }}>{h}</th>
                ))}</tr></thead>
                <tbody>
                  {filteredFlat.slice(0, 500).map((r, i) => (
                    <tr key={i} style={{ background: i % 2 ? T.surface : 'transparent' }}>
                      <td style={{ padding: '4px 10px', color: T.muted }}>{r.store_label}</td>
                      <td style={{ padding: '4px 10px', color: T.text }}>{r.reason}</td>
                      <td style={{ padding: '4px 10px', color: T.text }}>{r.operator}</td>
                      <td style={{ padding: '4px 10px', textAlign: 'right' }}><span style={{ color: T.green, fontWeight: 700 }}>${r.amount.toFixed(2)}</span></td>
                    </tr>
                  ))}
                  {filteredFlat.length > 500 && (
                    <tr><td colSpan={4} style={{ padding: '6px 10px', color: T.dim, fontStyle: 'italic' }}>… +{filteredFlat.length - 500} more rows (export to see all)</td></tr>
                  )}
                </tbody>
              </table>
            </SubCard>
          )}
        </>
      )}
    </div>
  );
}

function SubCard({ title, exportFn, kind, right, children }) {
  return (
    <div style={{ background: T.card, border: SM_BORDER, borderRadius: '12px', overflow: 'hidden' }}>
      <div style={{ padding: '10px 14px', borderBottom: SM_BORDER, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', background: `linear-gradient(180deg, ${T.accent}10 0%, transparent 100%)`, borderLeft: `3px solid ${T.accent}` }}>
        <span style={{ color: T.text, fontWeight: 700, fontSize: '0.9rem' }}>{title}</span>
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
          {right}
          {exportFn && (
            <>
              <button onClick={() => exportFn('csv', kind)} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>CSV</button>
              <button onClick={() => exportFn('xlsx', kind)} {...HOVER_BTN} style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>XLSX</button>
            </>
          )}
        </div>
      </div>
      <div style={{ maxHeight: '50vh', overflow: 'auto' }}>
        {children}
      </div>
    </div>
  );
}

