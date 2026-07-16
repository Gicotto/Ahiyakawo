import React from 'react';
import { SM_INPUT_BG, SM_BORDER } from '../constants/storeManagerStyles';
import { THIRTY_MIN_OPTS, parseTimeInput, minutesToLabel } from '../constants/timeUtils';
import { T } from '../constants/theme';

function TimeDropdown({ value, onChange }) {
  const [open, setOpen]   = React.useState(false);
  const [openUp, setOpenUp] = React.useState(false);
  const rootRef           = React.useRef(null);
  const selectedRef       = React.useRef(null);
  const selected          = THIRTY_MIN_OPTS.find(o => o.value === value);

  // Close on outside click; measure available space to decide open direction
  React.useEffect(() => {
    if (!open) return;
    if (rootRef.current) {
      const rect = rootRef.current.getBoundingClientRect();
      setOpenUp(window.innerHeight - rect.bottom < 220);
    }
    function onDown(e) {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Scroll selected item into view when list opens
  React.useEffect(() => {
    if (open && selectedRef.current) {
      setTimeout(() => selectedRef.current?.scrollIntoView({ block: 'nearest' }), 0);
    }
  }, [open]);

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      {/* Trigger */}
      <div onClick={() => setOpen(o => !o)}
        style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'space-between',
          minWidth: '96px', gap: '6px',
          background: SM_INPUT_BG,
          border: open ? `1px solid ${T.borderHi}` : SM_BORDER,
          borderRadius: '6px', color: T.text,
          padding: '4px 8px', fontSize: '0.78rem',
          cursor: 'pointer', userSelect: 'none',
          transition: 'border-color 0.12s',
        }}>
        <span>{selected?.label ?? '—'}</span>
        <span style={{ color: T.muted, fontSize: '0.55rem', flexShrink: 0 }}>{open ? '▲' : '▼'}</span>
      </div>

      {/* Dropdown list */}
      {open && (
        <div style={{
          position: 'absolute', ...(openUp ? { bottom: 'calc(100% + 3px)' } : { top: 'calc(100% + 3px)' }), left: 0,
          zIndex: 9999, minWidth: '100%',
          background: T.surface, border: `1px solid ${T.borderHi}`,
          borderRadius: '8px', overflow: 'hidden',
          boxShadow: '0 8px 28px rgba(0,0,0,0.75)',
          maxHeight: '200px', overflowY: 'auto',
        }}>
          {THIRTY_MIN_OPTS.map(o => {
            const active = o.value === value;
            return (
              <div key={o.value}
                ref={active ? selectedRef : null}
                onMouseDown={e => { e.preventDefault(); onChange(o.value); setOpen(false); }}
                style={{
                  padding: '6px 12px', fontSize: '0.78rem', cursor: 'pointer',
                  background: active ? T.glow : 'transparent',
                  color: active ? T.accent : T.text,
                  fontWeight: active ? 600 : 400,
                  borderBottom: `1px solid ${T.border}`,
                  transition: 'background 0.08s',
                }}
                onMouseEnter={e => { if (!active) e.currentTarget.style.background = T.hover; }}
                onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}>
                {o.label}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PauseTimePicker({ minuteValue, onChange }) {
  const snap30 = Math.round((minuteValue || 0) / 30) * 30 % 1440;
  const [typed, setTyped] = React.useState('');

  return (
    <div style={{ display: 'inline-flex', gap: '4px', alignItems: 'center' }}>
      <TimeDropdown value={snap30} onChange={v => { setTyped(''); onChange(v); }} />
      <input
        value={typed}
        onChange={e => {
          setTyped(e.target.value);
          const v = parseTimeInput(e.target.value);
          if (v !== null) onChange(v);
        }}
        onBlur={() => setTyped('')}
        placeholder={minutesToLabel(minuteValue || 0)}
        title="Type exact time, e.g. 10:15 AM or 1015"
        style={{
          background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px',
          color: T.text, padding: '4px 8px', fontSize: '0.78rem', width: '80px',
        }}
      />
    </div>
  );
}
