import React, { useState, useRef, useEffect, useCallback } from 'react';
import { T } from '../constants/theme';

// Lightweight toast: const [toast, showToast] = useToast(); render <Toast toast={toast} />.
export function useToast() {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const show = useCallback((msg, kind = 'success') => {
    setToast({ msg, kind });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 2600);
  }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return [toast, show];
}

export function Toast({ toast }) {
  if (!toast) return null;
  const c = toast.kind === 'error' ? T.rose : toast.kind === 'warn' ? T.amber : T.green;
  return (
    <div className="es-in" style={{
      position: 'fixed', bottom: '88px', right: '20px', zIndex: 10001,
      background: T.surface, border: `1px solid ${c}`, borderLeft: `4px solid ${c}`,
      borderRadius: '10px', padding: '10px 16px', color: T.text, fontSize: '0.84rem', fontWeight: 600,
      boxShadow: '0 8px 24px rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', gap: '8px',
    }}>
      <span style={{ color: c, fontWeight: 800 }}>{toast.kind === 'error' ? '✕' : '✓'}</span>
      {toast.msg}
    </div>
  );
}

// Shared "playful" primitives so module views share one consistent look:
// colored header, friendly empty state, and a small spinner. Animations use the
// es-in / es-spin keyframes defined in index.css.

export function ModuleHeader({ color, title, subtitle, right }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginBottom: '2px' }}>
      <div>
        <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, color: T.text, letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ width: '4px', height: '20px', borderRadius: '2px', background: color }} />
          {title}
        </h2>
        {subtitle && <p style={{ margin: '6px 0 0 14px', fontSize: '0.8rem', color: T.muted }}>{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

export function EmptyState({ color = T.accent, icon = '◌', title, hint, action }) {
  return (
    <div className="es-in" style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      gap: '10px', padding: '40px 24px', textAlign: 'center',
      border: `1px dashed ${T.border}`, borderRadius: '14px', background: `${color}08`,
    }}>
      <div style={{
        width: '48px', height: '48px', borderRadius: '13px',
        background: `${color}22`, border: `0.5px solid ${color}55`,
        display: 'flex', alignItems: 'center', justifyContent: 'center', color, fontSize: '1.4rem',
      }}>{icon}</div>
      {title && <div style={{ color: T.text, fontWeight: 700, fontSize: '0.92rem' }}>{title}</div>}
      {hint && <div style={{ color: T.muted, fontSize: '0.78rem', maxWidth: '340px', lineHeight: 1.5 }}>{hint}</div>}
      {action}
    </div>
  );
}

export function Spinner({ color = T.accent, label = 'Loading…' }) {
  return (
    <div className="es-in" style={{ display: 'flex', alignItems: 'center', gap: '10px', color: T.muted, fontSize: '0.82rem', padding: '16px' }}>
      <span className="es-spin" style={{ width: '15px', height: '15px', borderRadius: '50%', border: `2px solid ${color}40`, borderTopColor: color, display: 'inline-block' }} />
      {label}
    </div>
  );
}

// A pill that gently "pops" — handy for result counts.
export function CountPill({ color = T.accent, children }) {
  return (
    <span className="es-in" style={{
      background: `${color}1f`, color, border: `0.5px solid ${color}55`,
      borderRadius: '999px', padding: '2px 10px', fontSize: '0.72rem', fontWeight: 700, whiteSpace: 'nowrap',
    }}>{children}</span>
  );
}
