import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { SM_BORDER, SM_BTN, SM_INPUT_BG, HOVER_BTN } from '../constants/storeManagerStyles';
import { IA_OVERLAY } from '../constants/itemAvailStyles';
import { OA_CHK, OA_LBL, OA_NUM } from '../constants/onlineAvailStyles';
import { T } from '../constants/theme';
import { PauseDatePicker } from './PauseDatePicker';
import { PauseTimePicker } from './PauseTimePicker';

// ── Pause date/time helpers (same as OnlineAvailTab) ─────────────────────────

function splitPauseTill(iso) {
  if (!iso) return { date: null, minute: 0 };
  return {
    date: iso.slice(0, 10),
    minute: (Number(iso.slice(11, 13)) || 0) * 60 + (Number(iso.slice(14, 16)) || 0),
  };
}
function patchPauseTillDate(current, newDate) {
  if (!newDate) return null;
  const h = current ? current.slice(11, 13) : '00';
  const m = current ? current.slice(14, 16) : '00';
  return `${newDate}T${h}:${m}:00`;
}
function patchPauseTillMinutes(current, totalMin) {
  const date = current ? current.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const h = Math.floor(totalMin / 60), m = totalMin % 60;
  return `${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
}

// ── Payload builders (same logic as OnlineAvailTab) ───────────────────────────

function buildOTPayload(ot) {
  const { date: pauseDate, minute: pauseMinute } = splitPauseTill(ot.paused_till);
  return {
    data: [{
      order_type_id: ot.order_type_id,
      is_limited: ot.is_limited ?? false,
      start_minute: ot.limited_hours_start_minute ?? 0,
      end_minute: ot.limited_hours_end_minute ?? 1440,
      is_paused: ot.is_paused,
      pause_till_date: pauseDate,
      pause_till_minute: pauseMinute,
      online_future_orders: ot.future_orders,
      active: ot.is_active,
      wait_time: ot.wait_time_minutes ?? 0,
    }],
    history: { limited_hours: [], paused: [], future: [] },
  };
}

function buildTPOPPayload(tpop, original) {
  const { date: pauseDate,  minute: pauseMinute }  = splitPauseTill(tpop.paused_till);
  const { date: origDate,   minute: origMinute }   = splitPauseTill(original?.paused_till);
  return {
    order_provider_adora_id:  tpop.ordering_provider_id,
    third_party_provider_id:  tpop.provider_id,
    pause:                    tpop.is_paused,
    pause_till_date:          pauseDate,
    pause_till_minute:        pauseMinute,
    original_pause_till_date: origDate ?? '1/1/2020',
    original_pause_till_minute: original?.is_paused ? (origMinute ?? null) : null,
    store_id:                 String(tpop.main_store_id ?? 0),
  };
}

// ── Main component ────────────────────────────────────────────────────────────

export function BulkOnlineAvailModal({ availability, stores = [], currentStore = null, log, onClose }) {
  const orderTypes    = availability?.order_types           || [];
  const tpopProviders = availability?.third_party_providers || [];

  // ── Editable state: mirrors current store values, user modifies before applying ──
  const [localOT, setLocalOT] = React.useState(() =>
    orderTypes.map(o => ({
      ...o,
      is_limited: (o.limited_hours_start_minute ?? 0) !== 0 || (o.limited_hours_end_minute ?? 1440) !== 1440,
    }))
  );
  const [localTPOP, setLocalTPOP] = React.useState(() =>
    tpopProviders.map(t => ({ ...t }))
  );

  // ── Which cards are included in the bulk push ─────────────────────────────
  const [selectedOTs,   setSelectedOTs]   = React.useState(() => new Set(orderTypes.map(o => o.order_type_id)));
  const [selectedTPOPs, setSelectedTPOPs] = React.useState(() => new Set(tpopProviders.map(t => t.provider_id)));

  function updateOT(idx, field, val) {
    setLocalOT(prev => prev.map((o, i) => i !== idx ? o : { ...o, [field]: val }));
  }
  function updateTPOP(idx, field, val) {
    setLocalTPOP(prev => prev.map((t, i) => i !== idx ? t : { ...t, [field]: val }));
  }
  function toggleOT(id) {
    setSelectedOTs(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }
  function toggleTPOP(id) {
    setSelectedTPOPs(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  // ── Store selection ───────────────────────────────────────────────────────
  const [storeSearch,    setStoreSearch]    = React.useState('');
  const [selectedStores, setSelectedStores] = React.useState(
    () => currentStore ? new Set([currentStore.store_key]) : new Set()
  );

  const filteredStores = React.useMemo(() => {
    const q = storeSearch.toLowerCase();
    return q ? stores.filter(s =>
      (s.store_name || '').toLowerCase().includes(q) ||
      (s.city || '').toLowerCase().includes(q) ||
      String(s.pos_store_number || '').includes(storeSearch))
    : stores;
  }, [stores, storeSearch]);

  function toggleStore(key) {
    setSelectedStores(prev => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n; });
  }
  function selectAllStores()   { setSelectedStores(new Set(filteredStores.map(s => s.store_key))); }
  function deselectAllStores() { setSelectedStores(new Set()); }

  // ── Execution ─────────────────────────────────────────────────────────────
  const [executing,   setExecuting]   = React.useState(false);
  const [progress,    setProgress]    = React.useState(null);
  const [done,        setDone]        = React.useState(false);
  const [resultToast, setResultToast] = React.useState(null);

  const targetStoreList  = stores.filter(s => selectedStores.has(s.store_key));
  const activeOTs        = localOT.filter(o => selectedOTs.has(o.order_type_id));
  const activeTPOPs      = localTPOP.filter(t => selectedTPOPs.has(t.provider_id));
  const totalTargets     = (activeOTs.length + activeTPOPs.length) * targetStoreList.length;
  const canExecute       = (activeOTs.length > 0 || activeTPOPs.length > 0) && selectedStores.size > 0 && !executing;

  async function execute() {
    if (!canExecute) return;

    const otNames   = activeOTs.map(o => o.alias || o.name).join(', ');
    const tpopNames = activeTPOPs.map(t => t.name).join(', ');
    const targets   = [otNames, tpopNames].filter(Boolean).join(' · ');

    setExecuting(true);
    setProgress({ done: 0, total: totalTargets, storeLabel: '', errors: [] });
    log(`Bulk online avail started — ${activeOTs.length + activeTPOPs.length} target${activeOTs.length + activeTPOPs.length !== 1 ? 's' : ''} × ${targetStoreList.length} store${targetStoreList.length !== 1 ? 's' : ''} | ${targets}`, 'info');

    const succeeded = [];
    const failed    = [];

    for (const store of targetStoreList) {
      const sk        = store.store_key;
      const storeName = store.store_name;
      setProgress(p => ({ ...p, storeLabel: storeName }));

      let sd;
      try {
        sd = await invoke('pos_get_store_data', { storeKey: sk });
      } catch (e) {
        const msg = String(e);
        log(`Bulk ✗ ${storeName}: could not load store data — ${msg}`, 'error');
        const cnt = activeOTs.length + activeTPOPs.length;
        for (let i = 0; i < cnt; i++) failed.push({ store: storeName, name: '(store load failed)', msg });
        setProgress(p => ({ ...p, done: p.done + cnt }));
        continue;
      }

      const storeOTs   = sd.online_availability?.order_types           || [];
      const storeTPOPs = sd.online_availability?.third_party_providers || [];

      // ── Order types ───────────────────────────────────────────────────────
      for (const localOt of activeOTs) {
        const nm      = localOt.alias || localOt.name;
        const storeOt = storeOTs.find(o => (o.alias || o.name) === nm);

        if (!storeOt) {
          failed.push({ store: storeName, name: nm, msg: 'Order type not found in this store' });
          setProgress(p => ({ ...p, done: p.done + 1, errors: [...p.errors, { store: storeName, name: nm, msg: 'Not found' }] }));
          continue;
        }

        // Merge: use store's own identifiers, apply our configured values
        const merged = {
          ...storeOt,
          is_active:         localOt.is_active,
          future_orders:     localOt.future_orders,
          is_paused:         localOt.is_paused,
          paused_till:       localOt.paused_till,
          wait_time_minutes: localOt.wait_time_minutes,
          // Preserve store's own limited-hours config (it's disabled in the UI)
          is_limited:                    storeOt.is_limited,
          limited_hours_start_minute:    storeOt.limited_hours_start_minute,
          limited_hours_end_minute:      storeOt.limited_hours_end_minute,
        };

        try {
          const payload = buildOTPayload(merged);
          const result  = await invoke('pos_save_online_availability', { storeKey: sk, payload });
          if (!result.success) throw new Error(result.message || 'Save failed');
          succeeded.push({ store: storeName, name: nm });
          setProgress(p => ({ ...p, done: p.done + 1 }));
        } catch (e) {
          const msg = String(e);
          failed.push({ store: storeName, name: nm, msg });
          setProgress(p => ({ ...p, done: p.done + 1, errors: [...p.errors, { store: storeName, name: nm, msg }] }));
        }
      }

      // ── TPOP providers ────────────────────────────────────────────────────
      for (const localTp of activeTPOPs) {
        const storeTp = storeTPOPs.find(t => t.name === localTp.name);

        if (!storeTp) {
          failed.push({ store: storeName, name: localTp.name, msg: 'Provider not found in this store' });
          setProgress(p => ({ ...p, done: p.done + 1, errors: [...p.errors, { store: storeName, name: localTp.name, msg: 'Not found' }] }));
          continue;
        }

        const original = storeTp;
        const merged   = { ...storeTp, is_paused: localTp.is_paused, paused_till: localTp.paused_till };

        try {
          const payload = buildTPOPPayload(merged, original);
          const result  = await invoke('pos_save_tpop_availability', { storeKey: sk, payload });
          if (!result.success) throw new Error(result.message || 'Save failed');
          succeeded.push({ store: storeName, name: localTp.name });
          setProgress(p => ({ ...p, done: p.done + 1 }));
        } catch (e) {
          const msg = String(e);
          failed.push({ store: storeName, name: localTp.name, msg });
          setProgress(p => ({ ...p, done: p.done + 1, errors: [...p.errors, { store: storeName, name: localTp.name, msg }] }));
        }
      }

      const storeOk   = succeeded.filter(s => s.store === storeName);
      const storeFail = failed.filter(s => s.store === storeName);
      if (storeOk.length)   log(`Bulk [${storeName}] ✓ (${storeOk.length}): ${storeOk.map(s => s.name).join(', ')}`, 'success');
      if (storeFail.length) storeFail.forEach(f => log(`Bulk [${storeName}] ✗ ${f.name}: ${f.msg}`, 'error'));
    }

    log(
      `Bulk online avail complete — ${succeeded.length} succeeded, ${failed.length} failed across ${targetStoreList.length} store${targetStoreList.length !== 1 ? 's' : ''}`,
      failed.length > 0 ? 'warn' : 'success'
    );

    setExecuting(false);
    setDone(true);
    setResultToast({ succeeded, failed, summary: targets });
  }

  // ── Shared card styles (mirror OnlineAvailTab) ────────────────────────────

  const CARD_ROW  = { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' };
  const CHK_LBL   = { color: T.text, fontSize: '0.82rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' };
  const SECT_HDR  = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 16px', background: T.card2, borderBottom: SM_BORDER, color: T.text, fontWeight: 700, fontSize: '0.85rem', flexShrink: 0 };
  const TD        = { padding: '7px 10px', fontSize: '0.81rem', verticalAlign: 'middle', borderBottom: SM_BORDER };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div style={IA_OVERLAY} onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div style={{
        position: 'relative', background: T.card, border: SM_BORDER, borderRadius: '14px',
        width: 'min(97vw, 980px)', maxHeight: '90vh',
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
      }}>

        {/* ── Header ── */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: SM_BORDER, flexShrink: 0, background: T.card2 }}>
          <div>
            <div style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>Bulk Online Availability</div>
            <div style={{ color: T.muted, fontSize: '0.75rem', marginTop: '2px' }}>
              Configure order type settings and push to multiple stores — uncheck a card to exclude it
            </div>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: T.muted, fontSize: '1.2rem', cursor: 'pointer', lineHeight: 1 }}>✕</button>
        </div>

        {/* ── Body ── */}
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0 }}>

          {/* ── LEFT: Order type + TPOP cards ── */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRight: SM_BORDER, minWidth: 0 }}>
            <div style={{ ...SECT_HDR, justifyContent: 'flex-start', gap: '10px' }}>
              <span>Settings</span>
              <span style={{ color: T.muted, fontWeight: 400, fontSize: '0.75rem' }}>
                {activeOTs.length + activeTPOPs.length} target{activeOTs.length + activeTPOPs.length !== 1 ? 's' : ''} selected
              </span>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>

              {/* Order type section label */}
              {orderTypes.length > 0 && (
                <div style={{ color: T.soft, fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                  Order Types
                </div>
              )}

              {/* OT cards */}
              {localOT.map((ot, idx) => {
                const included = selectedOTs.has(ot.order_type_id);
                const statusColor = ot.is_paused ? T.rose : (ot.is_active ? T.green : T.muted);
                const statusLabel = ot.is_paused ? 'Paused' : (ot.is_active ? 'Active' : 'Inactive');
                return (
                  <div key={ot.order_type_id} style={{
                    background: T.card2, border: `1px solid ${included ? T.border : T.border}`,
                    borderRadius: '10px', padding: '14px',
                    display: 'flex', flexDirection: 'column', gap: '10px',
                    opacity: included ? 1 : 0.4,
                    transition: 'opacity 0.15s',
                  }}>
                    {/* Card header — include checkbox + name + status */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                        <input type="checkbox" style={OA_CHK} checked={included}
                          onChange={() => toggleOT(ot.order_type_id)} />
                        <span style={{ color: T.text, fontWeight: 700, fontSize: '0.95rem' }}>{ot.alias || ot.name}</span>
                      </label>
                      <span style={{ fontSize: '0.72rem', color: statusColor, fontWeight: 500 }}>{statusLabel}</span>
                    </div>

                    {/* Pause Until */}
                    <div style={CARD_ROW}>
                      <label style={{ ...CHK_LBL, pointerEvents: included ? 'auto' : 'none' }}>
                        <input type="checkbox" style={OA_CHK} checked={!!ot.is_paused}
                          disabled={!included}
                          onChange={e => {
                            updateOT(idx, 'is_paused', e.target.checked);
                            if (!e.target.checked) updateOT(idx, 'paused_till', null);
                            else if (!ot.paused_till) updateOT(idx, 'paused_till', new Date().toISOString().slice(0, 10) + 'T00:00:00');
                          }} />
                        Pause Until
                      </label>
                      {ot.is_paused && included && (
                        <>
                          <PauseDatePicker value={ot.paused_till ? ot.paused_till.slice(0, 10) : ''}
                            onChange={v => updateOT(idx, 'paused_till', patchPauseTillDate(ot.paused_till, v || null))} />
                          <PauseTimePicker minuteValue={splitPauseTill(ot.paused_till).minute}
                            onChange={m => updateOT(idx, 'paused_till', patchPauseTillMinutes(ot.paused_till, m))} />
                        </>
                      )}
                    </div>

                    {/* Accept Future Orders */}
                    <div style={CARD_ROW}>
                      <label style={{ ...CHK_LBL, pointerEvents: included ? 'auto' : 'none' }}>
                        <input type="checkbox" style={OA_CHK} checked={!!ot.future_orders}
                          disabled={!included}
                          onChange={e => updateOT(idx, 'future_orders', e.target.checked)} />
                        Accept Future Orders
                      </label>
                    </div>

                    {/* Wait time */}
                    <div style={{ ...CARD_ROW, marginTop: '2px', marginBottom: 0 }}>
                      <span style={OA_LBL}>Wait time:</span>
                      <input type="number" min="0" max="120"
                        style={{ ...OA_NUM, width: '52px', cursor: included ? 'auto' : 'not-allowed' }}
                        value={ot.wait_time_minutes ?? 0}
                        disabled={!included}
                        onChange={e => updateOT(idx, 'wait_time_minutes', Number(e.target.value))} />
                      <span style={OA_LBL}>min</span>
                    </div>
                  </div>
                );
              })}

              {/* TPOP section */}
              {tpopProviders.length > 0 && (
                <div style={{ color: T.soft, fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700, marginTop: '4px' }}>
                  Third-Party Providers
                </div>
              )}

              {localTPOP.map((tp, idx) => {
                const included = selectedTPOPs.has(tp.provider_id);
                const canPause = tp.show_pause || tp.has_pause_until || tp.has_pause_feature;
                return (
                  <div key={tp.provider_id} style={{
                    background: T.card2, border: SM_BORDER, borderRadius: '10px', padding: '14px',
                    display: 'flex', flexDirection: 'column', gap: '10px',
                    opacity: included ? 1 : 0.4, transition: 'opacity 0.15s',
                  }}>
                    {/* Card header */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                        <input type="checkbox" style={OA_CHK} checked={included}
                          onChange={() => toggleTPOP(tp.provider_id)} />
                        <span style={{ color: T.text, fontWeight: 700, fontSize: '0.95rem' }}>{tp.name}</span>
                      </label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        {tp.virtual_store_name && (
                          <span style={{ color: T.muted, fontSize: '0.72rem' }}>{tp.virtual_store_name}</span>
                        )}
                        <span style={{ fontSize: '0.72rem', color: tp.is_paused ? T.rose : T.green, fontWeight: 500 }}>
                          {tp.is_paused ? 'Paused' : 'Active'}
                        </span>
                      </div>
                    </div>

                    {/* Pause Until */}
                    {canPause && (
                      <div style={CARD_ROW}>
                        <label style={{ ...CHK_LBL, pointerEvents: included ? 'auto' : 'none' }}>
                          <input type="checkbox" style={OA_CHK} checked={!!tp.is_paused}
                            disabled={!included}
                            onChange={e => {
                              updateTPOP(idx, 'is_paused', e.target.checked);
                              if (!e.target.checked) updateTPOP(idx, 'paused_till', null);
                              else if (!tp.paused_till) updateTPOP(idx, 'paused_till', new Date().toISOString().slice(0, 10) + 'T00:00:00');
                            }} />
                          Pause Until
                        </label>
                        {tp.is_paused && included && (
                          <>
                            <PauseDatePicker value={tp.paused_till ? tp.paused_till.slice(0, 10) : ''}
                              onChange={v => updateTPOP(idx, 'paused_till', patchPauseTillDate(tp.paused_till, v || null))} />
                            <PauseTimePicker minuteValue={splitPauseTill(tp.paused_till).minute}
                              onChange={m => updateTPOP(idx, 'paused_till', patchPauseTillMinutes(tp.paused_till, m))} />
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {orderTypes.length === 0 && tpopProviders.length === 0 && (
                <div style={{ color: T.muted, fontSize: '0.82rem', textAlign: 'center', padding: '32px' }}>
                  No order types or providers loaded.
                </div>
              )}
            </div>
          </div>

          {/* ── RIGHT: Stores selector ── */}
          <div style={{ width: '280px', flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={SECT_HDR}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>Target Stores</span>
                <span style={{ color: T.muted, fontWeight: 400, fontSize: '0.75rem' }}>{selectedStores.size}</span>
              </div>
              <div style={{ display: 'flex', gap: '4px' }}>
                <button onClick={selectAllStores} {...HOVER_BTN}
                  style={{ ...SM_BTN, background: 'transparent', color: T.muted, border: 'none', padding: '2px 7px', fontSize: '0.7rem' }}>All</button>
                <button onClick={deselectAllStores} {...HOVER_BTN}
                  style={{ ...SM_BTN, background: 'transparent', color: T.muted, border: 'none', padding: '2px 7px', fontSize: '0.7rem' }}>None</button>
              </div>
            </div>

            {/* Store search */}
            <div style={{ padding: '8px 10px', borderBottom: SM_BORDER, flexShrink: 0 }}>
              <div style={{ position: 'relative' }}>
                <input value={storeSearch} onChange={e => setStoreSearch(e.target.value)}
                  placeholder="Search stores…"
                  style={{ width: '100%', background: T.card2, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '6px 26px 6px 10px', fontSize: '0.8rem', outline: 'none', boxSizing: 'border-box' }}
                  onFocus={e => (e.target.style.borderColor = T.borderHi)}
                  onBlur={e  => (e.target.style.borderColor = '')} />
                {storeSearch && (
                  <span onClick={() => setStoreSearch('')}
                    style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', color: T.muted, cursor: 'pointer', fontSize: '0.8rem' }}>✕</span>
                )}
              </div>
            </div>

            {/* Store list */}
            <div style={{ flex: 1, overflowY: 'auto' }}>
              {filteredStores.map((s, idx) => {
                const sel       = selectedStores.has(s.store_key);
                const isCurrent = currentStore && s.store_key === currentStore.store_key;
                return (
                  <div key={s.store_key} onClick={() => toggleStore(s.store_key)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '8px',
                      padding: '8px 12px', cursor: 'pointer',
                      background: sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover,
                      borderBottom: SM_BORDER, transition: 'background 0.1s',
                    }}
                    onMouseEnter={e => { if (!sel) e.currentTarget.style.background = T.hoverMed; }}
                    onMouseLeave={e => { e.currentTarget.style.background = sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover; }}>
                    <input type="checkbox" style={OA_CHK} checked={sel}
                      onChange={() => toggleStore(s.store_key)} onClick={e => e.stopPropagation()} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ color: T.text, fontWeight: sel ? 600 : 400, fontSize: '0.81rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {s.store_name}
                        {isCurrent && <span style={{ marginLeft: '5px', fontSize: '0.63rem', color: T.accent, fontWeight: 600 }}>current</span>}
                      </div>
                      <div style={{ color: T.muted, fontSize: '0.7rem', marginTop: '1px' }}>
                        {s.city && <span>{s.city}</span>}
                        {s.pos_store_number && <span style={{ marginLeft: '6px', fontFamily: 'monospace', color: T.amber, fontSize: '0.68rem' }}>#{s.pos_store_number}</span>}
                      </div>
                    </div>
                  </div>
                );
              })}
              {filteredStores.length === 0 && (
                <div style={{ padding: '24px', textAlign: 'center', color: T.muted, fontSize: '0.78rem' }}>No stores match.</div>
              )}
            </div>
          </div>
        </div>

        {/* ── Result toast ── */}
        {resultToast && (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(8,14,24,0.75)', borderRadius: '14px', zIndex: 10 }}>
            <div style={{
              background: T.card2, border: `1px solid ${resultToast.failed.length ? T.roseBorder : T.borderHi}`,
              borderRadius: '14px', padding: '28px 32px', minWidth: '320px', maxWidth: '480px',
              boxShadow: '0 20px 60px rgba(0,0,0,0.8)',
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', textAlign: 'center',
            }}>
              <div style={{
                width: '48px', height: '48px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.4rem',
                background: resultToast.failed.length ? T.roseSubtle : T.greenSubtle,
                border: `1px solid ${resultToast.failed.length ? T.roseBorder : 'rgba(61,207,142,0.3)'}`,
              }}>
                {resultToast.failed.length ? '⚠' : '✓'}
              </div>
              <div style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>
                {resultToast.failed.length === 0 ? 'All changes applied' : 'Completed with errors'}
              </div>
              <div style={{ color: T.muted, fontSize: '0.75rem', lineHeight: 1.5 }}>{resultToast.summary}</div>
              <div style={{ display: 'flex', gap: '16px' }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ color: T.green, fontWeight: 700, fontSize: '1.2rem' }}>{resultToast.succeeded.length}</div>
                  <div style={{ color: T.muted, fontSize: '0.7rem' }}>succeeded</div>
                </div>
                {resultToast.failed.length > 0 && (
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ color: T.rose, fontWeight: 700, fontSize: '1.2rem' }}>{resultToast.failed.length}</div>
                    <div style={{ color: T.muted, fontSize: '0.7rem' }}>failed</div>
                  </div>
                )}
              </div>
              {resultToast.failed.length > 0 && (
                <div style={{ width: '100%', maxHeight: '80px', overflowY: 'auto', background: T.surface, borderRadius: '8px', padding: '6px 10px', textAlign: 'left' }}>
                  {resultToast.failed.map((f, i) => (
                    <div key={i} style={{ color: T.rose, fontSize: '0.72rem', padding: '2px 0' }}>✗ [{f.store}] {f.name}: {f.msg}</div>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
                <button onClick={() => setResultToast(null)} {...HOVER_BTN}
                  style={{ ...SM_BTN, background: T.card, color: T.muted, border: SM_BORDER, padding: '7px 20px' }}>Run Another</button>
                <button onClick={onClose} {...HOVER_BTN}
                  style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding: '7px 24px' }}>Done</button>
              </div>
            </div>
          </div>
        )}

        {/* ── Progress bar ── */}
        {progress && (
          <div style={{ padding: '10px 20px', borderTop: SM_BORDER, background: T.surface, flexShrink: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: T.muted, marginBottom: '5px' }}>
              <span>{done ? 'Complete' : `Processing ${progress.storeLabel}…`} {progress.done} / {progress.total}</span>
              {progress.errors.length > 0 && <span style={{ color: T.rose }}>{progress.errors.length} error{progress.errors.length > 1 ? 's' : ''}</span>}
            </div>
            <div style={{ height: '5px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
              <div style={{
                height: '100%', borderRadius: '999px', transition: 'width 0.3s ease',
                background: progress.errors.length
                  ? `linear-gradient(90deg, ${T.accent}, ${T.amber})`
                  : `linear-gradient(90deg, ${T.accent}, ${T.soft})`,
                width: `${progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%`,
              }} />
            </div>
          </div>
        )}

        {/* ── Footer ── */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 20px', borderTop: SM_BORDER, flexShrink: 0 }}>
          <div style={{ fontSize: '0.75rem', color: T.muted }}>
            {canExecute
              ? <span>
                  <span style={{ color: T.text }}>{activeOTs.length + activeTPOPs.length}</span> target{activeOTs.length + activeTPOPs.length !== 1 ? 's' : ''}{' '}
                  → <span style={{ color: T.text }}>{selectedStores.size}</span> store{selectedStores.size !== 1 ? 's' : ''}
                </span>
              : 'Select at least one target and one store'
            }
          </div>
          <div style={{ display: 'flex', gap: '10px' }}>
            {done
              ? <button onClick={onClose} {...HOVER_BTN} style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding: '7px 24px' }}>Done</button>
              : <>
                  <button onClick={onClose} disabled={executing} {...HOVER_BTN}
                    style={{ ...SM_BTN, color: T.muted, border: SM_BORDER }}>Cancel</button>
                  <button onClick={execute} disabled={!canExecute} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: canExecute ? T.accent : T.card2, color: canExecute ? '#05181A' : T.muted, padding: '7px 24px', cursor: canExecute ? 'pointer' : 'not-allowed' }}>
                    {executing
                      ? 'Applying…'
                      : `Apply to ${selectedStores.size || '—'} Store${selectedStores.size !== 1 ? 's' : ''}`
                    }
                  </button>
                </>
            }
          </div>
        </div>

      </div>
    </div>
  );
}
