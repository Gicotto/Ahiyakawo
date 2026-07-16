import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { SM_BORDER, SM_BTN, SM_INPUT_BG, HOVER_BTN } from '../constants/storeManagerStyles';
import { IA_OVERLAY } from '../constants/itemAvailStyles';
import { OA_CHK } from '../constants/onlineAvailStyles';
import { T } from '../constants/theme';

// ── Attribute definitions ────────────────────────────────────────────────────

const ITEM_ATTRS = [
  { key: 'ACT',  label: 'Active',     desc: 'Item exists in POS' },
  { key: 'AVL',  label: 'Available',  desc: 'In-store ordering' },
  { key: 'OL',   label: 'Online',     desc: 'Online ordering' },
  { key: 'KSK',  label: 'Kiosk',      desc: 'Kiosk ordering' },
  { key: 'QR',   label: 'QR Code',    desc: 'QR code ordering' },
  { key: 'O3PS', label: '3rd Party',  desc: '3rd party ordering' },
];
const MOD_ATTRS = [
  { key: 'ACT',  label: 'Active',    desc: 'Modifier exists in system' },
  { key: 'AVAL', label: 'Available', desc: 'Modifier can be ordered' },
];

// ── Payload builders ─────────────────────────────────────────────────────────

function applyFlagsToItem(avail, attrsMap, sizeFilter) {
  const ia  = avail.IAVAL ?? {};
  const IID = String(ia.IID ?? avail.IID ?? '');

  // Split attrs: standard flag keys vs MOD_<name> modifier toggles
  const flagAttrs = new Map([...attrsMap].filter(([k]) => !k.startsWith('MOD_')));
  const modAttrs  = new Map([...attrsMap]
    .filter(([k]) => k.startsWith('MOD_'))
    .map(([k, v]) => [k.slice(4), v])); // MNAM → boolean

  // MNAM → MODSID lookup for this item
  const modsByMnam = new Map((avail.MODS || []).map(m => [m.MNAM, Number(m.MODSID)]));

  // ── Build sizes in the same shape as ItemAvailModal.buildSizes ───────────────
  const iavalMap = Object.fromEntries((ia.SIZE || []).map(s => [s.SIZEID, s]));
  const sizes = (avail.SIZE || []).map(sz => {
    const s = iavalMap[sz.SIZEID];
    if (!s) return { SIZEID: sz.SIZEID, SNAM: sz.SNAM, ACT: false, AVL: false, OL: false, O3PS: false, KSK: false, QR: false, MINPRC: 0, PRC: 0, MAXPRC: 0, MPRC: 0, TAXINC: false, modState: {}, inactive: true };
    const baseEntry = (s.MODPRCS || []).find(mp => Number(mp.MODSID) === 0);
    const basePrc   = baseEntry?.MODPRC ?? 0;
    const MINPRC    = s.MINPRC || s.PRC || basePrc || 0;
    const PRC       = s.PRC    || basePrc || 0;
    const modState  = Object.fromEntries(
      (s.MODPRCS || [])
        .filter(mp => { const id = Number(mp.MODSID); return !isNaN(id) && id !== 0; })
        .map(mp => [String(Number(mp.MODSID)), mp.MODPRC])
    );
    return { SIZEID: s.SIZEID, SNAM: s.SNAM, ACT: s.ACT, AVL: s.AVL, OL: s.OL, O3PS: s.O3PS, KSK: s.KSK, QR: s.QR, MINPRC, PRC, MAXPRC: s.MAXPRC ?? 0, MPRC: s.MPRC ?? 0, TAXINC: s.TAXINC ?? false, modState, inactive: false };
  });

  // Apply flag attrs + modifier attrs per size
  const apply = sz => !sizeFilter || sizeFilter.has(sz.SIZEID);
  sizes.forEach(sz => {
    if (sz.inactive || !apply(sz)) return;
    flagAttrs.forEach((val, key) => { sz[key] = val; });
    if (modAttrs.size > 0) {
      const ms = { ...sz.modState };
      modAttrs.forEach((enabled, mnam) => {
        const modsid = modsByMnam.get(mnam);
        if (!modsid) return;
        if (enabled) delete ms[String(modsid)];   // ON  = absent → enabled (matches toggleMod)
        else         ms[String(modsid)] = -1;       // OFF = MODPRC -1        (matches toggleMod)
      });
      sz.modState = ms;
    }
  });

  // ── Build payload in the same shape as ItemAvailModal.buildPayload ───────────
  const hasPricing = sz => !sz.inactive && (Number(sz.MINPRC) > 0 || Number(sz.MPRC) > 0);

  const AVLSIZs = sizes.map(sz => {
    const entry = { SID: String(sz.SIZEID), ACT: sz.ACT, AVL: sz.AVL, OL: sz.OL, KSK: sz.KSK, QR: sz.QR, O3PS: sz.O3PS };
    if (!hasPricing(sz)) entry.PRCs = [];
    return entry;
  });

  const AVLPRCs = [];
  sizes.filter(hasPricing).forEach(sz => {
    AVLPRCs.push({ SID: String(sz.SIZEID), MODID: 0, MINPRC: Number(sz.MINPRC), PRC: Number(sz.PRC), MAXPRC: Number(sz.MAXPRC), MPRC: Number(sz.MPRC), TAXINC: sz.TAXINC });
    Object.entries(sz.modState).forEach(([modsid, modprc]) => {
      if (modprc !== undefined)
        AVLPRCs.push({ SID: String(sz.SIZEID), MODID: Number(modsid), MODPRC: modprc });
    });
  });

  // Preserve routing
  const AVLPRTs = [];
  const vpids = [
    ...(avail.KPS || []).map(p => p.VPID),
    ...(avail.PSS || []).map(p => p.VPID),
    ...(avail.MLS || []).map(p => p.VPID),
    ...(avail.CWS || []).map(p => p.VPID),
  ];
  (avail.OTYPS || []).forEach(ot => {
    const [otid, ostid] = String(ot.OTYPSID).split('_').map(Number);
    vpids.forEach(vpid => {
      const ex = (ia.PTOS || []).find(p => p.OTYPSID === ot.OTYPSID && p.VPID === vpid);
      AVLPRTs.push({ OTID: otid, OSTID: ostid, VPID: vpid, PTO: !!ex?.PTO, RTO: !!ex?.RTO, MAK: !!ex?.MAK, LBL: !!ex?.LBL, PRP: !!ex?.PRP, CWP: !!ex?.CWP });
    });
  });

  return { IID, VPRC: ia.VPRC ?? false, PMP: ia.PMP ?? false, MAXMOD: ia.MAXMOD ?? 0, MINMOD: ia.MINMOD ?? 0, AVLSIZs, AVLPRCs, AVLPRTs };
}

