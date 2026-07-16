import React from 'react';
import { SM_BORDER, SM_INPUT_BG, SM_BTN, SM_LABEL, HOVER_BTN } from '../constants/storeManagerStyles';
import { T } from '../constants/theme';
import { DAYS, HOUR_FIELDS } from '../constants/storeHoursData';
import { minToTimeStr, THIRTY_MIN_OPTS, parseTimeInput } from '../constants/timeUtils';

// ── Custom time picker ────────────────────────────────────────────────────────

function TimeInput({ value, onChange }) {
  const [open,    setOpen]    = React.useState(false);
  const [draft,   setDraft]   = React.useState('');
  const [hovered, setHovered] = React.useState(false);
  const rootRef  = React.useRef(null);
  const inputRef = React.useRef(null);
  const listRef  = React.useRef(null);

  function openPicker() {
    setDraft(minToTimeStr(value));
    setOpen(true);
  }

  // Scroll the list to the active item once it renders
  React.useEffect(() => {
    if (!open || !listRef.current) return;
    const idx = THIRTY_MIN_OPTS.findIndex(o => o.value === value);
    if (idx >= 0 && listRef.current.children[idx]) {
      listRef.current.children[idx].scrollIntoView({ block: 'center' });
    }
    inputRef.current?.select();
  }, [open]); // eslint-disable-line

  // Close on outside click
  React.useEffect(() => {
    if (!open) return;
    function onDown(e) {
      if (rootRef.current && !rootRef.current.contains(e.target)) discard();
    }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]); // eslint-disable-line

  function commit(val) {
    const parsed = typeof val === 'number' ? val : parseTimeInput(val);
    if (parsed !== null) onChange(parsed);
    setOpen(false);
  }

  function discard() {
    setOpen(false);
    setDraft('');
  }

  const border = `1px solid ${open ? T.accent : hovered ? T.borderHi : T.border}`;
  const BOX = {
    background: SM_INPUT_BG, border, borderRadius: '6px',
    color: T.text, padding: '4px 8px', fontSize: '0.78rem',
    width: '84px', boxSizing: 'border-box', outline: 'none',
  };

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-block' }}>
      {open ? (
        <input
          ref={inputRef}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') commit(draft);
            if (e.key === 'Escape') discard();
          }}
          style={{ ...BOX, transition: 'none' }}
        />
      ) : (
        <div
          onClick={openPicker}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          style={{ ...BOX, cursor: 'text', userSelect: 'none', transition: 'border-color 0.15s' }}
        >
          {minToTimeStr(value)}
        </div>
      )}

      {open && (
        <div ref={listRef} style={{
          position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 9999,
          background: T.surface, border: `1px solid ${T.borderHi}`,
          borderRadius: '8px', overflowY: 'auto', maxHeight: '200px', minWidth: '110px',
          boxShadow: '0 8px 24px rgba(0,0,0,0.7)',
        }}>
          {THIRTY_MIN_OPTS.map(opt => {
            const active = opt.value === value;
            return (
              <div key={opt.value}
                onMouseDown={e => { e.preventDefault(); commit(opt.value); }}
                onMouseEnter={e => { if (!active) e.currentTarget.style.background = T.hover; }}
                onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}
                style={{
                  padding: '6px 12px', fontSize: '0.8rem', cursor: 'pointer',
                  background: active ? T.glow : 'transparent',
                  color: active ? T.accent : T.text,
                  borderBottom: `1px solid ${T.border}`,
                  transition: 'background 0.1s',
                }}>
                {opt.label}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Tab ───────────────────────────────────────────────────────────────────────

export function StoreHoursTab({ hours, onSave, saving }) {
  const [local, setLocal] = React.useState(() => hours.map(d => ({ ...d })));
  const original = React.useRef(hours.map(d => ({ ...d })));
  const isDirty = JSON.stringify(local) !== JSON.stringify(original.current);

  function update(dayIdx, field, val) {
    setLocal(prev => prev.map((d, i) => i === dayIdx ? { ...d, [field]: val } : d));
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      {local.map((day, di) => (
        <div key={day.weekday_id} style={{ background: T.card2, border: SM_BORDER, borderRadius: '10px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ color: T.text, fontWeight: 700, fontSize: '0.85rem' }}>
            {day.weekday_name || DAYS[day.weekday_id - 1] || `Day ${day.weekday_id}`}
          </div>
          <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
            {HOUR_FIELDS.map(([startKey, endKey, label]) => (
              <div key={startKey} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <span style={{ ...SM_LABEL, marginBottom: 0, whiteSpace: 'nowrap' }}>{label}:</span>
                <TimeInput value={day[startKey]} onChange={v => update(di, startKey, v)} />
                <span style={{ color: T.muted, fontSize: '0.72rem' }}>–</span>
                <TimeInput value={day[endKey]}   onChange={v => update(di, endKey,   v)} />
              </div>
            ))}
          </div>
        </div>
      ))}
      <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '4px' }}>
        {isDirty && (
          <button onClick={() => setLocal(original.current.map(d => ({ ...d })))} disabled={saving} {...HOVER_BTN}
            style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER }}>
            ↩ Discard Changes
          </button>
        )}
        <button onClick={() => onSave(local)} disabled={saving} {...HOVER_BTN}
          style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding: '8px 24px' }}>
          {saving ? 'Saving…' : 'Save Store Hours'}
        </button>
      </div>
    </div>
  );
}
