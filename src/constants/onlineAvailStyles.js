import { T } from './theme';
import { SM_INPUT_BG, SM_BORDER } from './storeManagerStyles';

export const OA_SECTION = { color: T.soft, margin: '0 0 12px', fontSize: '0.85rem', textTransform: 'uppercase', letterSpacing: '0.06em' };
export const OA_CARD    = { background: T.card2, border: SM_BORDER, borderRadius: '10px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '12px' };
export const OA_ROW     = { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' };
export const OA_FIELD   = { display: 'flex', alignItems: 'center', gap: '6px' };
export const OA_LBL     = { color: T.muted, fontSize: '0.75rem', whiteSpace: 'nowrap' };
export const OA_CHK     = { accentColor: T.accent, width: '14px', height: '14px', cursor: 'pointer' };
export const OA_TIME    = { background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px', color: T.text, padding: '4px 6px', fontSize: '0.78rem' };
export const OA_NUM     = { width: '58px', background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px', color: T.text, padding: '4px 8px', fontSize: '0.8rem', textAlign: 'center' };
export const OA_DT      = { background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '6px', color: T.text, padding: '4px 8px', fontSize: '0.75rem' };
export const MONTHS_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
export const DAY_LABELS   = ['Su','Mo','Tu','We','Th','Fr','Sa'];
