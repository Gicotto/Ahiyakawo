import React, { useState, useEffect, useRef } from 'react';
import { T } from '../constants/theme';
import {
  KEYBIND_ACTIONS, KEYBIND_FIXED, getKeybinds, setKeybind, resetKeybinds,
  comboFromEvent, KEYBINDS_EVENT,
} from '../constants/prefs';

const btn = {
  padding: '5px 12px', borderRadius: '7px', border: `0.5px solid ${T.border}`,
  background: T.card2, color: T.muted, fontSize: '0.76rem', fontWeight: 600, cursor: 'pointer',
};

// View + rebind the app's keyboard shortcuts. Click Rebind, then press the new
// combo (Esc cancels). Ctrl and Cmd are treated the same.
export function KeybindsPanel() {
  const [binds, setBinds] = useState(getKeybinds);
  const [capturing, setCapturing] = useState(null); // action id being rebound
  const capturingRef = useRef(null);
  capturingRef.current = capturing;

  useEffect(() => {
    const sync = () => setBinds(getKeybinds());
    window.addEventListener(KEYBINDS_EVENT, sync);
    return () => window.removeEventListener(KEYBINDS_EVENT, sync);
  }, []);

  // While capturing, swallow keydowns and record the next non-modifier combo.
  useEffect(() => {
    if (!capturing) return;
    const onKey = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') { setCapturing(null); return; }
      const combo = comboFromEvent(e);
      if (!combo) return; // still holding modifiers — wait for the real key
      setKeybind(capturingRef.current, combo);
      setCapturing(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturing]);

  const chip = (text, active) => (
    <span style={{
      fontFamily: 'monospace', fontSize: '0.78rem', padding: '3px 9px', borderRadius: '6px',
      background: active ? T.glow : T.card2, border: `1px solid ${active ? T.accent : T.border}`,
      color: active ? T.accent : T.text, whiteSpace: 'nowrap',
    }}>{text}</span>
  );

  const conflict = (id) => KEYBIND_ACTIONS.some(a => a.id !== id && binds[a.id] === binds[id]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {KEYBIND_ACTIONS.map(a => (
        <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ color: T.text, fontSize: '0.85rem', fontWeight: 600 }}>{a.label}</div>
            <div style={{ color: T.muted, fontSize: '0.74rem' }}>{a.desc}</div>
            {conflict(a.id) && <div style={{ color: T.rose, fontSize: '0.7rem', marginTop: '1px' }}>⚠ Conflicts with another shortcut</div>}
          </div>
          {capturing === a.id ? chip('Press keys… (Esc)', true) : chip(binds[a.id], false)}
          <button onClick={() => setCapturing(capturing === a.id ? null : a.id)} style={btn}>
            {capturing === a.id ? 'Cancel' : 'Rebind'}
          </button>
        </div>
      ))}

      <div style={{ borderTop: `0.5px solid ${T.border}`, paddingTop: '8px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
        <div style={{ color: T.muted, fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Fixed shortcuts</div>
        {KEYBIND_FIXED.map((f, i) => (
          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem' }}>
            <span style={{ color: T.muted }}>{f.desc}</span>
            <span style={{ fontFamily: 'monospace', color: T.soft }}>{f.keys}</span>
          </div>
        ))}
      </div>

      <button onClick={resetKeybinds} style={{ ...btn, alignSelf: 'flex-start', marginTop: '2px' }}>Reset all to defaults</button>
    </div>
  );
}
