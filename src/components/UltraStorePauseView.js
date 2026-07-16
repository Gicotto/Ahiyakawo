import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';
import { EmptyState, Spinner, CountPill, useToast, Toast } from './ModuleKit';
import { PauseDatePicker } from './PauseDatePicker';
import { PauseTimePicker } from './PauseTimePicker';

const input = {
  background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '7px',
  color: T.text, padding: '8px 10px', fontSize: '0.85rem', outline: 'none', width: '100%', boxSizing: 'border-box',
};
const label = { fontSize: '0.72rem', color: T.muted, marginBottom: '4px', display: 'block' };

// Split an ISO "2026-07-08T17:00:00" into the POS date + minute-of-day parts.
function isoParts(iso) {
  if (!iso) return { date: null, minute: 0 };
  return { date: iso.slice(0, 10), minute: (Number(iso.slice(11, 13)) || 0) * 60 + (Number(iso.slice(14, 16)) || 0) };
}

// Order-type availability payload (mirrors OnlineAvailTab.buildOTPayload). Pass a
// non-null `untilIso` to pause; null to resume.
function buildOTPayload(ot, untilIso) {
  const { date, minute } = isoParts(untilIso);
  const is_limited = (ot.limited_hours_start_minute ?? 0) !== 0 || (ot.limited_hours_end_minute ?? 1440) !== 1440;
  return {
    data: [{
      order_type_id: ot.order_type_id, is_limited,
      start_minute: ot.limited_hours_start_minute ?? 0, end_minute: ot.limited_hours_end_minute ?? 1440,
      is_paused: !!untilIso, pause_till_date: date, pause_till_minute: minute,
      online_future_orders: ot.future_orders, active: ot.is_active, wait_time: ot.wait_time_minutes,
    }],
    history: { limited_hours: [], paused: [], future: [] },
  };
}

function buildTPOPPayload(tpop, untilIso) {
  const { date, minute } = isoParts(untilIso);
  const orig = isoParts(tpop.paused_till);
  return {
    order_provider_adora_id: tpop.ordering_provider_id, third_party_provider_id: tpop.provider_id,
    pause: !!untilIso, pause_till_date: date, pause_till_minute: minute,
    original_pause_till_date: orig.date ?? '1/1/2020',
    original_pause_till_minute: tpop.is_paused ? (orig.minute ?? null) : null,
    store_id: String(tpop.main_store_id ?? 0),
  };
}

function isAuthError(msg) {
  const m = String(msg || '').toLowerCase();
  return m.includes('401') || m.includes('403') || m.includes('session') || m.includes('login') ||
         m.includes('unauthorized') || m.includes('expired') || m.includes('not logged');
}

