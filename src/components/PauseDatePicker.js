import React from 'react';
import { SM_INPUT_BG, SM_BORDER } from '../constants/storeManagerStyles';
import { MONTHS_SHORT, DAY_LABELS } from '../constants/onlineAvailStyles';
import { T } from '../constants/theme';

export function PauseDatePicker({ value, onChange }) {
  const todayISO = () => new Date().toISOString().slice(0,10);
  function parseParts(v) {
    const s = v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : todayISO();
    return { m: s.slice(5,7), d: s.slice(8,10), y: s.slice(0,4) };
  }

  const [parts, setParts] = React.useState(() => parseParts(value));
  const [phaseM, setPhaseM] = React.useState(0);
  const [phaseD, setPhaseD] = React.useState(0);
  const [open, setOpen] = React.useState(false);
  const [viewYear, setViewYear]   = React.useState(() => parseParts(value).y ? Number(parseParts(value).y) : new Date().getFullYear());
  const [viewMonth, setViewMonth] = React.useState(() => parseParts(value).m ? Number(parseParts(value).m)-1 : new Date().getMonth());
  const [openUp, setOpenUp] = React.useState(false);
  const mRef = React.useRef(null);
  const dRef = React.useRef(null);
  const yRef = React.useRef(null);
  const rootRef = React.useRef(null);

  React.useEffect(() => {
    const p = parseParts(value);
    setParts(p); setPhaseM(0); setPhaseD(0);
    if (p.y) setViewYear(Number(p.y));
    if (p.m) setViewMonth(Number(p.m)-1);
  }, [value]); // eslint-disable-line

  React.useEffect(() => {
    if (!open) return;
    if (rootRef.current) {
      const rect = rootRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      setOpenUp(spaceBelow < 280);
    }
    function onDown(e) { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  function prevMonth() {
    if (viewMonth === 0) { setViewMonth(11); setViewYear(y => y - 1); }
    else setViewMonth(m => m - 1);
  }
  function nextMonth() {
    if (viewMonth === 11) { setViewMonth(0); setViewYear(y => y + 1); }
    else setViewMonth(m => m + 1);
  }
  function toISO(y, mo, d) { return `${y}-${String(mo+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`; }
  function commitParts(m, d, y) {
    if (m && d && String(y).length === 4)
      onChange(`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`);
  }

  function onMonthKey(e) {
    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault();
      const digit = Number(e.key);
      if (phaseM === 0) {
        if (digit >= 2) {
          const newM = String(digit).padStart(2,'0');
          setParts(p => ({ ...p, m: newM })); commitParts(newM, parts.d, parts.y);
          setPhaseM(0); dRef.current?.focus(); setTimeout(() => dRef.current?.select(), 0);
        } else { setParts(p => ({ ...p, m: String(digit) })); setPhaseM(1); }
      } else {
        const combined = Number(parts.m) * 10 + digit;
        if (combined >= 1 && combined <= 12) {
          const newM = String(combined).padStart(2,'0');
          setParts(p => ({ ...p, m: newM })); commitParts(newM, parts.d, parts.y);
          setPhaseM(0); dRef.current?.focus(); setTimeout(() => dRef.current?.select(), 0);
        }
      }
    } else if (e.key === 'Backspace') {
      e.preventDefault(); setParts(p => ({ ...p, m: '' })); setPhaseM(0);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault(); dRef.current?.focus(); setTimeout(() => dRef.current?.select(), 0);
    }
  }

  function onDayKey(e) {
    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault();
      const digit = Number(e.key);
      if (phaseD === 0) {
        if (digit >= 4) {
          const newD = String(digit).padStart(2,'0');
          setParts(p => ({ ...p, d: newD })); commitParts(parts.m, newD, parts.y);
          setPhaseD(0); yRef.current?.focus(); setTimeout(() => yRef.current?.select(), 0);
        } else { setParts(p => ({ ...p, d: String(digit) })); setPhaseD(1); }
      } else {
        const combined = Number(parts.d) * 10 + digit;
        if (combined >= 1 && combined <= 31) {
          const newD = String(combined).padStart(2,'0');
          setParts(p => ({ ...p, d: newD })); commitParts(parts.m, newD, parts.y);
          setPhaseD(0); yRef.current?.focus(); setTimeout(() => yRef.current?.select(), 0);
        }
      }
    } else if (e.key === 'Backspace') {
      e.preventDefault(); setParts(p => ({ ...p, d: '' })); setPhaseD(0);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault(); mRef.current?.focus(); setTimeout(() => mRef.current?.select(), 0);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault(); yRef.current?.focus(); setTimeout(() => yRef.current?.select(), 0);
    }
  }

  function onYearKey(e) {
    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault();
      const cur = parts.y.replace(/\D/g,'');
      const newY = cur.length >= 4 ? e.key : cur + e.key;
      setParts(p => ({ ...p, y: newY }));
      if (newY.length === 4) commitParts(parts.m, parts.d, newY);
    } else if (e.key === 'Backspace') {
      e.preventDefault(); setParts(p => ({ ...p, y: p.y.slice(0,-1) }));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault(); dRef.current?.focus(); setTimeout(() => dRef.current?.select(), 0);
    }
  }

  const firstDow = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMo = new Date(viewYear, viewMonth + 1, 0).getDate();
  const cells    = Array(firstDow).fill(null).concat(Array.from({ length: daysInMo }, (_,i) => i+1));
  const selectedISO = parts.y.length === 4 && parts.m && parts.d
    ? `${parts.y}-${parts.m.padStart(2,'0')}-${parts.d.padStart(2,'0')}` : '';

  const BTN = { background: 'none', border: 'none', color: T.muted, cursor: 'pointer', fontSize: '1.1rem', lineHeight: 1, padding: '0 6px' };
  const SEG = { background: 'transparent', border: 'none', outline: 'none', color: T.text, fontSize: '0.82rem', textAlign: 'center', padding: '2px 1px', cursor: 'text' };

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
      <div style={{ display: 'inline-flex', alignItems: 'center', background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px', padding: '4px 8px', gap: '1px' }}>
        <input ref={mRef} readOnly value={parts.m} onChange={() => {}} onKeyDown={onMonthKey} onFocus={e => e.target.select()} placeholder="MM" style={{ ...SEG, width: '22px' }} />
        <span style={{ color: T.muted }}>/</span>
        <input ref={dRef} readOnly value={parts.d} onChange={() => {}} onKeyDown={onDayKey} onFocus={e => e.target.select()} placeholder="DD" style={{ ...SEG, width: '22px' }} />
        <span style={{ color: T.muted }}>/</span>
        <input ref={yRef} readOnly value={parts.y} onChange={() => {}} onKeyDown={onYearKey} onFocus={e => e.target.select()} placeholder="YYYY" style={{ ...SEG, width: '38px' }} />
        <button onClick={() => setOpen(o => !o)} style={{ ...BTN, color: open ? T.accent : T.muted, fontSize: '1rem', paddingLeft: '6px' }} title="Pick date">📅</button>
      </div>

      {open && (
        <div style={{ position: 'absolute', ...(openUp ? { bottom: 'calc(100% + 6px)' } : { top: 'calc(100% + 6px)' }), left: 0, zIndex: 9999, background: T.surface, border: SM_BORDER, borderRadius: '12px', padding: '12px', boxShadow: '0 8px 32px rgba(0,0,0,0.8)', minWidth: '224px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <button style={BTN} onClick={prevMonth}>‹</button>
            <span style={{ color: T.text, fontSize: '0.85rem', fontWeight: 700 }}>{MONTHS_SHORT[viewMonth]} {viewYear}</span>
            <button style={BTN} onClick={nextMonth}>›</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', marginBottom: '4px' }}>
            {DAY_LABELS.map(d => <div key={d} style={{ textAlign: 'center', color: T.dim, fontSize: '0.68rem', fontWeight: 700 }}>{d}</div>)}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '2px' }}>
            {cells.map((d, i) => {
              if (!d) return <div key={i} />;
              const ds = toISO(viewYear, viewMonth, d);
              const selected = ds === selectedISO;
              return (
                <div key={i}
                  onClick={() => { const p = { m: ds.slice(5,7), d: ds.slice(8,10), y: ds.slice(0,4) }; setParts(p); setPhaseM(0); setPhaseD(0); onChange(ds); }}
                  onDoubleClick={() => { const p = { m: ds.slice(5,7), d: ds.slice(8,10), y: ds.slice(0,4) }; setParts(p); setPhaseM(0); setPhaseD(0); onChange(ds); setOpen(false); }}
                  style={{ textAlign: 'center', padding: '5px 2px', borderRadius: '6px', fontSize: '0.78rem', cursor: 'pointer', userSelect: 'none', color: selected ? '#05181A' : T.text, background: selected ? T.accent : 'transparent', fontWeight: selected ? 700 : 400 }}
                  onMouseEnter={e => { if (!selected) e.currentTarget.style.background = T.hover; }}
                  onMouseLeave={e => { if (!selected) e.currentTarget.style.background = 'transparent'; }}
                >{d}</div>
              );
            })}
          </div>
          <div style={{ marginTop: '8px', color: T.dim, fontSize: '0.68rem', textAlign: 'center' }}>
            Single-click to select · Double-click to confirm
          </div>
        </div>
      )}
    </div>
  );
}