function applyFlagsToMod(avail, attrsMap) {
  const mod  = avail.MOD ?? {};
  const base = { MID: mod.MID ?? avail.MID, ACT: mod.ACT ?? true, AVAL: mod.AVAL ?? true };
  attrsMap.forEach((val, key) => { base[key] = val; });
  return base;
}

// ── Reusable sub-components ──────────────────────────────────────────────────

function SectionHeader({ children }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '9px 16px', background: T.card2, borderBottom: SM_BORDER,
      color: T.text, fontWeight: 700, fontSize: '0.85rem', flexShrink: 0,
    }}>
      {children}
    </div>
  );
}

function InlineSearch({ value, onChange, placeholder, width = '160px' }) {
  return (
    <div style={{ position: 'relative' }}>
      <input value={value} onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '5px 26px 5px 10px', fontSize: '0.82rem', outline: 'none', width }}
        onFocus={e => (e.target.style.borderColor = T.borderHi)}
        onBlur={e  => (e.target.style.borderColor = '')} />
      {value && (
        <span onClick={() => onChange('')}
          style={{ position: 'absolute', right: '7px', top: '50%', transform: 'translateY(-50%)', color: T.muted, cursor: 'pointer', fontSize: '0.8rem', lineHeight: 1 }}>✕</span>
      )}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function BulkAvailModal({ items, mods, storeKey, stores = [], currentStore = null, log, onClose, defaultType = 'items' }) {

  // ── Config ────────────────────────────────────────────────────────────────
  const [targetType, setTargetType] = React.useState(defaultType); // 'items' | 'mods'
  // attrs: Map<key, boolean> — presence = included, value = ON(true)/OFF(false)
  const [attrs,      setAttrs]      = React.useState(() => new Map([['ACT', true]]));
  const [sizeMode,   setSizeMode]   = React.useState('all');   // 'all' | 'specific'
  const [selectedSizes, setSelectedSizes] = React.useState(new Set());

  // Sizes — probe first 8 items
  const [sizes,        setSizes]        = React.useState([]);
  const [sizesLoading, setSizesLoading] = React.useState(true);

  React.useEffect(() => {
    if (!items.length || !storeKey) { setSizesLoading(false); return; }
    const probeIds = items.slice(0, 8).map(it => Number(it.ID));
    Promise.allSettled(
      probeIds.map(iid => invoke('pos_get_item_availability', { storeKey, iid }))
    ).then(results => {
      const sizeMap = new Map();
      results.forEach(r => {
        if (r.status === 'fulfilled') {
          (r.value.SIZE || []).forEach(s => { if (!sizeMap.has(s.SIZEID)) sizeMap.set(s.SIZEID, s); });
        }
      });
      const merged = [...sizeMap.values()].sort((a, b) => (a.SORTID ?? 0) - (b.SORTID ?? 0));
      setSizes(merged);
    }).finally(() => setSizesLoading(false));
  }, []); // eslint-disable-line

  // Extra attributes discovered by probing selected items × selected stores
  const [extraAttrs,   setExtraAttrs]   = React.useState([]); // [{key, label}]
  const [extraLoading, setExtraLoading] = React.useState(false);

  function formatAttrLabel(key) {
    return key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
      .split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  }

  async function loadExtraAttrs() {
    const selectedItemList = items.filter(it => selectedItems.has(it.ID));
    if (selectedItemList.length === 0) {
      log('Load Extra Attrs: no items selected', 'warn');
      return;
    }

    const probeStoreKeys = targetStoreList.length > 0
      ? targetStoreList.map(s => s.store_key)
      : [storeKey];

    log(`Load Extra Attrs: probing ${selectedItemList.length} item${selectedItemList.length !== 1 ? 's' : ''} × ${probeStoreKeys.length} store${probeStoreKeys.length !== 1 ? 's' : ''}…`);
    setExtraLoading(true);
    setExtraAttrs([]);

    // Intersect modifier PNAM values across all selected items × stores
    let intersection = null; // Set<string> (PNAM) — null = not yet seeded
    let fetchErrors  = 0;

    for (const sk of probeStoreKeys) {
      for (const item of selectedItemList) {
        try {
          const avail = await invoke('pos_get_item_availability', { storeKey: sk, iid: Number(item.ID) });
          const mods  = avail.MODS || [];
          const names = new Set(mods.map(m => m.MNAM).filter(Boolean));

          log(`Load Extra Attrs: [${sk}] ${item.Name} — ${mods.length} modifier${mods.length !== 1 ? 's' : ''}${names.size > 0 ? ': ' + [...names].join(' | ') : '(no MNAM values found)'}`);

          const before = intersection === null ? null : intersection.size;
          intersection = intersection === null
            ? names
            : new Set([...intersection].filter(n => names.has(n)));
          if (before !== null) log(`Load Extra Attrs: intersection after [${item.Name}]: ${intersection.size} remaining${intersection.size > 0 ? ' — ' + [...intersection].join(' | ') : ''}`);
        } catch (e) {
          fetchErrors++;
          log(`Load Extra Attrs: [${sk}] ${item.Name} — fetch failed: ${String(e)}`, 'error');
        }
      }
    }

    if (intersection === null) {
      log('Load Extra Attrs: all fetches failed — no data to intersect', 'error');
      setExtraLoading(false);
      return;
    }

    // key = 'MOD_<PNAM>' so applyFlagsToItem can look up MODSID per store by PNAM
    const discovered = [...intersection].map(pnam => ({ key: `MOD_${pnam}`, label: pnam }));

    if (discovered.length === 0) {
      log(`Load Extra Attrs: no common modifiers found across all selected items${fetchErrors > 0 ? ` (${fetchErrors} fetch error${fetchErrors !== 1 ? 's' : ''})` : ''}`, 'warn');
    } else {
      log(`Load Extra Attrs: found ${discovered.length} common modifier${discovered.length !== 1 ? 's' : ''}: ${discovered.map(d => d.label).join(', ')}${fetchErrors > 0 ? ` (${fetchErrors} fetch error${fetchErrors !== 1 ? 's' : ''})` : ''}`, 'success');
    }

    setExtraAttrs(discovered);
    setExtraLoading(false);
  }

  function setAttrValue(key, val) {
    setAttrs(prev => { const n = new Map(prev); n.set(key, val); return n; });
  }
  function removeAttr(key) {
    setAttrs(prev => { const n = new Map(prev); n.delete(key); return n; });
  }
  function toggleSize(id) {
    setSelectedSizes(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  // When switching target type, clear attribute selection and extra attrs
  function switchType(t) {
    setTargetType(t);
    setAttrs(new Map([['ACT', true]]));
    setExtraAttrs([]);
    setSelectedItems(new Set());
    setSelectedMods(new Set());
  }

  // ── Item / Modifier selection ─────────────────────────────────────────────
  const [itemSearch,     setItemSearch]     = React.useState('');
  const [selectedItems,  setSelectedItems]  = React.useState(new Set());
  const [modSearch,      setModSearch]      = React.useState('');
  const [selectedMods,   setSelectedMods]   = React.useState(new Set());

  const filteredItems = React.useMemo(() => {
    const q = itemSearch.toLowerCase();
    return q ? items.filter(it =>
      (it.Name || '').toLowerCase().includes(q) ||
      (it.Category || '').toLowerCase().includes(q) ||
      String(it.ItemNo || '').toLowerCase().includes(q))
    : items;
  }, [items, itemSearch]);

  const filteredMods = React.useMemo(() => {
    const q = modSearch.toLowerCase();
    return q ? mods.filter(m =>
      (m.PNAM || m.Name || '').toLowerCase().includes(q) ||
      (m.ModifierCode || '').toLowerCase().includes(q))
    : mods;
  }, [mods, modSearch]);

  function toggleItem(id) {
    setSelectedItems(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }
  function selectAllItems()   { setSelectedItems(new Set(filteredItems.map(it => it.ID))); }
  function deselectAllItems() { setSelectedItems(new Set()); setExtraAttrs([]); }

  function toggleMod(id) {
    setSelectedMods(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }
  function selectAllMods()   { setSelectedMods(new Set(filteredMods.map(m => m.ID))); }
  function deselectAllMods() { setSelectedMods(new Set()); }

  // ── Store selection ───────────────────────────────────────────────────────
  const [storeSearch,    setStoreSearch]    = React.useState('');
  const [selectedStores, setSelectedStores] = React.useState(
    () => currentStore ? new Set([currentStore.store_key]) : new Set()
  );

  const filteredStores = React.useMemo(() => {
    const q = storeSearch.toLowerCase();
    return q ? stores.filter(s =>
      (s.store_name || '').toLowerCase().includes(q) ||
      (s.city || '').toLowerCase().includes(q) ||
      String(s.pos_store_number || '').includes(storeSearch))
    : stores;
  }, [stores, storeSearch]);

  function toggleStore(key) {
    setSelectedStores(prev => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n; });
  }
  function selectAllStores()   { setSelectedStores(new Set(filteredStores.map(s => s.store_key))); }
  function deselectAllStores() { setSelectedStores(new Set()); }

  // ── Execution ─────────────────────────────────────────────────────────────
  const [executing,   setExecuting]   = React.useState(false);
  const [progress,    setProgress]    = React.useState(null);
  const [done,        setDone]        = React.useState(false);
  const [resultToast, setResultToast] = React.useState(null);

  const targetStoreList = stores.filter(s => selectedStores.has(s.store_key));
  const selectionSize  = targetType === 'items' ? selectedItems.size : selectedMods.size;
  const attrDefs       = targetType === 'items' ? ITEM_ATTRS : MOD_ATTRS;
  const canExecute     = attrs.size > 0 && selectionSize > 0 && selectedStores.size > 0 && !executing;

  function buildAttrSummary() {
    return [...attrs.entries()].map(([k, v]) => {
      const label = attrDefs.find(d => d.key === k)?.label ?? k;
      return `${label} ${v ? 'ON' : 'OFF'}`;
    }).join(', ');
  }

  function isSessionError(msg) {
    const m = String(msg || '').toLowerCase();
    return m.includes('session') || m.includes('expired') || m.includes('401') ||
           m.includes('403') || m.includes('unauthorized') || m.includes('not logged') ||
           m.includes('re-fetch') || m.includes('login');
  }

  async function refreshSession(sk, storeName) {
    log(`Bulk [${storeName}]: session expired — fetching cookies…`, 'warn');
    try {
      const r = await invoke('pos_auto_fetch_cookies', { storeNumber: null, storeKey: sk });
      if (r.success) log(`Bulk [${storeName}]: session refreshed`, 'success');
      else           log(`Bulk [${storeName}]: session refresh failed — ${r.message}`, 'error');
      return r.success;
    } catch (e) {
      log(`Bulk [${storeName}]: session refresh error — ${e}`, 'error');
      return false;
    }
  }

  async function execute() {
    if (!canExecute) return;

    const attrSummary  = buildAttrSummary();
    const sizeFilter   = sizeMode === 'specific' && selectedSizes.size > 0 ? selectedSizes : null;
    const sizeSummary  = sizeMode === 'specific' && sizeFilter
      ? `sizes: ${[...sizeFilter].map(id => sizes.find(s => s.SIZEID === id)?.SNAM ?? id).join(', ')}`
      : 'all sizes';
    const typeSummary  = targetType === 'items' ? 'item' : 'modifier';

    const logSuffix = targetType === 'items' ? ` [${sizeSummary}]` : '';

    setExecuting(true);
    setProgress({ done: 0, total: selectionSize * targetStoreList.length, storeLabel: '', errors: [] });

    log(`Bulk toggle started — ${selectionSize} ${typeSummary}${selectionSize !== 1 ? 's' : ''} × ${targetStoreList.length} store${targetStoreList.length !== 1 ? 's' : ''} | ${attrSummary}${logSuffix}`, 'info');

    const succeeded = [];
    const failed    = [];

    if (targetType === 'items') {
      const targetNames = new Set(items.filter(it => selectedItems.has(it.ID)).map(it => it.Name));

      for (const store of targetStoreList) {
        const sk        = store.store_key;
        const storeName = store.store_name;
        setProgress(p => ({ ...p, storeLabel: storeName }));

        let storeItems = [];
        try {
          storeItems = await invoke('pos_list_menu_items', { storeKey: sk });
          if (!Array.isArray(storeItems)) storeItems = [];
        } catch (e) {
          if (isSessionError(String(e))) {
            const ok = await refreshSession(sk, storeName);
            if (ok) {
              try {
                storeItems = await invoke('pos_list_menu_items', { storeKey: sk });
                if (!Array.isArray(storeItems)) storeItems = [];
              } catch (e2) {
                log(`Bulk ✗ ${storeName}: item list failed after session refresh — ${e2}`, 'error');
                targetNames.forEach(n => failed.push({ store: storeName, name: n, msg: 'Item list unavailable after session refresh' }));
                setProgress(p => ({ ...p, done: p.done + targetNames.size }));
                continue;
              }
            } else {
              targetNames.forEach(n => failed.push({ store: storeName, name: n, msg: 'Session refresh failed' }));
              setProgress(p => ({ ...p, done: p.done + targetNames.size }));
              continue;
            }
          } else {
            log(`Bulk ✗ ${storeName}: could not load item list — ${e}`, 'error');
            targetNames.forEach(n => failed.push({ store: storeName, name: n, msg: 'Item list unavailable' }));
            setProgress(p => ({ ...p, done: p.done + targetNames.size }));
            continue;
          }
        }

        const matched   = storeItems.filter(it => targetNames.has(it.Name));
        const unmatched = [...targetNames].filter(n => !matched.some(it => it.Name === n));
        unmatched.forEach(n => {
          failed.push({ store: storeName, name: n, msg: 'Item not found in this store' });
          setProgress(p => ({ ...p, done: p.done + 1 }));
        });

        for (const item of matched) {
          try {
            const avail   = await invoke('pos_get_item_availability', { storeKey: sk, iid: Number(item.ID) });
            const payload = applyFlagsToItem(avail, attrs, sizeFilter);
            const result  = await invoke('pos_save_item_availability', { storeKey: sk, payload });
            if (!result.success) throw new Error(result.message || 'Save failed');
            succeeded.push({ store: storeName, name: item.Name });
            setProgress(p => ({ ...p, done: p.done + 1 }));
          } catch (e) {
            const msg = String(e);
            if (isSessionError(msg)) {
              const ok = await refreshSession(sk, storeName);
              if (ok) {
                try {
                  const avail2   = await invoke('pos_get_item_availability', { storeKey: sk, iid: Number(item.ID) });
                  const payload2 = applyFlagsToItem(avail2, attrs, sizeFilter);
                  const result2  = await invoke('pos_save_item_availability', { storeKey: sk, payload: payload2 });
                  if (!result2.success) throw new Error(result2.message || 'Save failed');
                  succeeded.push({ store: storeName, name: item.Name });
                  setProgress(p => ({ ...p, done: p.done + 1 }));
                  continue;
                } catch (e2) {
                  failed.push({ store: storeName, name: item.Name, msg: String(e2) });
                  setProgress(p => ({ ...p, done: p.done + 1, errors: [...p.errors, { store: storeName, name: item.Name, msg: String(e2) }] }));
                  continue;
                }
              }
            }
            failed.push({ store: storeName, name: item.Name, msg });
            setProgress(p => ({ ...p, done: p.done + 1, errors: [...p.errors, { store: storeName, name: item.Name, msg }] }));
          }
        }

        const ok   = succeeded.filter(s => s.store === storeName);
        const fail = failed.filter(s => s.store === storeName);
        if (ok.length)   log(`Bulk [${storeName}] ✓ (${ok.length}): ${ok.map(s => s.name).join(', ')}`, 'success');
        if (fail.length) fail.forEach(f => log(`Bulk [${storeName}] ✗ ${f.name}: ${f.msg}`, 'error'));
      }

    } else {
      // Modifiers
      const targetNames = new Set(mods.filter(m => selectedMods.has(m.ID)).map(m => m.PNAM || m.Name));

      for (const store of targetStoreList) {
        const sk        = store.store_key;
        const storeName = store.store_name;
        setProgress(p => ({ ...p, storeLabel: storeName }));

        let storeMods = [];
        try {
          storeMods = await invoke('pos_list_modifiers', { storeKey: sk });
          if (!Array.isArray(storeMods)) storeMods = [];
        } catch (e) {
          if (isSessionError(String(e))) {
            const ok = await refreshSession(sk, storeName);
            if (ok) {
              try {
                storeMods = await invoke('pos_list_modifiers', { storeKey: sk });
                if (!Array.isArray(storeMods)) storeMods = [];
              } catch (e2) {
                log(`Bulk ✗ ${storeName}: modifier list failed after session refresh — ${e2}`, 'error');
                targetNames.forEach(n => failed.push({ store: storeName, name: n, msg: 'Modifier list unavailable after session refresh' }));
                setProgress(p => ({ ...p, done: p.done + targetNames.size }));
                continue;
              }
            } else {
              targetNames.forEach(n => failed.push({ store: storeName, name: n, msg: 'Session refresh failed' }));
              setProgress(p => ({ ...p, done: p.done + targetNames.size }));
              continue;
            }
          } else {
            log(`Bulk ✗ ${storeName}: could not load modifier list — ${e}`, 'error');
            targetNames.forEach(n => failed.push({ store: storeName, name: n, msg: 'Modifier list unavailable' }));
            setProgress(p => ({ ...p, done: p.done + targetNames.size }));
            continue;
          }
        }

        const matched   = storeMods.filter(m => targetNames.has(m.PNAM || m.Name));
        const unmatched = [...targetNames].filter(n => !matched.some(m => (m.PNAM || m.Name) === n));
        unmatched.forEach(n => {
          failed.push({ store: storeName, name: n, msg: 'Modifier not found in this store' });
          setProgress(p => ({ ...p, done: p.done + 1 }));
        });

        for (const mod of matched) {
          const displayName = mod.PNAM || mod.Name;
          try {
            const avail   = await invoke('pos_get_modifier_availability', { storeKey: sk, mid: Number(mod.ID) });
            const payload = applyFlagsToMod(avail, attrs);
            const result  = await invoke('pos_save_modifier_availability', { storeKey: sk, payload });
            if (!result.success) throw new Error(result.message || 'Save failed');
            succeeded.push({ store: storeName, name: displayName });
            setProgress(p => ({ ...p, done: p.done + 1 }));
          } catch (e) {
            const msg = String(e);
            if (isSessionError(msg)) {
              const ok = await refreshSession(sk, storeName);
              if (ok) {
                try {
                  const avail2   = await invoke('pos_get_modifier_availability', { storeKey: sk, mid: Number(mod.ID) });
                  const payload2 = applyFlagsToMod(avail2, attrs);
                  const result2  = await invoke('pos_save_modifier_availability', { storeKey: sk, payload: payload2 });
                  if (!result2.success) throw new Error(result2.message || 'Save failed');
                  succeeded.push({ store: storeName, name: displayName });
                  setProgress(p => ({ ...p, done: p.done + 1 }));
                  continue;
                } catch (e2) {
                  failed.push({ store: storeName, name: displayName, msg: String(e2) });
                  setProgress(p => ({ ...p, done: p.done + 1, errors: [...p.errors, { store: storeName, name: displayName, msg: String(e2) }] }));
                  continue;
                }
              }
            }
            failed.push({ store: storeName, name: displayName, msg });
            setProgress(p => ({ ...p, done: p.done + 1, errors: [...p.errors, { store: storeName, name: displayName, msg }] }));
          }
        }

        const ok   = succeeded.filter(s => s.store === storeName);
        const fail = failed.filter(s => s.store === storeName);
        if (ok.length)   log(`Bulk [${storeName}] ✓ (${ok.length}): ${ok.map(s => s.name).join(', ')}`, 'success');
        if (fail.length) fail.forEach(f => log(`Bulk [${storeName}] ✗ ${f.name}: ${f.msg}`, 'error'));
      }
    }

    log(
      `Bulk toggle complete — ${succeeded.length} succeeded, ${failed.length} failed across ${targetStoreList.length} store${targetStoreList.length !== 1 ? 's' : ''}`,
      failed.length > 0 ? 'warn' : 'success'
    );

    setExecuting(false);
    setDone(true);
    setSelectedItems(new Set());
    setSelectedMods(new Set());
    setAttrs(new Map([['ACT', true]]));
    setResultToast({
      succeeded, failed,
      summary: `${attrSummary}${logSuffix}`,
    });
  }

  // ── Shared styles ─────────────────────────────────────────────────────────

  const TD = { padding: '7px 10px', fontSize: '0.81rem', verticalAlign: 'middle', borderBottom: SM_BORDER };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div style={IA_OVERLAY} onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div style={{
        position: 'relative',
        background: T.card, border: SM_BORDER, borderRadius: '14px',
        width: 'min(97vw, 1060px)', maxHeight: '90vh',
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
      }}>

        {/* ── Header ── */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: SM_BORDER, flexShrink: 0, background: T.card2 }}>
          <div>
            <div style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>Bulk Availability Toggle</div>
            <div style={{ color: T.muted, fontSize: '0.75rem', marginTop: '2px' }}>
              Turn attributes ON or OFF for items or modifiers across multiple stores at once
            </div>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: T.muted, fontSize: '1.2rem', cursor: 'pointer', lineHeight: 1 }}>✕</button>
        </div>

        {/* ── Body ── */}
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0 }}>

          {/* ── LEFT: Configuration ── */}
          <div style={{ width: '260px', flexShrink: 0, borderRight: SM_BORDER, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <SectionHeader>Configuration</SectionHeader>

            <div style={{ flex: 1, overflowY: 'auto', padding: '14px' }}>

              {/* Target type toggle */}
              <div style={{ marginBottom: '16px' }}>
                <div style={{ color: T.muted, fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700, marginBottom: '6px' }}>
                  Target Type
                </div>
                <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '8px', border: SM_BORDER }}>
                  {[['items', 'Items'], ['mods', 'Modifiers']].map(([t, lbl]) => (
                    <button key={t} onClick={() => switchType(t)} {...HOVER_BTN}
                      style={{ ...SM_BTN, flex: 1, background: targetType === t ? T.accent : 'transparent', color: targetType === t ? '#05181A' : T.muted, padding: '5px 8px', fontSize: '0.75rem' }}>
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Attributes */}
              <div style={{ marginBottom: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <span style={{ color: T.muted, fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>Attributes</span>
                  {targetType === 'items' && (
                    <button onClick={loadExtraAttrs}
                      disabled={extraLoading || selectedItems.size === 0}
                      {...HOVER_BTN}
                      style={{ ...SM_BTN, fontSize: '0.62rem', padding: '2px 7px', color: extraLoading ? T.dim : T.accent, background: 'transparent', border: `1px solid ${T.border}`, opacity: selectedItems.size === 0 ? 0.4 : 1, cursor: selectedItems.size === 0 ? 'not-allowed' : 'pointer' }}>
                      {extraLoading ? 'Loading…' : 'Load Extra'}
                    </button>
                  )}
                </div>
                {attrDefs.map(({ key, label, desc }) => {
                  const included = attrs.has(key);
                  const val      = attrs.get(key);
                  return (
                    <div key={key} style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      padding: '5px 8px', borderRadius: '7px', marginBottom: '4px',
                      border: included ? `1px solid ${T.border}` : SM_BORDER,
                      background: included ? T.card2 : 'transparent',
                      opacity: included ? 1 : 0.5,
                      transition: 'all 0.12s',
                    }}>
                      <span style={{ fontSize: '0.78rem', color: included ? T.text : T.muted }}>
                        <span style={{ fontWeight: included ? 600 : 400 }}>{label}</span>
                        <span style={{ display: 'block', fontSize: '0.66rem', color: T.dim, lineHeight: 1.2 }}>{desc}</span>
                      </span>
                      <div style={{ display: 'flex', gap: '3px', flexShrink: 0 }}>
                        {[
                          { v: false, label: 'OFF', color: T.rose,  bg: T.roseSubtle,  border: T.roseBorder },
                          { v: true,  label: 'ON',  color: T.green, bg: T.greenSubtle, border: 'rgba(61,207,142,0.3)' },
                        ].map(opt => {
                          const active = included && val === opt.v;
                          return (
                            <button key={opt.label}
                              onClick={() => active ? removeAttr(key) : setAttrValue(key, opt.v)}
                              style={{
                                padding: '2px 7px', borderRadius: '5px', fontSize: '0.68rem', fontWeight: 600,
                                cursor: 'pointer', transition: 'all 0.12s',
                                border: active ? `1px solid ${opt.border}` : SM_BORDER,
                                background: active ? opt.bg : 'transparent',
                                color: active ? opt.color : T.dim,
                              }}>
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

                {/* Extra (dynamic) attributes */}
                {extraAttrs.length > 0 && (
                  <>
                    <div style={{ borderTop: `1px solid ${T.border}`, margin: '6px 0 6px', opacity: 0.4 }} />
                    {extraAttrs.map(({ key, label }) => {
                      const included = attrs.has(key);
                      const val      = attrs.get(key);
                      return (
                        <div key={key} style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                          padding: '5px 8px', borderRadius: '7px', marginBottom: '4px',
                          border: included ? `1px solid ${T.border}` : SM_BORDER,
                          background: included ? T.card2 : 'transparent',
                          opacity: included ? 1 : 0.5,
                          transition: 'all 0.12s',
                        }}>
                          <span style={{ fontSize: '0.78rem', color: included ? T.text : T.muted, fontWeight: included ? 600 : 400 }}>
                            {label}
                          </span>
                          <div style={{ display: 'flex', gap: '3px', flexShrink: 0 }}>
                            {[
                              { v: false, label: 'OFF', color: T.rose,  bg: T.roseSubtle,  border: T.roseBorder },
                              { v: true,  label: 'ON',  color: T.green, bg: T.greenSubtle, border: 'rgba(61,207,142,0.3)' },
                            ].map(opt => {
                              const active = included && val === opt.v;
                              return (
                                <button key={opt.label}
                                  onClick={() => active ? removeAttr(key) : setAttrValue(key, opt.v)}
                                  style={{
                                    padding: '2px 7px', borderRadius: '5px', fontSize: '0.68rem', fontWeight: 600,
                                    cursor: 'pointer', transition: 'all 0.12s',
                                    border: active ? `1px solid ${opt.border}` : SM_BORDER,
                                    background: active ? opt.bg : 'transparent',
                                    color: active ? opt.color : T.dim,
                                  }}>
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}
              </div>

              {/* Size filter — items only */}
              {targetType === 'items' && (
                <div style={{ marginBottom: '16px' }}>
                  <div style={{ color: T.muted, fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700, marginBottom: '6px' }}>
                    Sizes
                  </div>
                  {[['all', 'All Sizes'], ['specific', 'Specific Sizes']].map(([m, lbl]) => (
                    <label key={m} style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', marginBottom: '5px', color: sizeMode === m ? T.text : T.muted, fontSize: '0.78rem' }}>
                      <span style={{
                        width: '14px', height: '14px', borderRadius: '50%', flexShrink: 0, display: 'inline-block',
                        border: sizeMode === m ? `4px solid ${T.accent}` : `2px solid ${T.border}`,
                        background: 'transparent', boxSizing: 'border-box',
                        cursor: 'pointer',
                      }} onClick={() => setSizeMode(m)} />
                      {lbl}
                    </label>
                  ))}
                  {sizeMode === 'specific' && (
                    <div style={{ marginTop: '6px', paddingLeft: '4px' }}>
                      {sizesLoading
                        ? <span style={{ color: T.muted, fontSize: '0.75rem' }}>Loading sizes…</span>
                        : sizes.length === 0
                          ? <span style={{ color: T.muted, fontSize: '0.75rem' }}>No sizes found</span>
                          : sizes.map(s => {
                              const on = selectedSizes.has(s.SIZEID);
                              return (
                                <button key={s.SIZEID} onClick={() => toggleSize(s.SIZEID)}
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: '5px',
                                    margin: '0 4px 4px 0', padding: '4px 10px', borderRadius: '20px',
                                    fontSize: '0.75rem', cursor: 'pointer',
                                    background: on ? T.glow : T.card2,
                                    border: on ? `1px solid ${T.borderHi}` : SM_BORDER,
                                    color: on ? T.accent : T.muted,
                                    transition: 'all 0.12s',
                                  }}>
                                  {s.SNAM}
                                </button>
                              );
                            })
                      }
                    </div>
                  )}
                </div>
              )}

            </div>
          </div>

          {/* ── RIGHT: Items/Mods (top) + Stores (bottom) ── */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0 }}>

            {/* Items / Modifiers panel */}
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderBottom: SM_BORDER }}>
              <SectionHeader>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span>{targetType === 'items' ? 'Items' : 'Modifiers'}</span>
                  <span style={{ color: T.muted, fontWeight: 400, fontSize: '0.75rem' }}>
                    {selectionSize} selected
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  {targetType === 'items'
                    ? <InlineSearch value={itemSearch} onChange={setItemSearch} placeholder="Search items…" />
                    : <InlineSearch value={modSearch}  onChange={setModSearch}  placeholder="Search modifiers…" />
                  }
                  <button onClick={targetType === 'items' ? selectAllItems : selectAllMods} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER, padding: '4px 10px', fontSize: '0.72rem' }}>All</button>
                  <button onClick={targetType === 'items' ? deselectAllItems : deselectAllMods} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER, padding: '4px 10px', fontSize: '0.72rem' }}>None</button>
                </div>
              </SectionHeader>

              <div style={{ flex: 1, overflowY: 'auto' }}>
                {targetType === 'items' ? (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.81rem' }}>
                    <thead>
                      <tr>
                        <th style={{ background: T.card2, padding: '7px 10px', borderBottom: SM_BORDER, width: '36px', position: 'sticky', top: 0, zIndex: 1 }}>
                          <input type="checkbox" style={OA_CHK}
                            checked={filteredItems.length > 0 && filteredItems.every(it => selectedItems.has(it.ID))}
                            onChange={e => e.target.checked ? selectAllItems() : deselectAllItems()} />
                        </th>
                        {[['ID','56px'], ['Item No','80px'], ['Name',''], ['Category','130px'], ['Active','60px']].map(([lbl, w]) => (
                          <th key={lbl} style={{ background: T.card2, color: T.navyHi, fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700, padding: '7px 10px', borderBottom: SM_BORDER, textAlign: 'left', width: w || undefined, whiteSpace: 'nowrap', position: 'sticky', top: 0, zIndex: 1 }}>
                            {lbl}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredItems.map((it, idx) => {
                        const sel = selectedItems.has(it.ID);
                        const on  = it.Active === 1 || it.Active === true;
                        return (
                          <tr key={it.ID} onClick={() => toggleItem(it.ID)}
                            style={{ cursor: 'pointer', background: sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover, borderBottom: SM_BORDER, transition: 'background 0.1s' }}
                            onMouseEnter={e => { if (!sel) e.currentTarget.style.background = T.hoverMed; }}
                            onMouseLeave={e => { e.currentTarget.style.background = sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover; }}>
                            <td style={{ ...TD, textAlign: 'center' }}>
                              <input type="checkbox" style={OA_CHK} checked={sel} onChange={() => toggleItem(it.ID)} onClick={e => e.stopPropagation()} />
                            </td>
                            <td style={{ ...TD, color: T.muted }}>{it.ID}</td>
                            <td style={{ ...TD, fontFamily: 'monospace', color: T.amber, fontSize: '0.78rem' }}>{it.ItemNo || '—'}</td>
                            <td style={{ ...TD, color: T.text, fontWeight: sel ? 600 : 400 }}>{it.Name}</td>
                            <td style={{ ...TD, color: T.navyHi }}>{it.Category || '—'}</td>
                            <td style={{ ...TD, textAlign: 'center' }}>
                              <span style={{ width: '8px', height: '8px', borderRadius: '50%', display: 'inline-block', background: on ? T.green : T.dim, boxShadow: on ? `0 0 5px ${T.green}` : 'none' }} />
                            </td>
                          </tr>
                        );
                      })}
                      {filteredItems.length === 0 && (
                        <tr><td colSpan={6} style={{ ...TD, textAlign: 'center', color: T.muted, padding: '24px' }}>No items match.</td></tr>
                      )}
                    </tbody>
                  </table>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.81rem' }}>
                    <thead>
                      <tr>
                        <th style={{ background: T.card2, padding: '7px 10px', borderBottom: SM_BORDER, width: '36px', position: 'sticky', top: 0, zIndex: 1 }}>
                          <input type="checkbox" style={OA_CHK}
                            checked={filteredMods.length > 0 && filteredMods.every(m => selectedMods.has(m.ID))}
                            onChange={e => e.target.checked ? selectAllMods() : deselectAllMods()} />
                        </th>
                        {[['ID','56px'], ['Code','90px'], ['Name',''], ['Active','60px']].map(([lbl, w]) => (
                          <th key={lbl} style={{ background: T.card2, color: T.navyHi, fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700, padding: '7px 10px', borderBottom: SM_BORDER, textAlign: 'left', width: w || undefined, whiteSpace: 'nowrap', position: 'sticky', top: 0, zIndex: 1 }}>
                            {lbl}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredMods.map((m, idx) => {
                        const sel = selectedMods.has(m.ID);
                        const on  = m.IsActive === 1 || m.IsActive === true;
                        return (
                          <tr key={m.ID} onClick={() => toggleMod(m.ID)}
                            style={{ cursor: 'pointer', background: sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover, borderBottom: SM_BORDER, transition: 'background 0.1s' }}
                            onMouseEnter={e => { if (!sel) e.currentTarget.style.background = T.hoverMed; }}
                            onMouseLeave={e => { e.currentTarget.style.background = sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover; }}>
                            <td style={{ ...TD, textAlign: 'center' }}>
                              <input type="checkbox" style={OA_CHK} checked={sel} onChange={() => toggleMod(m.ID)} onClick={e => e.stopPropagation()} />
                            </td>
                            <td style={{ ...TD, color: T.muted }}>{m.ID}</td>
                            <td style={{ ...TD, fontFamily: 'monospace', color: T.amber, fontSize: '0.78rem' }}>{m.ModifierCode || '—'}</td>
                            <td style={{ ...TD, color: T.text, fontWeight: sel ? 600 : 400 }}>{m.PNAM || m.Name || '—'}</td>
                            <td style={{ ...TD, textAlign: 'center' }}>
                              <span style={{ width: '8px', height: '8px', borderRadius: '50%', display: 'inline-block', background: on ? T.green : T.dim, boxShadow: on ? `0 0 5px ${T.green}` : 'none' }} />
                            </td>
                          </tr>
                        );
                      })}
                      {filteredMods.length === 0 && (
                        <tr><td colSpan={4} style={{ ...TD, textAlign: 'center', color: T.muted, padding: '24px' }}>No modifiers match.</td></tr>
                      )}
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            {/* Stores panel */}
            <div style={{ flexShrink: 0, maxHeight: '210px', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <SectionHeader>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span>Target Stores</span>
                  <span style={{ color: T.muted, fontWeight: 400, fontSize: '0.75rem' }}>{selectedStores.size} selected</span>
                </div>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <InlineSearch value={storeSearch} onChange={setStoreSearch} placeholder="Search stores…" />
                  <button onClick={selectAllStores} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER, padding: '4px 10px', fontSize: '0.72rem' }}>All</button>
                  <button onClick={deselectAllStores} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER, padding: '4px 10px', fontSize: '0.72rem' }}>None</button>
                </div>
              </SectionHeader>

              <div style={{ flex: 1, overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.81rem' }}>
                  <thead>
                    <tr>
                      <th style={{ background: T.card2, padding: '7px 10px', borderBottom: SM_BORDER, width: '36px', position: 'sticky', top: 0, zIndex: 1 }}>
                        <input type="checkbox" style={OA_CHK}
                          checked={filteredStores.length > 0 && filteredStores.every(s => selectedStores.has(s.store_key))}
                          onChange={e => e.target.checked ? selectAllStores() : deselectAllStores()} />
                      </th>
                      {[['Store',''], ['City','120px'], ['POS #','72px']].map(([lbl, w]) => (
                        <th key={lbl} style={{ background: T.card2, color: T.navyHi, fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700, padding: '7px 10px', borderBottom: SM_BORDER, textAlign: 'left', width: w || undefined, whiteSpace: 'nowrap', position: 'sticky', top: 0, zIndex: 1 }}>
                          {lbl}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStores.map((s, idx) => {
                      const sel       = selectedStores.has(s.store_key);
                      const isCurrent = currentStore && s.store_key === currentStore.store_key;
                      return (
                        <tr key={s.store_key} onClick={() => toggleStore(s.store_key)}
                          style={{ cursor: 'pointer', background: sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover, borderBottom: SM_BORDER, transition: 'background 0.1s' }}
                          onMouseEnter={e => { if (!sel) e.currentTarget.style.background = T.hoverMed; }}
                          onMouseLeave={e => { e.currentTarget.style.background = sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover; }}>
                          <td style={{ ...TD, textAlign: 'center' }}>
                            <input type="checkbox" style={OA_CHK} checked={sel} onChange={() => toggleStore(s.store_key)} onClick={e => e.stopPropagation()} />
                          </td>
                          <td style={{ ...TD, color: T.text, fontWeight: sel ? 600 : 400 }}>
                            {s.store_name}
                            {isCurrent && <span style={{ marginLeft: '6px', fontSize: '0.65rem', color: T.accent, fontWeight: 600 }}>current</span>}
                          </td>
                          <td style={{ ...TD, color: T.muted }}>{s.city || '—'}</td>
                          <td style={{ ...TD, fontFamily: 'monospace', color: T.amber, fontSize: '0.78rem' }}>{s.pos_store_number || '—'}</td>
                        </tr>
                      );
                    })}
                    {filteredStores.length === 0 && (
                      <tr><td colSpan={4} style={{ ...TD, textAlign: 'center', color: T.muted, padding: '16px' }}>No stores match.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        {/* ── Result toast ── */}
        {resultToast && (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(8,14,24,0.75)', borderRadius: '14px', zIndex: 10 }}>
            <div style={{
              background: T.card2, border: `1px solid ${resultToast.failed.length ? T.roseBorder : T.borderHi}`,
              borderRadius: '14px', padding: '28px 32px', minWidth: '320px', maxWidth: '480px',
              boxShadow: '0 20px 60px rgba(0,0,0,0.8)',
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', textAlign: 'center',
            }}>
              <div style={{
                width: '48px', height: '48px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.4rem',
                background: resultToast.failed.length ? T.roseSubtle : T.greenSubtle,
                border: `1px solid ${resultToast.failed.length ? T.roseBorder : 'rgba(61,207,142,0.3)'}`,
              }}>
                {resultToast.failed.length ? '⚠' : '✓'}
              </div>
              <div style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>
                {resultToast.failed.length === 0 ? 'All changes applied' : 'Completed with errors'}
              </div>
              <div style={{ color: T.muted, fontSize: '0.75rem', lineHeight: 1.5 }}>{resultToast.summary}</div>
              <div style={{ display: 'flex', gap: '16px', marginTop: '4px' }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ color: T.green, fontWeight: 700, fontSize: '1.2rem' }}>{resultToast.succeeded.length}</div>
                  <div style={{ color: T.muted, fontSize: '0.7rem' }}>succeeded</div>
                </div>
                {resultToast.failed.length > 0 && (
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ color: T.rose, fontWeight: 700, fontSize: '1.2rem' }}>{resultToast.failed.length}</div>
                    <div style={{ color: T.muted, fontSize: '0.7rem' }}>failed</div>
                  </div>
                )}
              </div>
              {resultToast.failed.length > 0 && (
                <div style={{ width: '100%', maxHeight: '80px', overflowY: 'auto', background: T.surface, borderRadius: '8px', padding: '6px 10px', textAlign: 'left' }}>
                  {resultToast.failed.map((f, i) => (
                    <div key={i} style={{ color: T.rose, fontSize: '0.72rem', padding: '2px 0' }}>✗ [{f.store}] {f.name}: {f.msg}</div>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
                <button onClick={() => setResultToast(null)} {...HOVER_BTN}
                  style={{ ...SM_BTN, background: T.card, color: T.muted, border: SM_BORDER, padding: '7px 20px' }}>
                  Run Another
                </button>
                <button onClick={onClose} {...HOVER_BTN}
                  style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding: '7px 24px' }}>
                  Done
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Progress bar ── */}
        {progress && (
          <div style={{ padding: '10px 20px', borderTop: SM_BORDER, background: T.surface, flexShrink: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: T.muted, marginBottom: '5px' }}>
              <span>{done ? 'Complete' : `Processing ${progress.storeLabel}…`} {progress.done} / {progress.total}</span>
              {progress.errors.length > 0 && <span style={{ color: T.rose }}>{progress.errors.length} error{progress.errors.length > 1 ? 's' : ''}</span>}
            </div>
            <div style={{ height: '5px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
              <div style={{
                height: '100%', borderRadius: '999px', transition: 'width 0.3s ease',
                background: progress.errors.length
                  ? `linear-gradient(90deg, ${T.accent}, ${T.amber})`
                  : `linear-gradient(90deg, ${T.accent}, ${T.soft})`,
                width: `${progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%`,
              }} />
            </div>
          </div>
        )}

        {/* ── Footer ── */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 20px', borderTop: SM_BORDER, flexShrink: 0 }}>
          <div style={{ fontSize: '0.75rem', color: T.muted }}>
            {canExecute || (attrs.size > 0 && selectionSize > 0 && selectedStores.size > 0)
              ? <span>
                  <span style={{ color: T.text }}>{attrs.size}</span> attr{attrs.size !== 1 ? 's' : ''}{' '}
                  · <span style={{ color: T.text }}>{selectionSize}</span> {targetType === 'items' ? 'item' : 'modifier'}{selectionSize !== 1 ? 's' : ''}{' '}
                  · <span style={{ color: T.text }}>{selectedStores.size}</span> store{selectedStores.size !== 1 ? 's' : ''}
                </span>
              : 'Select attributes, targets, and stores to continue'
            }
          </div>
          <div style={{ display: 'flex', gap: '10px' }}>
            {done
              ? <button onClick={onClose} {...HOVER_BTN} style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding: '7px 24px' }}>Done</button>
              : <>
                  <button onClick={onClose} disabled={executing} {...HOVER_BTN}
                    style={{ ...SM_BTN, color: T.muted, border: SM_BORDER }}>Cancel</button>
                  <button onClick={execute} disabled={!canExecute} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: canExecute ? T.accent : T.card2, color: canExecute ? '#05181A' : T.muted, padding: '7px 24px', cursor: canExecute ? 'pointer' : 'not-allowed' }}>
                    {executing
                      ? 'Running…'
                      : `Apply to ${selectionSize || '—'} ${targetType === 'items' ? 'Item' : 'Modifier'}${selectionSize !== 1 ? 's' : ''}${selectedStores.size > 1 ? ` × ${selectedStores.size} Stores` : ''}`
                    }
                  </button>
                </>
            }
          </div>
        </div>
      </div>
    </div>
  );
}