export function UltraStorePauseView({ storeNumber, storeKey, snetStore, addLog }) {
  const color = colorForKey('UltraStore');
  const [toast, showToast] = useToast();

  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(null);
  const [orderTypes, setOrderTypes] = useState([]);
  const [tpops, setTpops]     = useState([]);
  const [dids, setDids]       = useState([]);
  const [ivrs, setIvrs]       = useState([]);

  // Form
  const [desc, setDesc]         = useState('Temp Close');
  const [untilDate, setUntilDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [untilMin, setUntilMin]   = useState(23 * 60); // 23:00 default
  const [selectedIvr, setSelectedIvr] = useState(null);
  const [ivrFilter, setIvrFilter] = useState('');
  const [ivrOpen, setIvrOpen]   = useState(false);
  const ivrRef = useRef(null);

  // Channel selections
  const [phonesOn, setPhonesOn] = useState(true);
  const [otOn, setOtOn]   = useState({}); // order_type_id -> bool
  const [tpopOn, setTpopOn] = useState({}); // provider_id -> bool

  const [busy, setBusy]   = useState(false);
  const [resumeModal, setResumeModal] = useState(null); // { rows, checked }

  const untilIso = useMemo(() => {
    const h = Math.floor(untilMin / 60), m = untilMin % 60;
    return `${untilDate}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
  }, [untilDate, untilMin]);
  const today = new Date().toISOString().slice(0, 10);

  // ── Load everything for the store ─────────────────────────────────────────────
  const load = useCallback(async () => {
    if (!storeNumber) return;
    setLoading(true); setError(null);
    try {
      const numbers = [snetStore?.newNum, snetStore?.oldNum].filter(Boolean).map(String);
      const [store, didList, ivrList] = await Promise.all([
        (async () => {
          if (!storeKey) return null;
          try { return await invoke('pos_get_store_data', { storeKey }); }
          catch (e) {
            if (isAuthError(e)) {
              try { await invoke('pos_auto_fetch_cookies', { storeNumber: String(storeNumber), storeKey }); } catch { /* ignore */ }
              return await invoke('pos_get_store_data', { storeKey });
            }
            throw e;
          }
        })(),
        invoke('snet_get_dids_for_store', { storeNumbers: numbers }).catch(() => []),
        invoke('snet_list_ivrs').catch(() => []),
      ]);

      const ots  = store?.online_availability?.order_types || [];
      const tps  = store?.online_availability?.third_party_providers || [];
      setOrderTypes(ots);
      setTpops(tps);
      setDids(Array.isArray(didList) ? didList : []);
      setIvrs(Array.isArray(ivrList) ? ivrList : []);
      // Default: all first-party order types on, third-party off, phones on if DIDs.
      setOtOn(Object.fromEntries(ots.map(o => [o.order_type_id, true])));
      setTpopOn(Object.fromEntries(tps.map(t => [t.provider_id, false])));
      setPhonesOn((Array.isArray(didList) && didList.length > 0));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [storeNumber, storeKey, snetStore?.newNum, snetStore?.oldNum]);

  useEffect(() => { load(); }, [load]);

  // Force-refresh: clear the SNET DID/IVR caches, then reload everything.
  const refresh = useCallback(async () => {
    try { await invoke('snet_refresh_cache'); } catch { /* ignore */ }
    load();
  }, [load]);

  // Close the IVR dropdown on outside click.
  useEffect(() => {
    const h = (e) => { if (ivrRef.current && !ivrRef.current.contains(e.target)) setIvrOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const filteredIvrs = useMemo(() => {
    const q = ivrFilter.trim().toLowerCase();
    if (!q) return ivrs.slice(0, 60);
    return ivrs.filter(i => `${i.code} ${i.name}`.toLowerCase().includes(q)).slice(0, 60);
  }, [ivrs, ivrFilter]);

  const anySelected =
    (phonesOn && dids.length > 0) ||
    orderTypes.some(o => otOn[o.order_type_id]) ||
    tpops.some(t => tpopOn[t.provider_id]);

  const ivrName = useCallback((code) => {
    const m = ivrs.find(i => i.code === code);
    return m ? `${m.code} — ${m.name}` : code;
  }, [ivrs]);

  const tallyMaker = () => {
    const s = { ok: 0, fail: 0, fails: [] };
    s.tally = (label, r) => {
      const good = r && (r.success === undefined ? true : r.success);
      if (good) s.ok += 1; else { s.fail += 1; s.fails.push(`${label}: ${r?.message || 'failed'}`); }
    };
    return s;
  };
  const report = (verb, s) => {
    if (s.fail === 0) {
      showToast(`Store ${storeNumber} ${verb} — ${s.ok} action${s.ok === 1 ? '' : 's'}`, 'success');
      addLog?.(`Ultra Store: ${storeNumber} ${verb} (${s.ok} ok)`, 'success');
    } else {
      showToast(`${storeNumber}: ${s.ok} ${verb}, ${s.fail} failed`, s.ok > 0 ? 'warn' : 'error');
      addLog?.(`Ultra Store ${storeNumber} ${verb}: ${s.ok} ok, ${s.fail} failed — ${s.fails.join(' | ')}`, 'error');
    }
  };

  // Un-pause the selected online channels (shared by both resume paths).
  const resumeOnline = async (s) => {
    for (const o of orderTypes) {
      if (!otOn[o.order_type_id]) continue;
      try { s.tally(o.name || `OT ${o.order_type_id}`, await invoke('pos_save_online_availability', { storeKey, payload: buildOTPayload(o, null) })); }
      catch (e) { s.fail += 1; s.fails.push(`${o.name}: ${String(e)}`); }
    }
    for (const t of tpops) {
      if (!tpopOn[t.provider_id]) continue;
      try { s.tally(t.name || `TPOP ${t.provider_id}`, await invoke('pos_save_tpop_availability', { storeKey, payload: buildTPOPPayload(t, null) })); }
      catch (e) { s.fail += 1; s.fails.push(`${t.name}: ${String(e)}`); }
    }
  };

  // ── Pause ─────────────────────────────────────────────────────────────────────
  const applyPause = async () => {
    if (busy) return;
    if (!anySelected) { showToast('Select at least one channel', 'warn'); return; }
    if (!desc.trim()) { showToast('Enter a description', 'warn'); return; }
    if (phonesOn && dids.length > 0 && !selectedIvr) { showToast('Pick an IVR/action code for the phones', 'warn'); return; }
    if (new Date(untilIso) <= new Date()) { showToast('Reopen date/time must be in the future', 'warn'); return; }

    setBusy(true);
    const s = tallyMaker();
    const reopenHHMM = `${String(Math.floor(untilMin / 60)).padStart(2, '0')}:${String(untilMin % 60).padStart(2, '0')}`;
    const phoneTimeTo = untilDate === today ? reopenHHMM : '23:59';
    if (phonesOn && dids.length > 0) {
      for (const d of dids) {
        try {
          s.tally(`Phone ${d.number}`, await invoke('snet_pause_did', {
            didId: d.id, desc: desc.trim(), dateFrom: today, dateTo: untilDate,
            timeFrom: '00:00', timeTo: phoneTimeTo, destCode: selectedIvr?.code || null,
          }));
        } catch (e) { s.fail += 1; s.fails.push(`Phone ${d.number}: ${String(e)}`); }
      }
    }
    for (const o of orderTypes) {
      if (!otOn[o.order_type_id]) continue;
      try { s.tally(o.name || `OT ${o.order_type_id}`, await invoke('pos_save_online_availability', { storeKey, payload: buildOTPayload(o, untilIso) })); }
      catch (e) { s.fail += 1; s.fails.push(`${o.name}: ${String(e)}`); }
    }
    for (const t of tpops) {
      if (!tpopOn[t.provider_id]) continue;
      try { s.tally(t.name || `TPOP ${t.provider_id}`, await invoke('pos_save_tpop_availability', { storeKey, payload: buildTPOPPayload(t, untilIso) })); }
      catch (e) { s.fail += 1; s.fails.push(`${t.name}: ${String(e)}`); }
    }
    report('paused', s);
    setBusy(false);
    load();
  };

  // ── Resume ────────────────────────────────────────────────────────────────────
  // Ask which phone reroutings to remove (never blanket-remove every exception).
  const startResume = async () => {
    if (busy) return;
    if (!anySelected) { showToast('Select at least one channel', 'warn'); return; }

    if (phonesOn && dids.length > 0) {
      setBusy(true);
      // Load each DID's current exceptions so the operator picks which to remove.
      const groups = new Map(); // key: didId::desc
      for (const d of dids) {
        try {
          const st = await invoke('snet_get_did_status', { didId: d.id });
          (st?.exceptions || []).forEach((e) => {
            const key = `${d.id}::${e.desc}`;
            if (!groups.has(key)) {
              groups.set(key, { key, didId: d.id, number: d.number, desc: e.desc,
                date: e.date_from === e.date_to ? e.date_from : `${e.date_from} → ${e.date_to}`,
                dest: e.dest });
            }
          });
        } catch { /* skip DID on error */ }
      }
      setBusy(false);
      const rows = [...groups.values()];
      if (rows.length === 0) {
        // No phone reroutings to remove → just resume the online channels.
        await doResume([]);
        return;
      }
      // Pre-check the exception(s) matching this form's description, if any.
      const checked = {};
      rows.forEach(r => { checked[r.key] = r.desc === desc.trim(); });
      setResumeModal({ rows, checked });
      return;
    }
    // Phones not selected → online-only resume.
    await doResume([]);
  };

  // Perform the resume: remove the chosen phone reroutings + un-pause online.
  const doResume = async (phoneGroups) => {
    setBusy(true);
    setResumeModal(null);
    const s = tallyMaker();
    for (const g of phoneGroups) {
      try { s.tally(`Phone ${g.number} · ${g.desc}`, await invoke('snet_resume_did', { didId: g.didId, desc: g.desc })); }
      catch (e) { s.fail += 1; s.fails.push(`Phone ${g.number}: ${String(e)}`); }
    }
    await resumeOnline(s);
    report('resumed', s);
    setBusy(false);
    load();
  };

  if (!storeNumber) return null;
  if (loading) return <Card><Spinner color={color} label="Loading store, phones & IVRs…" /></Card>;
  if (error) {
    return (
      <Card style={{ gap: '10px' }}>
        <div style={{ color: T.rose, fontSize: '0.84rem' }}>{error}</div>
        <button onClick={load} style={{ ...input, width: 'auto', cursor: 'pointer', color: color }}>Retry</button>
      </Card>
    );
  }

  const chkRow = (checked, onToggle, main, right) => (
    <label style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '7px 2px', cursor: 'pointer' }}>
      <input type="checkbox" checked={checked} onChange={e => onToggle(e.target.checked)} />
      <span style={{ flex: 1, color: T.text, fontSize: '0.84rem' }}>{main}</span>
      {right}
    </label>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>
      <div style={{ display: 'grid', gridTemplateColumns: window.innerWidth < 1000 ? '1fr' : '1fr 1fr', gap: '16px', alignItems: 'start' }}>
      {/* When + where */}
      <Card style={{ gap: '12px' }}>
        <CardHeader title="Pause / Resume Store" subtitle="Close the store's phones and online ordering in one place." />

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', alignItems: 'end' }}>
          <div>
            <span style={label}>Reopen date</span>
            <PauseDatePicker value={untilDate} onChange={v => setUntilDate(v || today)} />
          </div>
          <div>
            <span style={label}>Reopen time</span>
            <PauseTimePicker minuteValue={untilMin} onChange={setUntilMin} />
          </div>
          <div>
            <span style={label}>Description</span>
            <input style={input} value={desc} onChange={e => setDesc(e.target.value)} placeholder="Temp Close" />
          </div>
        </div>

        {/* IVR picker (phone routing) */}
        <div ref={ivrRef} style={{ position: 'relative' }}>
          <span style={label}>Phone routing (IVR / action code)</span>
          <button type="button" onClick={() => setIvrOpen(o => !o)}
            style={{ ...input, display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', textAlign: 'left' }}>
            <span style={{ color: selectedIvr ? T.text : T.muted }}>
              {selectedIvr ? `${selectedIvr.code} — ${selectedIvr.name}` : (ivrs.length ? 'Select IVR…' : 'No IVRs loaded')}
            </span>
            <span style={{ color: T.muted, fontSize: '0.7rem' }}>{ivrOpen ? '▲' : '▼'}</span>
          </button>
          {ivrOpen && ivrs.length > 0 && (
            <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 200, background: T.surface, border: `1px solid ${T.borderHi}`, borderRadius: '8px', maxHeight: '260px', overflowY: 'auto', boxShadow: '0 12px 36px rgba(0,0,0,0.7)' }}>
              <div style={{ padding: '6px 8px', borderBottom: `0.5px solid ${T.border}` }}>
                <input autoFocus style={{ ...input, padding: '5px 8px', fontSize: '0.8rem' }} placeholder="Filter code or name…"
                  value={ivrFilter} onChange={e => setIvrFilter(e.target.value)} />
              </div>
              {filteredIvrs.map(i => (
                <div key={i.id} onClick={() => { setSelectedIvr(i); setIvrOpen(false); }}
                  style={{ padding: '7px 12px', cursor: 'pointer', borderBottom: `0.5px solid ${T.border}`, fontSize: '0.82rem' }}
                  onMouseEnter={e => e.currentTarget.style.background = `${color}1a`}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                  <span style={{ fontWeight: 600, color: T.text }}>{i.code}</span>
                  <span style={{ color: T.muted, marginLeft: '8px' }}>{i.name}</span>
                </div>
              ))}
              {filteredIvrs.length === 0 && <div style={{ padding: '10px', color: T.muted, fontSize: '0.8rem' }}>No matches</div>}
            </div>
          )}
        </div>
      </Card>

      {/* Channels */}
      <Card style={{ gap: '6px' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
          <CardHeader title="Channels to pause / resume" subtitle="Only the checked channels are affected." />
          <button onClick={refresh} disabled={busy} title="Refresh phones & IVRs from SNET (clear cache)"
            style={{ flexShrink: 0, background: T.card2, border: `0.5px solid ${T.border}`, color: T.muted, borderRadius: '7px', padding: '4px 9px', fontSize: '0.9rem', cursor: busy ? 'default' : 'pointer', lineHeight: 1 }}>
            ↻
          </button>
        </div>

        {/* Phones */}
        <div style={{ borderBottom: `0.5px solid ${T.border}`, paddingBottom: '4px' }}>
          {dids.length > 0
            ? chkRow(phonesOn, setPhonesOn,
                <span>Phones <span style={{ color: T.dim }}>· {dids.map(d => d.number).join(', ')}</span></span>,
                <CountPill color={color}>{dids.length} DID{dids.length === 1 ? '' : 's'}</CountPill>)
            : <div style={{ padding: '7px 2px', color: T.muted, fontSize: '0.82rem' }}>No DIDs found for this store — phones can't be paused.</div>}
        </div>

        {/* First-party order types */}
        <div style={{ borderBottom: `0.5px solid ${T.border}`, paddingBottom: '4px' }}>
          <div style={{ ...label, marginTop: '6px' }}>Online order types</div>
          {orderTypes.length === 0 ? <div style={{ padding: '4px 2px', color: T.muted, fontSize: '0.8rem' }}>None.</div> :
            orderTypes.map(o => chkRow(
              !!otOn[o.order_type_id],
              (v) => setOtOn(s => ({ ...s, [o.order_type_id]: v })),
              o.name,
              <span style={{ fontSize: '0.72rem', color: o.is_paused ? T.rose : T.green }}>{o.is_paused ? 'Paused' : 'Active'}</span>,
            ))}
        </div>

        {/* Third-party providers */}
        <div>
          <div style={{ ...label, marginTop: '6px' }}>Third-party providers</div>
          {tpops.length === 0 ? <div style={{ padding: '4px 2px', color: T.muted, fontSize: '0.8rem' }}>None.</div> :
            tpops.map(t => chkRow(
              !!tpopOn[t.provider_id],
              (v) => setTpopOn(s => ({ ...s, [t.provider_id]: v })),
              t.name,
              <span style={{ fontSize: '0.72rem', color: t.is_paused ? T.rose : T.green }}>{t.is_paused ? 'Paused' : 'Active'}</span>,
            ))}
        </div>
      </Card>
      </div>

      {/* Actions */}
      <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
        <button onClick={applyPause} disabled={busy || !anySelected}
          style={{ padding: '10px 20px', borderRadius: '8px', background: busy || !anySelected ? T.card2 : color, color: busy || !anySelected ? T.muted : '#05181A', border: 'none', fontWeight: 700, fontSize: '0.88rem', cursor: busy || !anySelected ? 'default' : 'pointer' }}>
          {busy ? 'Working…' : `Pause store until ${untilDate} ${String(Math.floor(untilMin / 60)).padStart(2, '0')}:${String(untilMin % 60).padStart(2, '0')}`}
        </button>
        <button onClick={startResume} disabled={busy || !anySelected}
          style={{ padding: '10px 18px', borderRadius: '8px', background: T.card2, color: T.text, border: `0.5px solid ${T.border}`, fontWeight: 700, fontSize: '0.85rem', cursor: busy || !anySelected ? 'default' : 'pointer', opacity: busy || !anySelected ? 0.6 : 1 }}>
          Resume selected
        </button>
      </div>

      <span style={{ fontSize: '0.72rem', color: T.dim }}>
        Phones route to the selected IVR until the reopen time (same-day) or through the reopen date (multi-day); online ordering pauses to the exact reopen date &amp; time.
      </span>

      {/* Resume: pick which phone reroutings to remove */}
      {resumeModal && (
        <div onMouseDown={(e) => { if (e.target === e.currentTarget) setResumeModal(null); }}
          style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: '14px', padding: '22px', width: '520px', maxWidth: '94vw', maxHeight: '80vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <h2 style={{ margin: '0 0 4px', color: T.text, fontSize: '1.02rem', fontWeight: 700 }}>Remove phone reroutings?</h2>
              <p style={{ margin: 0, color: T.muted, fontSize: '0.8rem', lineHeight: 1.5 }}>
                This DID has the reroutings below. Check only the ones to remove — others stay in place. Online ordering will also resume for the checked channels.
              </p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {resumeModal.rows.map((r) => (
                <label key={r.key} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 10px', borderRadius: '8px', background: T.card2, border: `0.5px solid ${resumeModal.checked[r.key] ? color : T.border}`, cursor: 'pointer' }}>
                  <input type="checkbox" checked={!!resumeModal.checked[r.key]}
                    onChange={(e) => setResumeModal(m => ({ ...m, checked: { ...m.checked, [r.key]: e.target.checked } }))} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ color: T.text, fontSize: '0.84rem', fontWeight: 600 }}>{r.desc || '(no description)'}</div>
                    <div style={{ color: T.muted, fontSize: '0.72rem' }}>DID {r.number} · {r.date} · → {ivrName(r.dest)}</div>
                  </div>
                </label>
              ))}
            </div>

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
              <button onClick={() => setResumeModal(m => ({ ...m, checked: Object.fromEntries(m.rows.map(r => [r.key, true])) }))}
                style={{ background: 'none', border: 'none', color: T.muted, fontSize: '0.76rem', cursor: 'pointer', textDecoration: 'underline' }}>Select all</button>
              <div style={{ display: 'flex', gap: '10px' }}>
                <button onClick={() => setResumeModal(null)}
                  style={{ padding: '8px 16px', borderRadius: '8px', background: 'transparent', border: `1px solid ${T.border}`, color: T.muted, fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer' }}>Cancel</button>
                <button onClick={() => doResume(resumeModal.rows.filter(r => resumeModal.checked[r.key]))}
                  style={{ padding: '8px 18px', borderRadius: '8px', background: color, border: 'none', color: '#05181A', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer' }}>
                  Resume
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <Toast toast={toast} />
    </div>
  );
}
