// Time picker for SnetView — value/onChange use "HH:MM" 24-hour strings.
// Segmented HH:MM text inputs + 15-minute-interval dropdown.
import React from 'react';
import { SM_INPUT_BG, SM_BORDER } from '../constants/storeManagerStyles';
import { T } from '../constants/theme';

const SLOTS = Array.from({ length: 96 }, (_, i) => {
  const h = Math.floor(i / 4);
  const m = (i % 4) * 15;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
});

function parseParts(v) {
  if (v && /^\d{2}:\d{2}$/.test(v)) return { h: v.slice(0,2), m: v.slice(3,5) };
  return { h: '', m: '' };
}

export function SnetTimePicker({ value, onChange }) {
  const [parts, setParts]   = React.useState(() => parseParts(value));
  const [phaseH, setPhaseH] = React.useState(0);
  const [phaseM, setPhaseM] = React.useState(0);
  const [open, setOpen]     = React.useState(false);
  const hRef    = React.useRef(null);
  const mRef    = React.useRef(null);
  const rootRef = React.useRef(null);
  const listRef = React.useRef(null);

  // Sync external value changes into segment state
  React.useEffect(() => {
    const p = parseParts(value);
    setParts(p); setPhaseH(0); setPhaseM(0);
  }, [value]); // eslint-disable-line

  // Close on outside click
  React.useEffect(() => {
    if (!open) return;
    function onDown(e) { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Scroll selected slot into view when list opens
  React.useEffect(() => {
    if (!open || !listRef.current) return;
    const idx = SLOTS.indexOf(value);
    if (idx >= 0) {
      setTimeout(() => listRef.current?.children[idx]?.scrollIntoView({ block: 'center' }), 0);
    }
  }, [open]); // eslint-disable-line

  function commit(h, m) { if (h && m) onChange(`${h}:${m}`); }

  function onHourKey(e) {
    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault();
      const digit = Number(e.key);
      if (phaseH === 0) {
        if (digit >= 3) {
          const newH = String(digit).padStart(2,'0');
          setParts(p => ({ ...p, h: newH })); commit(newH, parts.m);
          setPhaseH(0); mRef.current?.focus(); setTimeout(() => mRef.current?.select(), 0);
        } else {
          setParts(p => ({ ...p, h: String(digit) })); setPhaseH(1);
        }
      } else {
        const combined = Number(parts.h) * 10 + digit;
        if (combined <= 23) {
          const newH = String(combined).padStart(2,'0');
          setParts(p => ({ ...p, h: newH })); commit(newH, parts.m);
          setPhaseH(0); mRef.current?.focus(); setTimeout(() => mRef.current?.select(), 0);
        } else {
          // overflow — restart with this digit
          if (digit >= 3) {
            const newH = String(digit).padStart(2,'0');
            setParts(p => ({ ...p, h: newH })); commit(newH, parts.m);
            setPhaseH(0); mRef.current?.focus(); setTimeout(() => mRef.current?.select(), 0);
          } else {
            setParts(p => ({ ...p, h: String(digit) })); setPhaseH(1);
          }
        }
      }
    } else if (e.key === 'Backspace') {
      e.preventDefault(); setParts(p => ({ ...p, h: '' })); setPhaseH(0);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault(); mRef.current?.focus(); setTimeout(() => mRef.current?.select(), 0);
    }
  }

  function onMinKey(e) {
    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault();
      const digit = Number(e.key);
      if (phaseM === 0) {
        if (digit >= 6) {
          const newM = String(digit).padStart(2,'0');
          setParts(p => ({ ...p, m: newM })); commit(parts.h, newM);
          setPhaseM(0);
        } else {
          setParts(p => ({ ...p, m: String(digit) })); setPhaseM(1);
        }
      } else {
        const combined = Number(parts.m) * 10 + digit;
        if (combined <= 59) {
          const newM = String(combined).padStart(2,'0');
          setParts(p => ({ ...p, m: newM })); commit(parts.h, newM);
          setPhaseM(0);
        } else {
          // overflow — restart
          if (digit >= 6) {
            const newM = String(digit).padStart(2,'0');
            setParts(p => ({ ...p, m: newM })); commit(parts.h, newM);
            setPhaseM(0);
          } else {
            setParts(p => ({ ...p, m: String(digit) })); setPhaseM(1);
          }
        }
      }
    } else if (e.key === 'Backspace') {
      e.preventDefault(); setParts(p => ({ ...p, m: '' })); setPhaseM(0);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault(); hRef.current?.focus(); setTimeout(() => hRef.current?.select(), 0);
    }
  }

  const SEG = {
    background: 'transparent', border: 'none', outline: 'none',
    color: T.text, fontSize: '0.82rem', textAlign: 'center',
    padding: '2px 1px', cursor: 'text',
  };

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      {/* Segmented input + dropdown trigger */}
      <div style={{
        display: 'inline-flex', alignItems: 'center',
        background: SM_INPUT_BG, border: open ? `1px solid ${T.borderHi}` : SM_BORDER,
        borderRadius: '6px', padding: '4px 8px', gap: '1px',
        transition: 'border-color 0.12s',
      }}>
        <input
          ref={hRef}
          readOnly
          value={parts.h}
          onChange={() => {}}
          onKeyDown={onHourKey}
          onFocus={e => e.target.select()}
          placeholder="HH"
          style={{ ...SEG, width: '22px' }}
        />
        <span style={{ color: T.muted }}>:</span>
        <input
          ref={mRef}
          readOnly
          value={parts.m}
          onChange={() => {}}
          onKeyDown={onMinKey}
          onFocus={e => e.target.select()}
          placeholder="MM"
          style={{ ...SEG, width: '22px' }}
        />
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          style={{
            background: 'none', border: 'none', cursor: 'pointer',
            color: open ? T.accent : T.muted, fontSize: '0.75rem',
            padding: '0 2px 0 6px', lineHeight: 1,
          }}
          title="Pick time"
        >
          {open ? '▲' : '▼'}
        </button>
      </div>

      {/* 15-minute-interval dropdown */}
      {open && (
        <div
          ref={listRef}
          style={{
            position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 9999,
            background: T.surface, border: `1px solid ${T.borderHi}`,
            borderRadius: '8px', overflow: 'hidden',
            boxShadow: '0 8px 28px rgba(0,0,0,0.8)',
            maxHeight: '200px', overflowY: 'auto', minWidth: '90px',
          }}
        >
          {SLOTS.map((slot, i) => {
            const active = slot === value;
            return (
              <div
                key={slot}
                onMouseDown={e => {
                  e.preventDefault();
                  setParts({ h: slot.slice(0,2), m: slot.slice(3,5) });
                  setPhaseH(0); setPhaseM(0);
                  onChange(slot); setOpen(false);
                }}
                style={{
                  padding: '6px 14px', fontSize: '0.82rem', cursor: 'pointer',
                  color: active ? T.accent : T.text,
                  background: active ? T.glow : 'transparent',
                  fontWeight: active ? 700 : 400,
                  borderBottom: i < SLOTS.length - 1 ? `0.5px solid ${T.border}` : 'none',
                  transition: 'background 0.08s',
                }}
                onMouseEnter={e => { if (!active) e.currentTarget.style.background = T.hover; }}
                onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}
              >
                {slot}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
