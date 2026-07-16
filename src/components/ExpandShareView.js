import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import * as XLSX from 'xlsx';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';
import { ModuleHeader, EmptyState, Spinner, CountPill, useToast, Toast } from './ModuleKit';
import { ExpandShareOverview } from './ExpandShareOverview';

// ── helpers ────────────────────────────────────────────────────────────────
const pct = (s) => { const n = parseInt(s, 10); return Number.isFinite(n) ? n : null; };
const pctColor = (n) => (n == null ? T.muted : n >= 80 ? T.green : n >= 50 ? T.amber : T.rose);
const isStore = (rep) => !rep.location?.is_management_level || rep.location_count === 0;
const fmtDate = (iso) => {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }); }
  catch { return iso; }
};
const fmtDateTime = (iso) => {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  catch { return iso; }
};

const chip = (text, color, key) => (
  <span key={key} style={{ background: T.card2, color, border: `0.5px solid ${color}`, borderRadius: '999px', padding: '1px 9px', fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap' }}>
    {text}
  </span>
);

// A labelled percentage with a thin progress bar.
function Metric({ label, value }) {
  const n = pct(value);
  const c = pctColor(n);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 }}>
      <span style={{ fontSize: '0.62rem', color: T.muted, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</span>
      <span style={{ fontSize: '1rem', color: c, fontWeight: 800, lineHeight: 1 }}>{n == null ? '—' : `${n}%`}</span>
      <div style={{ height: '3px', borderRadius: '2px', background: T.card2, overflow: 'hidden' }}>
        <div style={{ width: `${n || 0}%`, height: '100%', background: c }} />
      </div>
    </div>
  );
}

// ── overview card (one per region/district/store node) ───────────────────────
function OverviewCard({ rep, onOpen, color }) {
  const name = rep.location_display_name || rep.location?.label || `#${rep.location?.id}`;
  const store = isStore(rep);
  const overdue = rep.overdue_task_count || 0;
  const periodicDue = rep.periodic_due || 0;
  const auditsDue = rep.audits_due || 0;
  const [hover, setHover] = useState(false);

  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={() => onOpen(rep)}
      style={{
        cursor: 'pointer', display: 'flex',
        transform: hover ? 'translateY(-2px)' : 'none',
        transition: 'transform 0.12s ease',
      }}
    >
    <Card
      style={{
        gap: '12px',
        borderColor: hover ? color : `${T.border}`,
        borderLeft: `3px solid ${store ? color : T.navyHi}`,
        boxShadow: hover ? `0 6px 18px ${color}22` : undefined,
        transition: 'box-shadow 0.15s ease, border-color 0.15s ease',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <span style={{ fontWeight: 700, color: T.text, fontSize: '0.95rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
        <span style={{ fontSize: '0.66rem', color: T.dim, flexShrink: 0 }}>
          {store ? 'Store' : `${rep.location_count} location${rep.location_count === 1 ? '' : 's'}`}
        </span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '12px' }}>
        <Metric label="Ops today" value={rep.todays_ops_percent_completed} />
        <Metric label="Ops 7d" value={rep.seven_day_ops_percent_completed} />
        <Metric label="Periodic" value={rep.periodic_percent_completed} />
        <Metric label="Audits" value={rep.audits_percent_completed} />
      </div>

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        {overdue > 0 && chip(`${overdue} overdue`, T.rose, 'od')}
        {periodicDue > 0 && chip(`${periodicDue} periodic due`, T.amber, 'pd')}
        {auditsDue > 0 && chip(`${auditsDue} audits due`, T.amber, 'ad')}
        {overdue === 0 && periodicDue === 0 && auditsDue === 0 && chip('on track', T.green, 'ok')}
      </div>
    </Card>
    </div>
  );
}

// ── store detail: the 4 lists ────────────────────────────────────────────────
const TABS = [
  { key: 'tracks',     label: 'Learning Tracks' },
  { key: 'operations', label: 'Daily Checklist' },
  { key: 'periodic',   label: 'Period Checklist' },
  { key: 'audits',     label: 'Audit Checklist' },
];

function HistoryRow({ h }) {
  const done = !!h.completed_date;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '4px 0', fontSize: '0.74rem', borderTop: `0.5px solid ${T.border}` }}>
      <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: done ? T.green : T.rose, flexShrink: 0 }} />
      <span style={{ color: T.text, minWidth: '140px' }}>{fmtDateTime(h.completed_date || h.created_date)}</span>
      <span style={{ color: T.muted, flex: 1 }}>{h.completed_by || (done ? '—' : 'not completed')}</span>
      {h.over_due_submission && chip('overdue', T.amber, 'ov')}
    </div>
  );
}

