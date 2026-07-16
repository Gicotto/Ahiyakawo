import React from 'react';
import { SM_BORDER, SM_BTN, HOVER_BTN } from '../constants/storeManagerStyles';
import { IA_OVERLAY, IA_MODAL, IA_HDR, IA_BODY, IA_FTR, IA_SECTION, IA_TH, IA_TD, IA_INPUT } from '../constants/itemAvailStyles';
import { OA_CHK } from '../constants/onlineAvailStyles';
import { T } from '../constants/theme';
import { StyledSelect } from './BulkMenuItemModal';

export function ItemAvailModal({ item, avail, onSave, onClose, saving }) {
  const ia_global     = avail.IAVAL ?? {};
  const showModPricing = !!(ia_global.PMP && !ia_global.VPRC);
  const MAXMOD_item   = ia_global.MAXMOD ?? 0;
  const MINMOD_item   = ia_global.MINMOD ?? 0;

  function buildSizes(av) {
    const allSizes   = av.SIZE       || [];
    const iavalSizes = av.IAVAL?.SIZE || [];
    const iavalMap   = Object.fromEntries(iavalSizes.map(s => [s.SIZEID, s]));

    return allSizes.map(sz => {
      const ia = iavalMap[sz.SIZEID];
      if (!ia) {
        return {
          SIZEID: sz.SIZEID, SNAM: sz.SNAM,
          ACT: false, AVL: false, OL: false, O3PS: false, KSK: false, QR: false,
          MINPRC: 0, PRC: 0, MAXPRC: 0, MPRC: 0, TAXINC: false,
          freeMods: 0, options: 0,
          modState: {}, inactive: true,
        };
      }
      const baseEntry = (ia.MODPRCS || []).find(mp => Number(mp.MODSID) === 0);
      const basePrc   = baseEntry?.MODPRC ?? 0;
      const MINPRC    = ia.MINPRC || ia.PRC  || basePrc || 0;
      const PRC       = ia.PRC    || basePrc || 0;
      const MAXPRC    = ia.MAXPRC ?? 0;
      const MPRC      = ia.MPRC   ?? 0;
      const freeMods  = MPRC > 0 ? Math.round((MINPRC - PRC) / MPRC) : 0;
      const options   = MPRC > 0 && MAXPRC !== 0 ? Math.round((Math.abs(MAXPRC) - PRC) / MPRC) : 0;
      const modState  = Object.fromEntries(
        (ia.MODPRCS || [])
          .filter(mp => { const id = Number(mp.MODSID); return !isNaN(id) && id !== 0; })
          .map(mp => [String(Number(mp.MODSID)), mp.MODPRC])
      );
      return {
        SIZEID: ia.SIZEID, SNAM: ia.SNAM,
        ACT: ia.ACT, AVL: ia.AVL, OL: ia.OL, O3PS: ia.O3PS, KSK: ia.KSK, QR: ia.QR,
        MINPRC, PRC, MAXPRC, MPRC, TAXINC: ia.TAXINC ?? false,
        freeMods, options,
        modState, inactive: false,
      };
    });
  }

  const [sizes, setSizes] = React.useState(() => buildSizes(avail));
  const mods       = avail.MODS  || [];
  const orderTypes = avail.OTYPS || [];

  const allVpids = React.useMemo(() => [
    ...(avail.KPS || []).map(p => p.VPID),
    ...(avail.PSS || []).map(p => p.VPID),
    ...(avail.MLS || []).map(p => p.VPID),
    ...(avail.CWS || []).map(p => p.VPID),
  ], []); // eslint-disable-line

  const colGroups = React.useMemo(() => {
    const groups = [];
    (avail.KPS || []).forEach(p => groups.push({
      label: p.PNAM, span: 2,
      cols: [
        { vpid: p.VPID, role: 'PTO', subLabel: 'Item' },
        { vpid: p.VPID, role: 'RTO', subLabel: 'Reference' },
      ],
    }));
    const pss = avail.PSS || [];
    if (pss.length) groups.push({
      label: 'Prep Stations', span: pss.length,
      cols: pss.map(p => ({ vpid: p.VPID, role: 'PRP', subLabel: p.PSNAM })),
    });
    const mls = avail.MLS || [];
    if (mls.length) groups.push({
      label: 'Make Lines', span: mls.length,
      cols: mls.map(p => ({ vpid: p.VPID, role: 'MAK', subLabel: p.MLNAM })),
    });
    const cws = avail.CWS || [];
    if (cws.length) groups.push({
      label: 'Cut/Wrap', span: cws.length,
      cols: cws.map(p => ({ vpid: p.VPID, role: 'CWP', subLabel: p.CWNAM })),
    });
    return groups;
  }, []); // eslint-disable-line

  const leafCols = colGroups.flatMap(g => g.cols);

  const [routing, setRouting] = React.useState(() => {
    const init = {};
    orderTypes.forEach(ot => {
      init[ot.OTYPSID] = {};
      allVpids.forEach(vpid => {
        init[ot.OTYPSID][vpid] = { PTO: false, RTO: false, MAK: false, PRP: false, CWP: false, LBL: false };
      });
    });
    (avail.IAVAL?.PTOS || []).forEach(p => {
      if (init[p.OTYPSID]?.[p.VPID] !== undefined) {
        init[p.OTYPSID][p.VPID] = {
          PTO: !!p.PTO, RTO: !!p.RTO, MAK: !!p.MAK,
          PRP: !!p.PRP, CWP: !!p.CWP, LBL: !!p.LBL,
        };
      }
    });
    return init;
  });

  function toggleRouting(otypsid, vpid, role) {
    setRouting(prev => ({
      ...prev,
      [otypsid]: {
        ...prev[otypsid],
        [vpid]: { ...prev[otypsid]?.[vpid], [role]: !prev[otypsid]?.[vpid]?.[role] },
      },
    }));
  }

  function updateSize(idx, field, val) {
    setSizes(prev => prev.map((s, i) => i !== idx ? s : { ...s, [field]: val }));
  }

  function updateFreeMods(idx, newFreeMods) {
    setSizes(prev => prev.map((s, i) => {
      if (i !== idx) return s;
      const fm     = Number(newFreeMods);
      const newPRC = Number(s.MINPRC) - (fm * Number(s.MPRC));
      const newMAXPRC = s.options === 0 ? 0 : -(newPRC + (s.options * Number(s.MPRC)));
      return { ...s, freeMods: fm, PRC: newPRC, MAXPRC: newMAXPRC };
    }));
  }

  function updateOptions(idx, newOptions) {
    setSizes(prev => prev.map((s, i) => {
      if (i !== idx) return s;
      const opts = Number(newOptions);
      const newMAXPRC = opts === 0 ? 0 : -(Number(s.PRC) + (opts * Number(s.MPRC)));
      return { ...s, options: opts, MAXPRC: newMAXPRC };
    }));
  }

  function toggleMod(szIdx, modsid, enabled) {
    setSizes(prev => prev.map((s, i) => {
      if (i !== szIdx) return s;
      const ms = { ...s.modState };
      if (enabled) delete ms[String(modsid)];
      else         ms[String(modsid)] = -1;
      return { ...s, modState: ms };
    }));
  }

  function buildPayload() {
    const IID = String(avail.IAVAL?.IID ?? item.ID);
    // A size has configured pricing when it has a shelf price or per-mod price.
    // Sizes with all-zero pricing (e.g. Deep Pan when unused) must be excluded from
    // AVLPRCs — the server does not UPSERT and will throw a PK violation on INSERT
    // if a record already exists for that size. Their AVLSIZs entry gets PRCs:[].
    const hasPricing = sz => !sz.inactive && (Number(sz.MINPRC) > 0 || Number(sz.MPRC) > 0);
    const AVLSIZs = sizes.map(sz => {
      const entry = { SID: String(sz.SIZEID), ACT: sz.ACT, AVL: sz.AVL, OL: sz.OL, KSK: sz.KSK, QR: sz.QR, O3PS: sz.O3PS };
      if (!hasPricing(sz)) entry.PRCs = [];
      return entry;
    });
    const AVLPRCs = [];
    sizes.filter(hasPricing).forEach(sz => {
      AVLPRCs.push({ SID: String(sz.SIZEID), MODID: 0,
        MINPRC: Number(sz.MINPRC), PRC: Number(sz.PRC), MAXPRC: Number(sz.MAXPRC),
        MPRC: Number(sz.MPRC), TAXINC: sz.TAXINC });
      Object.entries(sz.modState).forEach(([modsid, modprc]) => {
        if (modprc !== undefined)
          AVLPRCs.push({ SID: String(sz.SIZEID), MODID: Number(modsid), MODPRC: modprc });
      });
    });
    const AVLPRTs = [];
    orderTypes.forEach(ot => {
      const [otid, ostid] = String(ot.OTYPSID).split('_').map(Number);
      allVpids.forEach(vpid => {
        const roles = routing[ot.OTYPSID]?.[vpid] ?? {};
        AVLPRTs.push({
          OTID: otid, OSTID: ostid, VPID: vpid,
          PTO: !!roles.PTO, RTO: !!roles.RTO, MAK: !!roles.MAK,
          LBL: !!roles.LBL, PRP: !!roles.PRP, CWP: !!roles.CWP,
        });
      });
    });
    const seen = new Set();
    const uniqueAVLPRCs = AVLPRCs.filter(e => {
      const k = `${e.SID}_${e.MODID ?? 0}`;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
    const ia = avail.IAVAL ?? {};
    return { IID, VPRC: ia.VPRC ?? false, PMP: ia.PMP ?? false,
      MAXMOD: ia.MAXMOD ?? 0, MINMOD: ia.MINMOD ?? 0, AVLSIZs, AVLPRCs: uniqueAVLPRCs, AVLPRTs };
  }

  const COL_FLAGS = [['ACT','Active'],['AVL','Available'],['OL','Online'],['O3PS','3rd Party']];

  const ROW_BG = (idx, inactive) => inactive
    ? { background: 'transparent', opacity: 0.4 }
    : { background: idx % 2 === 0 ? 'transparent' : T.hover };

  // StyledSelect option arrays
  const freeModOpts = Array.from({ length: MAXMOD_item + 1 }, (_, i) => ({ value: i, label: String(i) }));
  const optionOpts  = [
    { value: 0, label: 'None' },
    ...Array.from(
      { length: MAXMOD_item - Math.max(MINMOD_item, 1) + 1 },
      (_, i) => { const v = i + Math.max(MINMOD_item, 1); return { value: v, label: String(v) }; }
    ).filter(() => MAXMOD_item >= Math.max(MINMOD_item, 1)),
  ];

  return (
    <div style={IA_OVERLAY} onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div style={IA_MODAL}>
        <div style={IA_HDR}>
          <span style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>{item.Name} — Availability &amp; Pricing</span>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: T.muted, fontSize: '1.2rem', cursor: 'pointer', lineHeight: 1 }}>✕</button>
        </div>

        <div style={IA_BODY}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
              <thead>
                <tr>
                  <th style={{ ...IA_TH, textAlign: 'left', paddingLeft: '20px' }}>Size</th>
                  {COL_FLAGS.map(([k, label]) => <th key={k} style={IA_TH}>{label}</th>)}
                  <th style={IA_TH}>Price ($)</th>
                  <th style={IA_TH}>Per-Mod ($)</th>
                  {showModPricing && <th style={IA_TH}>Free Mods</th>}
                  {showModPricing && <th style={IA_TH}>Options</th>}
                  {mods.length > 0 && <th style={{ ...IA_TH, textAlign: 'left', paddingLeft: '20px' }}>Modifiers</th>}
                </tr>
              </thead>
              <tbody>
                {sizes.map((sz, idx) => (
                  <tr key={sz.SIZEID} style={{ borderBottom: SM_BORDER, ...ROW_BG(idx, sz.inactive) }}>
                    <td style={{ ...IA_TD, textAlign: 'left', paddingLeft: '20px', color: T.text, fontWeight: 600, whiteSpace: 'nowrap' }}>{sz.SNAM}</td>
                    {COL_FLAGS.map(([k]) => (
                      <td key={k} style={IA_TD}>
                        <input type="checkbox" style={OA_CHK} checked={!!sz[k]} disabled={sz.inactive}
                          onChange={e => updateSize(idx, k, e.target.checked)} />
                      </td>
                    ))}
                    <td style={IA_TD}>
                      <input type="number" step="0.01" style={IA_INPUT} value={sz.MINPRC} disabled={sz.inactive}
                        onChange={e => updateSize(idx, 'MINPRC', e.target.value)} />
                    </td>
                    <td style={IA_TD}>
                      <input type="number" step="0.01" style={IA_INPUT} value={sz.MPRC} disabled={sz.inactive}
                        onChange={e => updateSize(idx, 'MPRC', e.target.value)} />
                    </td>
                    {showModPricing && (
                      <td style={IA_TD}>
                        {sz.inactive ? null : (
                          <StyledSelect value={sz.freeMods} options={freeModOpts}
                            onChange={v => updateFreeMods(idx, v)} />
                        )}
                      </td>
                    )}
                    {showModPricing && (
                      <td style={IA_TD}>
                        {sz.inactive ? null : (
                          <StyledSelect value={sz.options} options={optionOpts}
                            onChange={v => updateOptions(idx, v)} />
                        )}
                      </td>
                    )}
                    {mods.length > 0 && (
                      <td style={{ ...IA_TD, textAlign: 'left', paddingLeft: '20px' }}>
                        {sz.inactive ? null : (
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 16px' }}>
                            {mods.map(mod => {
                              const modprc  = sz.modState[String(mod.MODSID)];
                              const enabled = modprc === undefined || modprc >= 0;
                              return (
                                <label key={mod.MODSID} style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer', color: enabled ? T.text : T.muted, fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
                                  <input type="checkbox" style={OA_CHK} checked={enabled} onChange={e => toggleMod(idx, mod.MODSID, e.target.checked)} />
                                  {mod.MNAM}
                                  {enabled && modprc > 0 && <span style={{ color: T.green, fontSize: '0.7rem' }}>(+${Number(modprc).toFixed(2)})</span>}
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* ── Printing & Display Settings ── */}
          {colGroups.length > 0 && orderTypes.length > 0 && (
            <>
              <div style={IA_SECTION}>Printing &amp; Display Settings</div>
              <div style={{ overflowX: 'auto', paddingBottom: '16px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                  <thead>
                    <tr>
                      <th rowSpan={2} style={{ ...IA_TH, textAlign: 'left', paddingLeft: '20px', minWidth: '130px', verticalAlign: 'bottom', borderRight: SM_BORDER }}>
                        Order Type
                      </th>
                      {colGroups.map(g => (
                        <th key={g.label} colSpan={g.span}
                          style={{ ...IA_TH, borderBottom: 'none', borderRight: SM_BORDER, textAlign: 'center' }}>
                          {g.label}
                        </th>
                      ))}
                    </tr>
                    <tr>
                      {leafCols.map((col, i) => (
                        <th key={`${col.vpid}_${col.role}`}
                          style={{ ...IA_TH, borderRight: i === leafCols.length - 1 ? 'none' : SM_BORDER, fontWeight: 500, color: T.muted, fontSize: '0.62rem' }}>
                          {col.subLabel}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {orderTypes.map((ot, idx) => (
                      <tr key={ot.OTYPSID} style={{ borderBottom: SM_BORDER, background: idx % 2 === 0 ? 'transparent' : T.hover }}>
                        <td style={{ ...IA_TD, textAlign: 'left', paddingLeft: '20px', color: T.text, fontWeight: 500, borderRight: SM_BORDER, whiteSpace: 'nowrap' }}>
                          {ot.NAM}
                        </td>
                        {leafCols.map((col, i) => {
                          const checked = routing[ot.OTYPSID]?.[col.vpid]?.[col.role] ?? false;
                          return (
                            <td key={`${col.vpid}_${col.role}`}
                              style={{ ...IA_TD, borderRight: i === leafCols.length - 1 ? 'none' : SM_BORDER }}>
                              <input type="checkbox" style={OA_CHK} checked={checked}
                                onChange={() => toggleRouting(ot.OTYPSID, col.vpid, col.role)} />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div style={IA_FTR}>
          <button onClick={onClose} {...HOVER_BTN} style={{ ...SM_BTN, color: T.muted, border: SM_BORDER }}>Cancel</button>
          <button onClick={() => onSave(buildPayload())} disabled={saving} {...HOVER_BTN}
            style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding: '6px 20px' }}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
