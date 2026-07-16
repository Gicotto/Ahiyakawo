import React from 'react';
import { SM_BORDER, SM_INPUT_BG, SM_BTN, SM_LABEL, HOVER_BTN } from '../constants/storeManagerStyles';
import { T } from '../constants/theme';
import { minToInput, inputToMin } from '../constants/timeUtils';

export function HolidayHoursTab({ holidays, onSave, saving }) {
  const initLocal = () => Array.isArray(holidays) ? holidays.map(h => ({ ...h })) : [];
  const [local, setLocal] = React.useState(initLocal);
  const original = React.useRef(initLocal());
  const isDirty = JSON.stringify(local) !== JSON.stringify(original.current);

  function updateEntry(idx, field, val) {
    setLocal(prev => prev.map((h, i) => i !== idx ? h : { ...h, [field]: val }));
  }
  function addEntry() {
    setLocal(prev => [...prev, { HID: 1, OPNMIN: 660, COSMIN: 1320, ORDSMIN: 660, ORDEMIN: 1320, ITHR: '', THRINFO: '' }]);
  }
  function removeEntry(idx) {
    setLocal(prev => prev.filter((_, i) => i !== idx));
  }

  const STATUS_LABELS = { 1: 'Open', 2: 'Closed', 3: 'Holiday Hours', 4: 'Open Limited' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {local.length === 0 && <div style={{ color: T.muted, fontSize: '0.85rem', textAlign: 'center', padding: '32px' }}>No holiday hours configured.</div>}
      {local.map((h, idx) => (
        <div key={idx} style={{ background: T.card2, border: SM_BORDER, borderRadius: '10px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div>
              <span style={SM_LABEL}>Date</span>
              <input type="date" value={h.ITHR || ''} onChange={e => updateEntry(idx, 'ITHR', e.target.value)}
                style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px', color: T.text, padding: '6px 8px', fontSize: '0.8rem' }} />
            </div>
            <div>
              <span style={SM_LABEL}>Status</span>
              <select value={h.HID} onChange={e => updateEntry(idx, 'HID', Number(e.target.value))}
                style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px', color: T.text, padding: '6px 8px', fontSize: '0.8rem' }}>
                {Object.entries(STATUS_LABELS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </div>
            <div style={{ flex: 1, minWidth: '150px' }}>
              <span style={SM_LABEL}>Note</span>
              <input value={h.THRINFO || ''} onChange={e => updateEntry(idx, 'THRINFO', e.target.value)} placeholder="e.g. Thanksgiving"
                style={{ width: '100%', background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px', color: T.text, padding: '6px 8px', fontSize: '0.8rem', boxSizing: 'border-box' }} />
            </div>
            <button onClick={() => removeEntry(idx)} {...HOVER_BTN} style={{ ...SM_BTN, background: T.roseSubtle, color: T.rose, border: `1px solid ${T.roseBorder}` }}>✕</button>
          </div>
          {h.HID !== 2 && (
            <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
              {[['OPNMIN', 'COSMIN', 'Store Open/Close'], ['ORDSMIN', 'ORDEMIN', 'Online Ordering']].map(([s, e, label]) => (
                <div key={s} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <span style={{ ...SM_LABEL, marginBottom: 0 }}>{label}:</span>
                  <input type="time" value={minToInput(h[s])} onChange={ev => updateEntry(idx, s, inputToMin(ev.target.value))}
                    style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px', color: T.text, padding: '4px 6px', fontSize: '0.75rem' }} />
                  <span style={{ color: T.muted, fontSize: '0.72rem' }}>–</span>
                  <input type="time" value={minToInput(h[e])} onChange={ev => updateEntry(idx, e, inputToMin(ev.target.value))}
                    style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px', color: T.text, padding: '4px 6px', fontSize: '0.75rem' }} />
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '4px' }}>
        <button onClick={addEntry} {...HOVER_BTN} style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>+ Add Entry</button>
        {isDirty && (
          <button onClick={() => setLocal(original.current.map(h => ({ ...h })))} disabled={saving} {...HOVER_BTN}
            style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>
            ↩ Discard Changes
          </button>
        )}
        <button onClick={() => onSave(local)} disabled={saving} {...HOVER_BTN} style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding: '8px 24px' }}>
          {saving ? 'Saving…' : 'Save Holiday Hours'}
        </button>
      </div>
    </div>
  );
}