function ChecklistItemRow({ item, locationId, kind, color }) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState(null);
  const [loadingHist, setLoadingHist] = useState(false);
  const periodic = kind === 'periodic';
  const canHistory = periodic; // history endpoint is the irregular-task one

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && canHistory && history === null) {
      setLoadingHist(true);
      try {
        const h = await invoke('expandshare_task_history', { taskId: item.id, locationId });
        setHistory(h);
      } catch (e) { setHistory([]); }
      finally { setLoadingHist(false); }
    }
  };

  const statusChip = periodic
    ? (item.overdue ? chip(`${item.days_remaining}d overdue`, T.rose, 's')
       : item.days_remaining != null ? chip(`due in ${item.days_remaining}d`, T.amber, 's')
       : chip('scheduled', T.muted, 's'))
    : (item.completed ? chip('complete', T.green, 's')
       : chip(`${item.completed_count}/${item.total_count}`, item.completed_count ? T.amber : T.rose, 's'));

  return (
    <div style={{ borderBottom: `0.5px solid ${T.border}` }}>
      <div
        onClick={canHistory ? toggle : undefined}
        style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '9px 4px', cursor: canHistory ? 'pointer' : 'default' }}
      >
        <span style={{ flex: 1, color: T.text, fontSize: '0.82rem', fontWeight: 600 }}>{item.label}</span>
        {item.last_score != null && chip(
          item.last_max_score ? `score ${Math.round(item.last_score)}/${Math.round(item.last_max_score)}` : `score ${Math.round(item.last_score)}`,
          T.accent, 'sc')}
        {item.last_completed_date && (
          <span style={{ fontSize: '0.68rem', color: T.muted }}>
            last {fmtDate(item.last_completed_date)}{item.last_completed_by ? ` · ${item.last_completed_by}` : ''}
          </span>
        )}
        {statusChip}
        {canHistory && <span style={{ color: T.dim, fontSize: '0.7rem', width: '12px' }}>{open ? '▾' : '▸'}</span>}
      </div>
      {open && canHistory && (
        <div className="es-in" style={{ padding: '4px 4px 12px 16px' }}>
          {loadingHist ? <Spinner color={color} label="Loading history…" />
            : history && history.length ? history.map((h) => <HistoryRow key={h.id} h={h} />)
            : <span style={{ fontSize: '0.74rem', color: T.dim }}>No history.</span>}
        </div>
      )}
    </div>
  );
}

// ── Learning Tracks tab: members of the location → each member's tracks ──────
function TrackRow({ t }) {
  const done = !!t.completed_date || t.percentage_complete >= 100;
  const started = t.items_completed > 0 || t.percentage_complete > 0;
  const state = done ? { label: 'done', color: T.green } : started ? { label: 'in progress', color: T.amber } : { label: 'not started', color: T.dim };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.76rem', padding: '3px 0' }}>
      <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: state.color, flexShrink: 0 }} title={state.label} />
      <span style={{ flex: 1, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</span>
      <span style={{ color: T.muted }}>{t.items_completed}/{t.items_total}</span>
      <span style={{ color: state.color, fontWeight: 700, width: '42px', textAlign: 'right' }}>{Math.round(t.percentage_complete)}%</span>
      {t.days_remaining != null && !done && (
        <span style={{ fontSize: '0.68rem', color: t.days_remaining < 0 ? T.rose : T.dim, width: '70px', textAlign: 'right' }}>
          {t.days_remaining < 0 ? `${-t.days_remaining}d overdue` : `${t.days_remaining}d left`}
        </span>
      )}
    </div>
  );
}

