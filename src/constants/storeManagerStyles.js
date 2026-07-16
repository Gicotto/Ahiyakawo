import { T } from './theme';

export const SM_DARK   = T.surface;
export const SM_BORDER = `1px solid ${T.border}`;
export const SM_INPUT_BG = T.card2;
export const SM_BTN    = { padding: '6px 16px', borderRadius: '8px', border: 'none', cursor: 'pointer', fontWeight: 600, fontSize: '0.8rem', transition: 'filter 0.15s, background 0.15s' };
export const SM_LABEL  = { fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.06em', color: T.muted, marginBottom: '3px', display: 'block' };
// Spread onto any <button> to get a brightness lift on hover (works with any background color).
export const HOVER_BTN = {
  onMouseEnter: e => { if (!e.currentTarget.disabled) e.currentTarget.style.filter = 'brightness(1.2)'; },
  onMouseLeave: e => { e.currentTarget.style.filter = ''; },
};
