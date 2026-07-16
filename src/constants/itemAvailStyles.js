import { T } from './theme';
import { SM_BORDER, SM_INPUT_BG } from './storeManagerStyles';

export const IA_OVERLAY = { position:'fixed', inset:0, background:'rgba(0,0,0,0.75)', display:'flex',
  alignItems:'center', justifyContent:'center', zIndex:2000 };
export const IA_MODAL   = { background: T.card, border: SM_BORDER, borderRadius:'14px',
  width:'min(98vw,1100px)', maxHeight:'92vh', display:'flex', flexDirection:'column', overflow:'hidden' };
export const IA_HDR     = { display:'flex', alignItems:'center', justifyContent:'space-between',
  padding:'14px 20px', borderBottom: SM_BORDER, flexShrink:0 };
export const IA_BODY    = { overflowY:'auto', padding:'0', flex:1 };
export const IA_FTR     = { display:'flex', justifyContent:'flex-end', gap:'10px',
  padding:'12px 20px', borderTop: SM_BORDER, flexShrink:0 };
export const IA_SECTION = { background: T.card2, padding:'10px 20px', borderBottom: SM_BORDER,
  color: T.text, fontWeight:700, fontSize:'0.9rem', flexShrink:0 };
export const IA_TH      = { background: T.card2, color: T.navyHi, fontSize:'0.68rem',
  textTransform:'uppercase', letterSpacing:'0.06em', padding:'8px 10px', textAlign:'center',
  fontWeight:700, whiteSpace:'nowrap' };
export const IA_TD      = { padding:'9px 10px', textAlign:'center', verticalAlign:'middle' };
export const IA_INPUT   = { width:'64px', background: SM_INPUT_BG, border: SM_BORDER,
  borderRadius:'6px', color: T.text, padding:'4px 6px', fontSize:'0.78rem', textAlign:'center' };
