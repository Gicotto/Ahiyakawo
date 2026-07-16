import React from 'react';
import { SM_BORDER, SM_BTN, HOVER_BTN } from '../constants/storeManagerStyles';
import { IA_OVERLAY, IA_MODAL, IA_HDR, IA_BODY, IA_FTR } from '../constants/itemAvailStyles';
import { OA_CHK } from '../constants/onlineAvailStyles';
import { T } from '../constants/theme';

export function ModifierAvailModal({ modifier, avail, onSave, onClose, saving }) {
  const [local, setLocal] = React.useState({
    MID:  avail.MOD?.MID  ?? modifier.ID,
    ACT:  avail.MOD?.ACT  ?? true,
    AVAL: avail.MOD?.AVAL ?? true,
  });
  return (
    <div style={IA_OVERLAY} onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div style={{ ...IA_MODAL, width:'min(96vw,420px)' }}>
        <div style={IA_HDR}>
          <span style={{ color: T.text, fontWeight:700, fontSize:'0.95rem' }}>{modifier.PNAM}</span>
          <button onClick={onClose} style={{ background:'none', border:'none', color: T.muted, fontSize:'1.2rem', cursor:'pointer' }}>✕</button>
        </div>
        <div style={{ ...IA_BODY, display:'flex', flexDirection:'column', gap:'14px', padding:'16px 20px' }}>
          <label style={{ display:'flex', alignItems:'center', gap:'10px', color: T.text, fontSize:'0.85rem', cursor:'pointer' }}>
            <input type="checkbox" style={OA_CHK} checked={local.ACT}
              onChange={e => setLocal(l => ({ ...l, ACT: e.target.checked }))} />
            Active — modifier exists in the system
          </label>
          <label style={{ display:'flex', alignItems:'center', gap:'10px', color: T.text, fontSize:'0.85rem', cursor:'pointer' }}>
            <input type="checkbox" style={OA_CHK} checked={local.AVAL}
              onChange={e => setLocal(l => ({ ...l, AVAL: e.target.checked }))} />
            Available — modifier can currently be ordered
          </label>
        </div>
        <div style={IA_FTR}>
          <button onClick={onClose} {...HOVER_BTN} style={{ ...SM_BTN, color: T.muted, border:SM_BORDER }}>Cancel</button>
          <button onClick={() => onSave(local)} disabled={saving} {...HOVER_BTN}
            style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding:'6px 20px' }}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