function MemberRow({ m, color }) {
  const [open, setOpen] = useState(false);
  const [tracks, setTracks] = useState(null);
  const [loading, setLoading] = useState(false);
  const trainPct = m.event_assigned ? Math.round((m.event_completed / m.event_assigned) * 100) : null;
  const certPct = m.cert_assigned ? Math.round((m.cert_completed / m.cert_assigned) * 100) : null;
  const roleLabel = m.career_role || m.role;

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && tracks === null) {
      setLoading(true);
      try { setTracks(await invoke('expandshare_user_learningtracks', { userId: m.user_id })); }
      catch { setTracks([]); }
      finally { setLoading(false); }
    }
  };

  return (
    <div style={{ borderBottom: `0.5px solid ${T.border}` }}>
      <div onClick={toggle} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '9px 4px', cursor: 'pointer', flexWrap: 'wrap' }}>
        <span style={{ flex: 1, minWidth: '160px', color: T.text, fontSize: '0.82rem', fontWeight: 600 }}>
          {m.full_name}{roleLabel ? <span style={{ color: T.dim, fontWeight: 400 }}> · {roleLabel}</span> : null}
        </span>
        {trainPct != null && (
          <span title={`Training events ${m.event_completed}/${m.event_assigned}`} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ fontSize: '0.62rem', color: T.muted }}>TRAIN</span>{chip(`${trainPct}%`, pctColor(trainPct), 'tp')}
          </span>
        )}
        {certPct != null
          ? <span title={`Cert requirements ${m.cert_completed}/${m.cert_assigned}`} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '0.62rem', color: T.muted }}>CERT</span>{chip(`${certPct}%`, pctColor(certPct), 'cp')}
            </span>
          : <span title="No role certification requirements assigned" style={{ fontSize: '0.62rem', color: T.dim }}>no cert reqs</span>}
        <span style={{ color: T.dim, fontSize: '0.7rem', width: '12px' }}>{open ? '▾' : '▸'}</span>
      </div>
      {open && (
        <div className="es-in" style={{ padding: '4px 4px 12px 16px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
          {loading ? <Spinner color={color} label="Loading tracks…" />
            : tracks && tracks.length ? tracks.map((t) => <TrackRow key={t.id} t={t} />)
            : <span style={{ fontSize: '0.74rem', color: T.dim }}>No learning tracks assigned.</span>}
        </div>
      )}
    </div>
  );
}

