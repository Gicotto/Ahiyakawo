import React from 'react';
import { SM_BORDER, SM_BTN, HOVER_BTN } from '../constants/storeManagerStyles';
import { OA_SECTION, OA_CHK, OA_LBL, OA_NUM } from '../constants/onlineAvailStyles';
import { T } from '../constants/theme';
import { PauseDatePicker } from './PauseDatePicker';
import { PauseTimePicker } from './PauseTimePicker';
import { BulkOnlineAvailModal } from './BulkOnlineAvailModal';

export function OnlineAvailTab({ availability, onSaveOT, onSaveTPOP, saving, stores = [], currentStore = null, log }) {
  const [bulkOpen, setBulkOpen] = React.useState(false);
  const { order_types = [], third_party_providers = [] } = availability;

  const initOT = () => order_types.map(o => ({
    ...o,
    is_limited: (o.limited_hours_start_minute ?? 0) !== 0 || (o.limited_hours_end_minute ?? 1440) !== 1440,
  }));
  const [localOT,   setLocalOT]   = React.useState(initOT);
  const [localTPOP, setLocalTPOP] = React.useState(() => third_party_providers.map(t => ({ ...t })));

  const originalOT   = React.useRef(initOT());
  const originalTPOP = React.useRef(third_party_providers.map(t => ({ ...t })));

  const isDirtyOT   = JSON.stringify(localOT)  !== JSON.stringify(originalOT.current);
  const isDirtyTPOP = JSON.stringify(localTPOP) !== JSON.stringify(originalTPOP.current);

  function updateOT(idx, field, val) {
    setLocalOT(prev => prev.map((o, i) => i !== idx ? o : { ...o, [field]: val }));
  }
  function updateTPOP(idx, field, val) {
    setLocalTPOP(prev => prev.map((t, i) => i !== idx ? t : { ...t, [field]: val }));
  }

  function splitPauseTill(iso) {
    if (!iso) return { date: null, minute: 0 };
    return { date: iso.slice(0,10), minute: (Number(iso.slice(11,13)) || 0) * 60 + (Number(iso.slice(14,16)) || 0) };
  }
  function patchPauseTillDate(current, newDate) {
    if (!newDate) return null;
    const h = current ? current.slice(11,13) : '00', m = current ? current.slice(14,16) : '00';
    return `${newDate}T${h}:${m}:00`;
  }
  function patchPauseTillMinutes(current, totalMin) {
    const date = current ? current.slice(0,10) : new Date().toISOString().slice(0,10);
    const h = Math.floor(totalMin / 60), m = totalMin % 60;
    return `${date}T${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:00`;
  }

  function buildOTPayload(ot) {
    const { date: pauseDate, minute: pauseMinute } = splitPauseTill(ot.paused_till);
    return {
      data: [{
        order_type_id: ot.order_type_id, is_limited: ot.is_limited,
        start_minute: ot.limited_hours_start_minute ?? 0, end_minute: ot.limited_hours_end_minute ?? 1440,
        is_paused: ot.is_paused, pause_till_date: pauseDate, pause_till_minute: pauseMinute,
        online_future_orders: ot.future_orders, active: ot.is_active, wait_time: ot.wait_time_minutes,
      }],
      history: { limited_hours: [], paused: [], future: [] },
    };
  }
  function buildTPOPPayload(tpop) {
    const { date: pauseDate, minute: pauseMinute } = splitPauseTill(tpop.paused_till);
    const orig = originalTPOP.current.find(o => o.provider_id === tpop.provider_id);
    const { date: origDate, minute: origMinute } = splitPauseTill(orig?.paused_till);
    return {
      order_provider_adora_id: tpop.ordering_provider_id, third_party_provider_id: tpop.provider_id,
      pause: tpop.is_paused, pause_till_date: pauseDate, pause_till_minute: pauseMinute,
      original_pause_till_date: origDate ?? '1/1/2020',
      original_pause_till_minute: orig?.is_paused ? (origMinute ?? null) : null,
      store_id: String(tpop.main_store_id ?? 0),
    };
  }

  const CARD_ROW = { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' };
  const CHK_LBL  = { color: T.text, fontSize: '0.82rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>

      {/* Order Types */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
          <h4 style={{ ...OA_SECTION, margin: 0 }}>Order Types</h4>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button onClick={() => setBulkOpen(true)} {...HOVER_BTN}
              style={{ ...SM_BTN, background: T.glow, color: T.accent, border: `1px solid ${T.borderHi}`, fontSize: '0.75rem' }}>
              Bulk Edit
            </button>
            {isDirtyOT && (
              <button onClick={() => setLocalOT(originalOT.current.map(o => ({ ...o })))} disabled={saving} {...HOVER_BTN}
                style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>
                ↩ Discard
              </button>
            )}
            <button disabled={saving} {...HOVER_BTN}
              onClick={async () => { for (const ot of localOT) await onSaveOT(buildOTPayload(ot), ot.alias || ot.name); }}
              style={{ ...SM_BTN, background: T.accent, color: '#05181A', fontSize: '0.75rem' }}>
              {saving ? '…' : 'Save All'}
            </button>
          </div>
        </div>
        <div style={{ background: T.card2, border: SM_BORDER, borderRadius: '12px', overflow: 'visible' }}>
          {localOT.map((ot, idx) => (
            <div key={ot.order_type_id} style={{ padding: '16px 20px', borderBottom: idx < localOT.length - 1 ? SM_BORDER : 'none' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                <span style={{ color: T.text, fontWeight: 700, fontSize: '0.95rem' }}>{ot.alias || ot.name}</span>
                <span style={{ fontSize: '0.72rem', color: ot.is_paused ? T.rose : (ot.is_active ? T.green : T.muted) }}>
                  {ot.is_paused ? 'Paused' : (ot.is_active ? 'Active' : 'Inactive')}
                </span>
              </div>
              <div style={{ ...CARD_ROW, opacity: 0.45 }}>
                <input type="checkbox" style={{ ...OA_CHK, cursor: 'not-allowed' }} checked={!!ot.is_limited} readOnly disabled />
                <span style={{ ...CHK_LBL, cursor: 'not-allowed' }}>Limited Hours</span>
                <span style={{ fontSize: '0.68rem', color: T.muted, fontStyle: 'italic' }}>(Disabled)</span>
              </div>
              <div style={CARD_ROW}>
                <label style={CHK_LBL}>
                  <input type="checkbox" style={OA_CHK} checked={!!ot.is_paused}
                    onChange={e => {
                      updateOT(idx, 'is_paused', e.target.checked);
                      if (!e.target.checked) updateOT(idx, 'paused_till', null);
                      else if (!ot.paused_till) updateOT(idx, 'paused_till', new Date().toISOString().slice(0,10) + 'T00:00:00');
                    }} />
                  Pause Until
                </label>
                {ot.is_paused && (<>
                  <PauseDatePicker value={ot.paused_till ? ot.paused_till.slice(0,10) : ''}
                    onChange={v => updateOT(idx, 'paused_till', patchPauseTillDate(ot.paused_till, v || null))} />
                  <PauseTimePicker minuteValue={splitPauseTill(ot.paused_till).minute}
                    onChange={m => updateOT(idx, 'paused_till', patchPauseTillMinutes(ot.paused_till, m))} />
                </>)}
              </div>
              <div style={CARD_ROW}>
                <label style={CHK_LBL}>
                  <input type="checkbox" style={OA_CHK} checked={!!ot.future_orders}
                    onChange={e => updateOT(idx, 'future_orders', e.target.checked)} />
                  Accept Future Orders
                </label>
              </div>
              <div style={{ ...CARD_ROW, marginTop: '6px', marginBottom: 0 }}>
                <span style={OA_LBL}>Wait time:</span>
                <input type="number" min="0" max="120" style={{ ...OA_NUM, width: '52px' }}
                  value={ot.wait_time_minutes ?? 0}
                  onChange={e => updateOT(idx, 'wait_time_minutes', Number(e.target.value))} />
                <span style={OA_LBL}>min</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Third-Party Providers */}
      {localTPOP.length > 0 && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
            <h4 style={{ ...OA_SECTION, margin: 0 }}>Third-Party Providers</h4>
            <div style={{ display: 'flex', gap: '8px' }}>
              {isDirtyTPOP && (
                <button onClick={() => setLocalTPOP(originalTPOP.current.map(t => ({ ...t })))} disabled={saving} {...HOVER_BTN}
                  style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>
                  ↩ Discard
                </button>
              )}
              <button disabled={saving} {...HOVER_BTN}
                onClick={async () => { for (const tpop of localTPOP) await onSaveTPOP(buildTPOPPayload(tpop), tpop.name); }}
                style={{ ...SM_BTN, background: T.accent, color: '#05181A', fontSize: '0.75rem' }}>
                {saving ? '…' : 'Save All'}
              </button>
            </div>
          </div>
          <div style={{ background: T.card2, border: SM_BORDER, borderRadius: '12px', overflow: 'visible' }}>
            {localTPOP.map((tpop, idx) => (
              <div key={tpop.provider_id} style={{ padding: '16px 20px', borderBottom: idx < localTPOP.length - 1 ? SM_BORDER : 'none' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                  <span style={{ color: T.text, fontWeight: 700, fontSize: '0.95rem' }}>{tpop.name}</span>
                  {tpop.virtual_store_name && <span style={{ color: T.muted, fontSize: '0.72rem' }}>{tpop.virtual_store_name}</span>}
                  <span style={{ fontSize: '0.72rem', color: tpop.is_paused ? T.rose : T.green }}>
                    {tpop.is_paused ? 'Paused' : 'Active'}
                  </span>
                </div>
                {(tpop.show_pause || tpop.has_pause_until || tpop.has_pause_feature) && (
                  <div style={CARD_ROW}>
                    <label style={CHK_LBL}>
                      <input type="checkbox" style={OA_CHK} checked={!!tpop.is_paused}
                        onChange={e => {
                          updateTPOP(idx, 'is_paused', e.target.checked);
                          if (!e.target.checked) updateTPOP(idx, 'paused_till', null);
                          else if (!tpop.paused_till) updateTPOP(idx, 'paused_till', new Date().toISOString().slice(0,10) + 'T00:00:00');
                        }} />
                      Pause Until
                    </label>
                    {tpop.is_paused && (<>
                      <PauseDatePicker value={tpop.paused_till ? tpop.paused_till.slice(0,10) : ''}
                        onChange={v => updateTPOP(idx, 'paused_till', patchPauseTillDate(tpop.paused_till, v || null))} />
                      <PauseTimePicker minuteValue={splitPauseTill(tpop.paused_till).minute}
                        onChange={m => updateTPOP(idx, 'paused_till', patchPauseTillMinutes(tpop.paused_till, m))} />
                    </>)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    {bulkOpen && (
      <BulkOnlineAvailModal
        availability={availability}
        stores={stores} currentStore={currentStore} log={log}
        onClose={() => setBulkOpen(false)} />
    )}
    </div>
  );
}
