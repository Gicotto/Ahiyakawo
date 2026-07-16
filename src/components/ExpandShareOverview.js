import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import * as XLSX from 'xlsx';
import { Card } from './Card';
import { T } from '../constants/theme';
import { Spinner, EmptyState, CountPill, useToast, Toast } from './ModuleKit';

// ── helpers ──────────────────────────────────────────────────────────────────
const numOr = (s) => { const n = parseFloat(s); return Number.isFinite(n) ? n : null; };
const pctColor = (n) => (n == null ? T.muted : n >= 80 ? T.green : n >= 50 ? T.amber : T.rose);
const fmtPct = (n) => (n == null ? '—' : `${Math.round(n)}%`);
const today = () => { try { return new Date().toISOString().slice(0, 10); } catch { return 'export'; } };
const sName = (r) => r.location_display_name || r.location?.label || `#${r.location?.id ?? ''}`;

// The three headline KPIs shown as visuals.
const KPIS = [
  { key: 'd30', label: 'Ops 30-day', get: (r) => r.d30 },
  { key: 'audit', label: 'Audit', get: (r) => r.audit },
  { key: 'training', label: 'Training', get: (r) => r.training },
];

function downloadBlob(data, name, mime) {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

// ── visuals ──────────────────────────────────────────────────────────────────
function StatCard({ label, value, color }) {
  return (
    <Card style={{ gap: '2px', borderTop: `2px solid ${color || T.border}`, minWidth: 0 }}>
      <span style={{ fontSize: '1.7rem', fontWeight: 800, color: color || T.text, lineHeight: 1.05 }}>{value}</span>
      <span style={{ fontSize: '0.72rem', color: T.muted, fontWeight: 600 }}>{label}</span>
    </Card>
  );
}

// One KPI card: distribution bar + lowest-5 list. `loading` shows a spinner.
function KpiCard({ title, rows, get, color, loading }) {
  const vals = rows.map(get).filter((n) => n != null);
  const total = vals.length || 1;
  const buckets = [
    { label: '< 50%', color: T.rose, n: vals.filter((v) => v < 50).length },
    { label: '50–79%', color: T.amber, n: vals.filter((v) => v >= 50 && v < 80).length },
    { label: '≥ 80%', color: T.green, n: vals.filter((v) => v >= 80).length },
  ];
  const avg = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  const worst = rows.map((r) => ({ name: r.name, v: get(r) })).filter((x) => x.v != null)
    .sort((a, b) => a.v - b.v).slice(0, 5);

  return (
    <Card style={{ gap: '10px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span style={{ fontSize: '0.78rem', fontWeight: 700, color: T.text, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{title}</span>
        <span style={{ fontSize: '1rem', fontWeight: 800, color: pctColor(avg) }}>{fmtPct(avg)}</span>
      </div>
      {loading ? <Spinner color={color} label="Loading…" /> : (
        <>
          <div style={{ display: 'flex', height: '12px', borderRadius: '6px', overflow: 'hidden', background: T.card2 }}>
            {buckets.map((b) => b.n > 0 && <div key={b.label} style={{ width: `${(b.n / total) * 100}%`, background: b.color }} title={`${b.label}: ${b.n}`} />)}
          </div>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
            {buckets.map((b) => (
              <span key={b.label} style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '0.7rem', color: T.muted }}>
                <span style={{ width: '8px', height: '8px', borderRadius: '2px', background: b.color }} />{b.label} <b style={{ color: T.text }}>{b.n}</b>
              </span>
            ))}
          </div>
          <div style={{ fontSize: '0.66rem', color: T.dim, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', marginTop: '2px' }}>Lowest 5</div>
          {worst.length === 0 ? <span style={{ fontSize: '0.74rem', color: T.dim }}>No data.</span> : worst.map((x, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ flex: 1, fontSize: '0.72rem', color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.name}</span>
              <div style={{ width: '60px', height: '6px', borderRadius: '3px', background: T.card2, overflow: 'hidden' }}>
                <div style={{ width: `${Math.max(2, x.v)}%`, height: '100%', background: pctColor(x.v) }} />
              </div>
              <span style={{ width: '38px', textAlign: 'right', fontSize: '0.72rem', fontWeight: 700, color: pctColor(x.v) }}>{fmtPct(x.v)}</span>
            </div>
          ))}
        </>
      )}
    </Card>
  );
}

// ── main ─────────────────────────────────────────────────────────────────────
export function ExpandShareOverview({ color, addLog }) {
  const [stores, setStores] = useState(null);       // EsLocationReport[]
  const [training, setTraining] = useState(null);   // EsTrainingRow[]
  const [loadingStores, setLoadingStores] = useState(false);
  const [loadingTraining, setLoadingTraining] = useState(false);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState('d30');
  const [toast, showToast] = useToast();

  const load = useCallback(async () => {
    setError(null);
    setLoadingStores(true); setLoadingTraining(true);
    // Stores first (fast); training in parallel (slower — per-store profiles).
    invoke('expandshare_all_stores').then(setStores)
      .catch((e) => { setError(String(e)); addLog?.(`ExpandShare overview: ${String(e)}`, 'error'); })
      .finally(() => setLoadingStores(false));
    invoke('expandshare_all_training').then(setTraining)
      .catch((e) => addLog?.(`ExpandShare training: ${String(e)}`, 'warn'))
      .finally(() => setLoadingTraining(false));
  }, [addLog]);

  useEffect(() => { load(); }, [load]);

  const trainingMap = useMemo(() => {
    const m = new Map();
    (training || []).forEach((t) => m.set(t.id, t));
    return m;
  }, [training]);

  const allRows = useMemo(() => (stores || []).map((s) => {
    const id = s.location?.id;
    const tr = trainingMap.get(id);
    return {
      id, name: sName(s),
      today: numOr(s.todays_ops_percent_completed),
      d7: numOr(s.seven_day_ops_percent_completed),
      d30: numOr(s.thirty_day_ops_percent_completed),
      audit: numOr(s.audits_percent_completed),
      periodic: numOr(s.periodic_percent_completed),
      training: tr && tr.cert_assigned ? tr.training_pct : (tr ? tr.training_pct : null),
      overdue: s.overdue_task_count || 0,
    };
  }), [stores, trainingMap]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q ? allRows.filter((r) => r.name.toLowerCase().includes(q)) : allRows;
    const get = { d30: (r) => r.d30, audit: (r) => r.audit, training: (r) => r.training, periodic: (r) => r.periodic }[sortKey] || ((r) => r.d30);
    return [...filtered].sort((a, b) => (get(a) == null ? 999 : get(a)) - (get(b) == null ? 999 : get(b))); // worst first
  }, [allRows, query, sortKey]);

  // Full export: every per-store metric across all the (now consolidated) views —
  // ops at today/7d/30d, audit (+ score, due/overdue), periodic (due/overdue),
  // task counts, and the training/cert breakdown.
  const exportAll = (kind) => {
    const records = (stores || []).map((s) => {
      const tr = trainingMap.get(s.location?.id);
      return {
        Store: sName(s),
        'Ops Today %': numOr(s.todays_ops_percent_completed) ?? '',
        'Ops 7-day %': numOr(s.seven_day_ops_percent_completed) ?? '',
        'Ops 30-day %': numOr(s.thirty_day_ops_percent_completed) ?? '',
        'Audit %': numOr(s.audits_percent_completed) ?? '',
        'Avg Audit Score': numOr(s.avg_audit_score) ?? '',
        'Audits Due': s.audits_due ?? '', 'Audits Overdue': s.audit_overdue_count ?? '',
        'Periodic %': numOr(s.periodic_percent_completed) ?? '',
        'Periodic Due': s.periodic_due ?? '', 'Periodic Overdue': s.periodic_overdue_count ?? '',
        'Overdue Tasks': s.overdue_task_count ?? '', 'Total Tasks': s.total_task_count ?? '',
        'Training %': tr ? Math.round(tr.training_pct) : '',
        'Cert Events Completed': tr?.cert_completed ?? '', 'Cert Events Assigned': tr?.cert_assigned ?? '',
        'Certified Users': tr?.certified_users ?? '', 'Users In Training': tr?.users_in_training ?? '',
        'Overdue Users': tr?.overdue_users ?? '', 'Cross-trained %': tr ? Math.round(tr.percent_cross_trained) : '',
      };
    });
    const ws = XLSX.utils.json_to_sheet(records);
    const base = `expandshare-overview-${today()}`;
    if (kind === 'csv') downloadBlob(XLSX.utils.sheet_to_csv(ws), `${base}.csv`, 'text/csv;charset=utf-8');
    else { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Overview'); downloadBlob(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), `${base}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); }
    showToast(`Overview exported (${kind.toUpperCase()}) — ${records.length} stores${loadingTraining ? ', training still loading' : ''}`, loadingTraining ? 'warn' : 'success');
  };

  if (loadingStores && !stores) return <Spinner color={color} label="Loading all stores…" />;
  if (error) return <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '8px', padding: '10px 14px', color: T.rose, fontSize: '0.8rem' }}>{error}</div>;
  if (!stores || stores.length === 0) return <EmptyState color={color} icon="📋" title="No stores" hint="No stores returned." />;

  const COLS = [
    ['Today', 'today', 'pct'], ['7-day', 'd7', 'pct'], ['30-day', 'd30', 'pct'],
    ['Audit', 'audit', 'pct'], ['Periodic', 'periodic', 'pct'], ['Training', 'training', 'pct'],
    ['Overdue', 'overdue', 'num'],
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <CountPill color={color}>{stores.length} stores</CountPill>
        {loadingTraining && <span style={{ fontSize: '0.74rem', color: T.muted }}>loading training…</span>}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '8px' }}>
          <button className="es-press" onClick={() => exportAll('csv')} style={{ padding: '6px 12px', borderRadius: '7px', background: T.card2, color: T.muted, border: `0.5px solid ${T.border}`, fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer' }}>⤓ CSV</button>
          <button className="es-press" onClick={() => exportAll('xlsx')} style={{ padding: '6px 12px', borderRadius: '7px', background: color, color: '#05181A', border: 'none', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer' }}>⤓ XLSX</button>
        </div>
      </div>

      {/* top stat cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' }} className="es-in">
        <StatCard label="Stores" value={stores.length} color={color} />
        {KPIS.map((k) => {
          const vals = allRows.map(k.get).filter((n) => n != null);
          const avg = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
          return <StatCard key={k.key} label={`Avg ${k.label.toLowerCase()}`} value={k.key === 'training' && loadingTraining ? '…' : fmtPct(avg)} color={pctColor(avg)} />;
        })}
      </div>

      {/* KPI visuals: 30-day ops, audit, training */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '12px' }} className="es-in">
        {KPIS.map((k) => (
          <KpiCard key={k.key} title={k.label} rows={allRows} get={k.get} color={color}
            loading={k.key === 'training' && loadingTraining} />
        ))}
      </div>

      {/* full table (periodic included here + in export) */}
      <Card style={{ gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.82rem', fontWeight: 700, color: T.text }}>All stores</span>
          <CountPill color={color}>{rows.length}</CountPill>
          <span style={{ fontSize: '0.72rem', color: T.muted, marginLeft: '6px' }}>sort by</span>
          <select value={sortKey} onChange={(e) => setSortKey(e.target.value)}
            style={{ padding: '4px 8px', borderRadius: '6px', background: T.card2, border: `0.5px solid ${T.border}`, color: T.text, fontSize: '0.76rem' }}>
            <option value="d30">Ops 30-day</option><option value="audit">Audit</option>
            <option value="training">Training</option><option value="periodic">Periodic</option>
          </select>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter stores…"
            style={{ marginLeft: 'auto', padding: '6px 10px', borderRadius: '7px', background: T.card2, border: `0.5px solid ${T.border}`, color: T.text, fontSize: '0.8rem', width: '200px' }} />
        </div>
        <div style={{ overflowX: 'auto', maxHeight: '460px', overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: T.surface, zIndex: 1 }}>
                <th style={{ textAlign: 'left', padding: '8px 10px', color: T.muted, fontWeight: 700, borderBottom: `0.5px solid ${T.border}` }}>Store</th>
                {COLS.map(([label]) => (
                  <th key={label} style={{ textAlign: 'right', padding: '8px 10px', color: T.muted, fontWeight: 700, borderBottom: `0.5px solid ${T.border}`, whiteSpace: 'nowrap' }}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="es-stagger">
              {rows.map((r) => (
                <tr key={r.id} style={{ borderBottom: `0.5px solid ${T.border}` }}>
                  <td style={{ padding: '7px 10px', color: T.text, fontWeight: 600, whiteSpace: 'nowrap' }}>{r.name}</td>
                  {COLS.map(([label, field, type]) => {
                    const v = r[field];
                    const isPct = type === 'pct';
                    return (
                      <td key={label} style={{ padding: '7px 10px', textAlign: 'right', whiteSpace: 'nowrap', color: isPct ? pctColor(v) : T.text, fontWeight: isPct ? 700 : 500 }}>
                        {field === 'training' && loadingTraining && v == null ? '…' : (v == null ? '—' : isPct ? fmtPct(v) : v)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Toast toast={toast} />
    </div>
  );
}