function MembersTraining({ locationId, color }) {
  const [members, setMembers] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true); setError(null); setMembers(null);
    invoke('expandshare_location_members', { locationId })
      .then((m) => { if (active) setMembers(m); })
      .catch((e) => { if (active) setError(String(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [locationId]);

  if (loading) return <Spinner color={color} label="Loading members…" />;
  if (error) return <div style={{ padding: '12px', color: T.rose, fontSize: '0.8rem' }}>{error}</div>;
  if (!members || !members.length) return <EmptyState color={color} icon="🎓" title="No members" hint="No active members at this location." />;

  const [detailBusy, setDetailBusy] = useState(false);
  const [toast, showToast] = useToast();
  const filtered = q.trim() ? members.filter((m) => m.full_name.toLowerCase().includes(q.trim().toLowerCase())) : members;

  // One row per member-per-track. Fetches every member's tracks (batched).
  const exportDetailed = async () => {
    if (detailBusy) return;
    setDetailBusy(true);
    try {
      const records = [];
      const batch = 5;
      for (let i = 0; i < members.length; i += batch) {
        const slice = members.slice(i, i + batch);
        const results = await Promise.all(slice.map(async (m) => {
          try { return { m, tracks: await invoke('expandshare_user_learningtracks', { userId: m.user_id }) }; }
          catch { return { m, tracks: [] }; }
        }));
        for (const { m, tracks } of results) {
          if (!tracks.length) {
            records.push({ Member: m.full_name, Role: m.career_role || m.role, Track: '(none)', 'Items Completed': '', 'Items Total': '', '% Complete': '', Status: '', 'Due Date': '', 'Days Remaining': '' });
          } else {
            for (const t of tracks) {
              records.push({
                Member: m.full_name, Role: m.career_role || m.role, Track: t.title,
                'Items Completed': t.items_completed, 'Items Total': t.items_total,
                '% Complete': Math.round(t.percentage_complete), Status: t.status,
                'Due Date': t.due_date ? String(t.due_date).slice(0, 10) : '',
                'Days Remaining': t.days_remaining ?? '',
              });
            }
          }
        }
      }
      const ws = XLSX.utils.json_to_sheet(records);
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Training detail');
      const u = URL.createObjectURL(new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const a = document.createElement('a'); a.href = u; a.download = `expandshare-training-detail-${locationId}.xlsx`; a.click(); URL.revokeObjectURL(u);
      showToast(`Detailed training exported — ${records.length} rows`);
    } finally { setDetailBusy(false); }
  };

  const exportMembers = (kind) => {
    const records = members.map((m) => ({
      Member: m.full_name, Email: m.email, Role: m.career_role || m.role,
      'Training %': m.event_assigned ? Math.round((m.event_completed / m.event_assigned) * 100) : '',
      'Events Completed': m.event_completed, 'Events Assigned': m.event_assigned,
      'Cert %': m.cert_assigned ? Math.round((m.cert_completed / m.cert_assigned) * 100) : '',
      'Certs Completed': m.cert_completed, 'Certs Assigned': m.cert_assigned,
    }));
    const ws = XLSX.utils.json_to_sheet(records);
    const base = `expandshare-members-${locationId}`;
    const blob = (data, mime) => { const u = URL.createObjectURL(new Blob([data], { type: mime })); const a = document.createElement('a'); a.href = u; a.download = `${base}.${kind}`; a.click(); URL.revokeObjectURL(u); };
    if (kind === 'csv') blob(XLSX.utils.sheet_to_csv(ws), 'text/csv;charset=utf-8');
    else { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Members'); blob(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); }
    showToast(`Members exported (${kind.toUpperCase()}) — ${members.length} members`);
  };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '0.74rem', color: T.muted }}>{members.length} member{members.length === 1 ? '' : 's'} · click to see training tracks</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…"
          style={{ marginLeft: 'auto', padding: '5px 9px', borderRadius: '7px', background: T.card2, border: `0.5px solid ${T.border}`, color: T.text, fontSize: '0.78rem', width: '160px' }} />
        <button className="es-press" onClick={() => exportMembers('csv')}
          style={{ padding: '5px 10px', borderRadius: '7px', background: T.card2, color: T.muted, border: `0.5px solid ${T.border}`, fontSize: '0.74rem', fontWeight: 600, cursor: 'pointer' }}>⤓ CSV</button>
        <button className="es-press" onClick={() => exportMembers('xlsx')}
          style={{ padding: '5px 10px', borderRadius: '7px', background: color, color: '#05181A', border: 'none', fontSize: '0.74rem', fontWeight: 700, cursor: 'pointer' }}>⤓ XLSX</button>
        <button className="es-press" onClick={exportDetailed} disabled={detailBusy}
          title="One row per member per learning track (fetches every member's tracks)"
          style={{ padding: '5px 10px', borderRadius: '7px', background: T.card2, color: T.text, border: `0.5px solid ${color}`, fontSize: '0.74rem', fontWeight: 700, cursor: detailBusy ? 'default' : 'pointer', opacity: detailBusy ? 0.6 : 1 }}>
          {detailBusy ? 'Building…' : '⤓ Detailed'}
        </button>
      </div>
      <div className="es-in es-stagger">
        {filtered.map((m) => <MemberRow key={m.user_id} m={m} color={color} />)}
      </div>
      <Toast toast={toast} />
    </div>
  );
}

function StoreDetail({ rep, onBack, color }) {
  const locationId = rep.location.id;
  const [tab, setTab] = useState('operations');
  const [items, setItems] = useState({});      // kind -> array
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const loadTab = useCallback(async (kind) => {
    if (kind === 'tracks') return;
    setLoading(true); setError(null);
    try {
      const r = await invoke('expandshare_checklist', { locationId, kind });
      setItems((p) => ({ ...p, [kind]: r }));
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }, [locationId]);

  useEffect(() => { if (tab !== 'tracks' && !items[tab]) loadTab(tab); }, [tab, items, loadTab]);

  const current = items[tab] || [];
  const name = rep.location_display_name || rep.location?.label;

  return (
    <div className="es-in" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
        <button onClick={onBack} className="es-press" style={{ background: T.card2, border: `0.5px solid ${T.border}`, color: T.muted, borderRadius: '7px', padding: '5px 12px', fontSize: '0.78rem', cursor: 'pointer' }}>← Back</button>
        <h3 style={{ margin: 0, color: T.text, fontSize: '1.05rem' }}>{name}</h3>
      </div>

      {/* overview rollup for this store */}
      <Card style={{ gap: '12px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '14px' }}>
          <Metric label="Ops today" value={rep.todays_ops_percent_completed} />
          <Metric label="Ops 7-day" value={rep.seven_day_ops_percent_completed} />
          <Metric label="Ops 30-day" value={rep.thirty_day_ops_percent_completed} />
          <Metric label="Periodic" value={rep.periodic_percent_completed} />
          <Metric label="Audits" value={rep.audits_percent_completed} />
          <Metric label="Avg audit score" value={rep.avg_audit_score} />
        </div>
      </Card>

      {/* tabs */}
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        {TABS.map((t) => {
          const active = tab === t.key;
          const n = items[t.key]?.length;
          return (
            <button key={t.key} onClick={() => setTab(t.key)} className="es-press"
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '7px',
                padding: '7px 14px', borderRadius: '8px', fontSize: '0.8rem', fontWeight: 700, cursor: 'pointer',
                background: active ? `${color}1f` : T.card2,
                border: `1px solid ${active ? color : T.border}`,
                color: active ? color : T.muted,
              }}>
              {t.label}
              {n > 0 && <CountPill color={color}>{n}</CountPill>}
            </button>
          );
        })}
      </div>

      <Card>
        {tab === 'tracks' ? (
          <MembersTraining locationId={locationId} color={color} />
        ) : loading ? (
          <Spinner color={color} label="Loading…" />
        ) : error ? (
          <div style={{ padding: '12px', color: T.rose, fontSize: '0.8rem' }}>{error}</div>
        ) : current.length === 0 ? (
          <EmptyState color={color} icon="📋" title="Nothing here yet"
            hint={`No ${TABS.find(t => t.key === tab)?.label.toLowerCase()} items at this store.`} />
        ) : (
          <div className="es-in es-stagger">
            {current.map((item) => (
              <ChecklistItemRow key={item.id} item={item} locationId={locationId} kind={tab} color={color} />
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

// ── credential gate ──────────────────────────────────────────────────────────
function CredPrompt({ onSaved, addLog, color }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);
  const input = { width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: '7px', background: T.card2, border: `0.5px solid ${T.border}`, color: T.text, fontSize: '0.85rem' };

  const save = async () => {
    setSaving(true); setErr(null);
    try {
      const r = await invoke('expandshare_save_credentials', { email: email.trim(), password });
      if (r.success) { addLog?.('ExpandShare credentials saved', 'success'); onSaved(); }
      else setErr(r.message || 'Save failed');
    } catch (e) { setErr(String(e)); }
    finally { setSaving(false); }
  };

  return (
    <Card style={{ maxWidth: '420px', gap: '12px' }}>
      <CardHeader title="ExpandShare Login" subtitle="Stored in the OS keyring. Used for app.expandshare.com + olympus reporting." />
      <input style={input} placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input style={input} type="password" placeholder="password" value={password} onChange={(e) => setPassword(e.target.value)} />
      {err && <div style={{ color: T.rose, fontSize: '0.78rem' }}>{err}</div>}
      <button onClick={save} disabled={saving || !email || !password} className="es-press"
        style={{ alignSelf: 'flex-start', padding: '8px 16px', borderRadius: '7px', background: color, color: '#05181A', border: 'none', fontWeight: 700, fontSize: '0.82rem', cursor: saving ? 'default' : 'pointer', opacity: saving || !email || !password ? 0.6 : 1 }}>
        {saving ? 'Saving…' : 'Save & Connect'}
      </button>
    </Card>
  );
}

// ── main view ────────────────────────────────────────────────────────────────
export function ExpandShareView({ addLog, onExit }) {
  const color = colorForKey('ExpandShare');
  const [credsReady, setCredsReady] = useState(null); // null = checking
  const [stack, setStack] = useState([]);             // breadcrumb of EsLocation nodes
  const [children, setChildren] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [store, setStore] = useState(null);           // selected store report (detail)
  const [mode, setMode] = useState('overview');       // 'overview' (all stores) | 'browse'

  // While the credential gate is up, Esc returns to Home.
  useEffect(() => {
    if (credsReady === true || !onExit) return;
    const h = (e) => { if (e.key === 'Escape') onExit(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [credsReady, onExit]);

  useEffect(() => {
    invoke('expandshare_has_credentials')
      .then((r) => setCredsReady(!!r.success))
      .catch(() => setCredsReady(false));
  }, []);

  const loadNode = useCallback(async (node) => {
    setLoading(true); setError(null); setStore(null);
    try {
      const kids = await invoke('expandshare_children', { locationId: node.id });
      setChildren(kids);
    } catch (e) { setError(String(e)); setChildren([]); }
    finally { setLoading(false); }
  }, []);

  // Boot: load root, then its children.
  const boot = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const root = await invoke('expandshare_root');
      setStack([root]);
      await loadNode(root);
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  }, [loadNode]);

  useEffect(() => { if (credsReady && mode === 'browse' && stack.length === 0) boot(); }, [credsReady, mode, stack.length, boot]);

  const openRep = (rep) => {
    if (isStore(rep)) { setStore(rep); return; }
    const node = { id: rep.location.id, label: rep.location_display_name || rep.location.label, is_management_level: true };
    setStack((s) => [...s, node]);
    loadNode(node);
  };

  const gotoCrumb = (idx) => {
    const node = stack[idx];
    setStack((s) => s.slice(0, idx + 1));
    setStore(null);
    loadNode(node);
  };

  if (credsReady === null) return <Spinner color={color} label="Checking ExpandShare credentials…" />;
  if (!credsReady) return <ExpandShareGate onSaved={() => setCredsReady(true)} addLog={addLog} color={color} />;

  const breadcrumb = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', fontSize: '0.82rem' }}>
      {stack.map((n, i) => (
        <React.Fragment key={n.id}>
          {i > 0 && <span style={{ color: T.dim }}>/</span>}
          <button onClick={() => gotoCrumb(i)} className="es-press"
            style={{ background: 'none', border: 'none', color: i === stack.length - 1 && !store ? T.text : color, cursor: 'pointer', fontWeight: 600, fontSize: '0.82rem', padding: '2px 4px' }}>
            {n.label || `#${n.id}`}
          </button>
        </React.Fragment>
      ))}
      {store && <><span style={{ color: T.dim }}>/</span><span style={{ color: T.text, fontWeight: 600 }}>{store.location_display_name || store.location.label}</span></>}
    </div>
  );

  const refreshBtn = (
    <button onClick={boot} disabled={loading} className="es-press"
      style={{ padding: '6px 14px', borderRadius: '7px', background: color, color: '#05181A', border: 'none', fontSize: '0.8rem', fontWeight: 700, cursor: loading ? 'default' : 'pointer', opacity: loading ? 0.6 : 1 }}>
      {loading ? 'Loading…' : 'Refresh'}
    </button>
  );

  const modeToggle = (
    <div style={{ display: 'flex', gap: '6px' }}>
      {[['overview', 'Overview'], ['browse', 'Browse stores']].map(([k, lbl]) => (
        <button key={k} className="es-press" onClick={() => setMode(k)}
          style={{ padding: '6px 14px', borderRadius: '7px', fontSize: '0.8rem', fontWeight: 700, cursor: 'pointer',
            background: mode === k ? T.glow : T.card2, border: `1px solid ${mode === k ? color : T.border}`, color: mode === k ? color : T.muted }}>
          {lbl}
        </button>
      ))}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>
      <ModuleHeader color={color} title="ExpandShare" subtitle="Checklists, audits & training across all stores" right={mode === 'browse' ? refreshBtn : null} />
      {modeToggle}

      {mode === 'overview' ? (
        <ExpandShareOverview color={color} addLog={addLog} />
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginTop: '-6px' }}>
            {breadcrumb}
          </div>

          {error && (
            <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '8px', padding: '10px 14px', color: T.rose, fontSize: '0.8rem' }}>
              {error}
            </div>
          )}

          {store ? (
            <StoreDetail rep={store} onBack={() => setStore(null)} color={color} />
          ) : loading ? (
            <Spinner color={color} label="Loading locations…" />
          ) : children.length === 0 ? (
            <EmptyState color={color} icon="📋" title="No child locations"
              hint="There are no locations under this node yet." />
          ) : (
            <div className="es-in es-stagger" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(330px, 1fr))', gap: '14px', alignItems: 'start' }}>
              {children.map((rep) => (
                <OverviewCard key={rep.location?.id || rep.id} rep={rep} onOpen={openRep} color={color} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// kept separate so the gate can sit above the data flow
function ExpandShareGate({ onSaved, addLog, color }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', paddingTop: '40px' }}>
      <CredPrompt onSaved={onSaved} addLog={addLog} color={color} />
    </div>
  );
}
