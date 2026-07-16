import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { SM_BORDER, SM_BTN, SM_INPUT_BG, HOVER_BTN } from '../constants/storeManagerStyles';
import { IA_OVERLAY } from '../constants/itemAvailStyles';
import { OA_CHK } from '../constants/onlineAvailStyles';
import { T } from '../constants/theme';

// ── Payload builder (applied per-item during execution) ───────────────────────

function applyRulesToAvail(avail, rules) {
  const ia    = avail.IAVAL ?? {};
  const IID   = String(ia.IID ?? avail.IID ?? '');
  const iaSizes = ia.SIZE || [];
  const allSizes = avail.SIZE || [];
  const itemModIds = new Set((avail.MODS || []).map(m => Number(m.MODSID)));

  // AVLSIZs — preserve current flags
  const AVLSIZs = allSizes.map(sz => {
    const s = iaSizes.find(s => s.SIZEID === sz.SIZEID);
    if (!s || !s.ACT) return { SID: String(sz.SIZEID), ACT: false, AVL: false, OL: false, KSK: false, QR: false, O3PS: false, PRCs: [] };
    return { SID: String(sz.SIZEID), ACT: s.ACT, AVL: s.AVL, OL: s.OL, KSK: s.KSK, QR: s.QR, O3PS: s.O3PS };
  });

  // Build AVLPRCs map from existing data
  const prcMap = {};
  iaSizes.forEach(sz => {
    if (!sz.ACT) return;
    prcMap[`${sz.SIZEID}_0`] = {
      SID: String(sz.SIZEID), MODID: 0,
      MINPRC: sz.MINPRC ?? 0, PRC: sz.PRC ?? 0,
      MAXPRC: sz.MAXPRC ?? 0, MPRC: sz.MPRC ?? 0, TAXINC: sz.TAXINC ?? false,
    };
    (sz.MODPRCS || []).forEach(mp => {
      const mid = Number(mp.MODSID);
      if (mid === 0) return;
      prcMap[`${sz.SIZEID}_${mid}`] = { SID: String(sz.SIZEID), MODID: mid, MODPRC: mp.MODPRC };
    });
  });

  // Apply rules — skip if this item doesn't have the size or modifier
  const activeSizeIds = new Set(iaSizes.filter(s => s.ACT).map(s => s.SIZEID));
  rules.forEach(rule => {
    if (!activeSizeIds.has(Number(rule.sizeId))) return;
    if (!itemModIds.has(Number(rule.modId))) return;
    const key = `${rule.sizeId}_${rule.modId}`;
    if (!rule.enabled) {
      prcMap[key] = { SID: String(rule.sizeId), MODID: Number(rule.modId), MODPRC: -1 };
    } else {
      delete prcMap[key];
    }
  });

  const AVLPRCs = Object.values(prcMap);

  // Preserve existing printer routing from PTOS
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
      AVLPRTs.push({
        OTID: otid, OSTID: ostid, VPID: vpid,
        PTO: !!ex?.PTO, RTO: !!ex?.RTO, MAK: !!ex?.MAK,
        LBL: !!ex?.LBL, PRP: !!ex?.PRP, CWP: !!ex?.CWP,
      });
    });
  });

  return {
    IID, VPRC: ia.VPRC ?? false, PMP: ia.PMP ?? false,
    MAXMOD: ia.MAXMOD ?? 0, MINMOD: ia.MINMOD ?? 0,
    AVLSIZs, AVLPRCs, AVLPRTs,
  };
}

// ── Custom styled dropdown (replaces native <select>) ────────────────────────

export function StyledSelect({ value, onChange, options }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef(null);
  const selected = options.find(o => o.value === value);

  React.useEffect(() => {
    if (!open) return;
    function onDown(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      {/* Trigger */}
      <div onClick={() => setOpen(o => !o)}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          background: SM_INPUT_BG, border: open ? `1px solid ${T.borderHi}` : SM_BORDER,
          borderRadius: '7px', color: T.text, padding: '6px 10px',
          fontSize: '0.82rem', cursor: 'pointer', userSelect: 'none',
        }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {selected?.label ?? '—'}
        </span>
        <span style={{ color: T.muted, fontSize: '0.6rem', marginLeft: '8px', flexShrink: 0 }}>
          {open ? '▲' : '▼'}
        </span>
      </div>

      {/* List */}
      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 9999,
          background: T.surface, border: `1px solid ${T.borderHi}`,
          borderRadius: '8px', overflow: 'hidden',
          boxShadow: '0 8px 24px rgba(0,0,0,0.7)',
          maxHeight: '220px', overflowY: 'auto',
        }}>
          {options.map(o => {
            const active = o.value === value;
            return (
              <div key={o.value}
                onMouseDown={e => { e.preventDefault(); onChange(o.value); setOpen(false); }}
                style={{
                  padding: '7px 12px', fontSize: '0.82rem', cursor: 'pointer',
                  background: active ? T.glow : 'transparent',
                  color: active ? T.accent : T.text,
                  borderBottom: `1px solid ${T.border}`,
                  transition: 'background 0.1s',
                }}
                onMouseEnter={e => { if (!active) e.currentTarget.style.background = T.hover; }}
                onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}>
                {o.label}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function BulkMenuItemModal({ items, mods, storeKey, stores = [], currentStore = null, log, onClose }) {
  // Probe up to 8 items in parallel and merge all unique sizes — a single item
  // (e.g. a catering sauce) may only have one size, so we need a broader sample.
  const [sizes, setSizes]     = React.useState([]);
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
          (r.value.SIZE || []).forEach(s => {
            if (!sizeMap.has(s.SIZEID)) sizeMap.set(s.SIZEID, s);
          });
        }
      });
      const merged = [...sizeMap.values()].sort((a, b) => (a.SORTID ?? 0) - (b.SORTID ?? 0));
      setSizes(merged);
      if (!merged.length) log('Bulk: no sizes found in sampled items', 'warn');
    }).finally(() => setSizesLoading(false));
  }, []); // eslint-disable-line

  // Rules: [{ id, sizeId, modId, enabled }]
  const [rules, setRules] = React.useState([]);

  function addRule() {
    if (!sizes.length || !mods.length) return;
    setRules(prev => [...prev, {
      id: Date.now(),
      sizeId: sizes[0].SIZEID,
      modId:  mods[0].ID,
      enabled: false,   // default: turn OFF
    }]);
  }
  function updateRule(id, field, val) {
    setRules(prev => prev.map(r => r.id === id ? { ...r, [field]: val } : r));
  }
  function removeRule(id) {
    setRules(prev => prev.filter(r => r.id !== id));
  }

  // Item selection
  const [itemSearch,    setItemSearch]    = React.useState('');
  const [selectedItems, setSelectedItems] = React.useState(new Set());

  const filteredItems = React.useMemo(() => {
    const q = itemSearch.toLowerCase();
    return q
      ? items.filter(it =>
          (it.Name || '').toLowerCase().includes(q) ||
          (it.Category || '').toLowerCase().includes(q) ||
          String(it.ItemNo || '').toLowerCase().includes(q))
      : items;
  }, [items, itemSearch]);

  function toggleItem(id) {
    setSelectedItems(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }
  function selectAll()   { setSelectedItems(new Set(filteredItems.map(it => it.ID))); }
  function deselectAll() { setSelectedItems(new Set()); }

  // ── Store selection ───────────────────────────────────────────────────────
  const [storeSearch,    setStoreSearch]    = React.useState('');
  const [selectedStores, setSelectedStores] = React.useState(
    () => currentStore ? new Set([currentStore.store_key]) : new Set()
  );

  const filteredStores = React.useMemo(() => {
    const q = storeSearch.toLowerCase();
    return q
      ? stores.filter(s =>
          (s.store_name || '').toLowerCase().includes(q) ||
          (s.city || '').toLowerCase().includes(q) ||
          String(s.pos_store_number || '').includes(storeSearch))
      : stores;
  }, [stores, storeSearch]);

  function toggleStore(key) {
    setSelectedStores(prev => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  // ── Execution state ───────────────────────────────────────────────────────
  const [executing,    setExecuting]    = React.useState(false);
  const [progress,     setProgress]     = React.useState(null);
  const [done,         setDone]         = React.useState(false);
  const [resultToast,  setResultToast]  = React.useState(null);

  async function execute() {
    if (!rules.length || !selectedItems.size || !selectedStores.size) return;

    // Names of selected items — used to match across stores
    const targetNames = new Set(items.filter(it => selectedItems.has(it.ID)).map(it => it.Name));

    const ruleSummary = rules.map(r => {
      const sName = sizes.find(s => s.SIZEID === r.sizeId)?.SNAM ?? r.sizeId;
      const mName = mods.find(m => m.ID === r.modId)?.PNAM || mods.find(m => m.ID === r.modId)?.Name || r.modId;
      return `${sName} ${mName} → ${r.enabled ? 'ON' : 'OFF'}`;
    }).join(', ');

    const targetStoreList = stores.filter(s => selectedStores.has(s.store_key));

    // Total = sum of matched items per store (estimate at items.size × stores for now, refine per store)
    setExecuting(true);
    setProgress({ done: 0, total: targetNames.size * targetStoreList.length, storeLabel: '', errors: [] });

    log(`Bulk change started — ${targetNames.size} item name${targetNames.size !== 1 ? 's' : ''} × ${targetStoreList.length} store${targetStoreList.length !== 1 ? 's' : ''} | Rules: ${ruleSummary}`, 'info');

    const succeeded = [];
    const failed    = [];

    for (const store of targetStoreList) {
      const sk = store.store_key;
      const storeName = store.store_name;
      setProgress(p => ({ ...p, storeLabel: storeName }));

      // Fetch this store's item list to resolve IDs by name
      let storeItems = [];
      try {
        storeItems = await invoke('pos_list_menu_items', { storeKey: sk });
        if (!Array.isArray(storeItems)) storeItems = [];
      } catch (e) {
        log(`Bulk ✗ ${storeName}: could not load item list — ${e}`, 'error');
        // Count all targets as failed for this store
        targetNames.forEach(n => failed.push({ store: storeName, name: n, msg: 'Item list unavailable' }));
        setProgress(p => ({ ...p, done: p.done + targetNames.size }));
        continue;
      }

      // Match by name
      const matched = storeItems.filter(it => targetNames.has(it.Name));
      const unmatched = [...targetNames].filter(n => !matched.some(it => it.Name === n));
      unmatched.forEach(n => {
        failed.push({ store: storeName, name: n, msg: 'Item not found in this store' });
        setProgress(p => ({ ...p, done: p.done + 1 }));
      });

      for (const item of matched) {
        try {
          const avail   = await invoke('pos_get_item_availability', { storeKey: sk, iid: Number(item.ID) });
          const payload = applyRulesToAvail(avail, rules);
          const result  = await invoke('pos_save_item_availability', { storeKey: sk, payload });
          if (!result.success) throw new Error(result.message || 'Save failed');
          succeeded.push({ store: storeName, name: item.Name });
          setProgress(p => ({ ...p, done: p.done + 1 }));
        } catch (e) {
          const msg = String(e);
          failed.push({ store: storeName, name: item.Name, msg });
          setProgress(p => ({ ...p, done: p.done + 1, errors: [...p.errors, { store: storeName, name: item.Name, msg }] }));
        }
      }

      // Log per-store summary
      const storeOk   = succeeded.filter(s => s.store === storeName);
      const storeFail = failed.filter(s => s.store === storeName);
      if (storeOk.length)   log(`Bulk [${storeName}] ✓ (${storeOk.length}): ${storeOk.map(s => s.name).join(', ')}`, 'success');
      if (storeFail.length) storeFail.forEach(f => log(`Bulk [${storeName}] ✗ ${f.name}: ${f.msg}`, 'error'));
    }

    log(
      `Bulk complete — ${succeeded.length} succeeded, ${failed.length} failed across ${targetStoreList.length} store${targetStoreList.length !== 1 ? 's' : ''}`,
      failed.length > 0 ? 'warn' : 'success'
    );

    setExecuting(false);
    setDone(true);
    setRules([]);
    setSelectedItems(new Set());
    setResultToast({ succeeded, failed, ruleSummary });
  }

  // ── Derived labels ────────────────────────────────────────────────────────

  const sizeMap = Object.fromEntries(sizes.map(s => [s.SIZEID, s.SNAM]));
  const modMap  = Object.fromEntries(mods.map(m => [m.ID, m.PNAM || m.Name || '—']));

  const canExecute = rules.length > 0 && selectedItems.size > 0 && selectedStores.size > 0 && !executing;

  function selectAllStores()   { setSelectedStores(new Set(filteredStores.map(s => s.store_key))); }
  function deselectAllStores() { setSelectedStores(new Set()); }

  // ── Styles ────────────────────────────────────────────────────────────────

  const HDR = {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '14px 20px', borderBottom: SM_BORDER, flexShrink: 0,
    background: T.card2,
  };
  const SECTION_HDR = {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '9px 16px', background: T.card2, borderBottom: SM_BORDER,
    color: T.text, fontWeight: 700, fontSize: '0.85rem',
  };
  const TD = { padding: '7px 10px', fontSize: '0.81rem', verticalAlign: 'middle', borderBottom: SM_BORDER };

  return (
    <div style={IA_OVERLAY} onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div style={{
        position: 'relative',
        background: T.card, border: SM_BORDER, borderRadius: '14px',
        width: 'min(97vw, 1000px)', maxHeight: '90vh',
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
      }}>
        {/* Header */}
        <div style={HDR}>
          <div>
            <div style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>Bulk Menu Item Change</div>
            <div style={{ color: T.muted, fontSize: '0.75rem', marginTop: '2px' }}>
              Define rules, select items, then execute — only matching size+modifier combinations are changed
            </div>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: T.muted, fontSize: '1.2rem', cursor: 'pointer', lineHeight: 1 }}>✕</button>
        </div>

        {/* Body: two-column layout */}
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0 }}>

          {/* LEFT — Rule builder */}
          <div style={{ width: '340px', flexShrink: 0, borderRight: SM_BORDER, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={SECTION_HDR}>
              <span>Rules</span>
              <button onClick={addRule} disabled={sizesLoading || !sizes.length || !mods.length}
                {...HOVER_BTN} style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding: '4px 12px', fontSize: '0.75rem' }}>
                + Add Rule
              </button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '12px' }}>
              {sizesLoading && (
                <div style={{ color: T.muted, fontSize: '0.82rem', textAlign: 'center', padding: '24px' }}>Loading sizes…</div>
              )}

              {!sizesLoading && rules.length === 0 && (
                <div style={{ color: T.muted, fontSize: '0.82rem', textAlign: 'center', padding: '32px 16px', lineHeight: 1.6 }}>
                  No rules yet.<br />
                  <span style={{ fontSize: '0.75rem' }}>Click "Add Rule" to define a size + modifier change.</span>
                </div>
              )}

              {rules.map((rule, i) => {
                const sizeName = sizeMap[rule.sizeId] || '?';
                const modName  = modMap[rule.modId]   || '?';
                return (
                  <div key={rule.id} style={{
                    background: T.card2, border: SM_BORDER, borderRadius: '10px',
                    padding: '10px 12px', marginBottom: '8px',
                  }}>
                    {/* Rule number label */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                      <span style={{ color: T.muted, fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                        Rule {i + 1}
                      </span>
                      <button onClick={() => removeRule(rule.id)}
                        style={{ background: 'none', border: 'none', color: T.muted, cursor: 'pointer', fontSize: '0.9rem', lineHeight: 1, padding: '0 2px' }}
                        onMouseEnter={e => e.currentTarget.style.color = T.rose}
                        onMouseLeave={e => e.currentTarget.style.color = T.muted}>✕</button>
                    </div>

                    {/* Size picker */}
                    <div style={{ marginBottom: '6px' }}>
                      <label style={{ color: T.muted, fontSize: '0.7rem', display: 'block', marginBottom: '3px' }}>Size</label>
                      <StyledSelect
                        value={rule.sizeId}
                        onChange={val => updateRule(rule.id, 'sizeId', val)}
                        options={sizes.map(s => ({ value: s.SIZEID, label: s.SNAM }))} />
                    </div>

                    {/* Modifier picker */}
                    <div style={{ marginBottom: '8px' }}>
                      <label style={{ color: T.muted, fontSize: '0.7rem', display: 'block', marginBottom: '3px' }}>Modifier</label>
                      <StyledSelect
                        value={rule.modId}
                        onChange={val => updateRule(rule.id, 'modId', val)}
                        options={mods.map(m => ({ value: m.ID, label: m.PNAM || m.Name }))} />
                    </div>

                    {/* On / Off toggle */}
                    <div style={{ display: 'flex', gap: '6px' }}>
                      {[{ label: 'Turn OFF', val: false, activeColor: T.rose, activeBg: T.roseSubtle, activeBorder: T.roseBorder },
                        { label: 'Turn ON',  val: true,  activeColor: T.green, activeBg: T.greenSubtle, activeBorder: 'rgba(61,207,142,0.3)' }
                      ].map(({ label, val, activeColor, activeBg, activeBorder }) => {
                        const active = rule.enabled === val;
                        return (
                          <button key={label} onClick={() => updateRule(rule.id, 'enabled', val)}
                            style={{
                              flex: 1, padding: '5px 0', borderRadius: '7px', fontSize: '0.75rem', fontWeight: 600,
                              cursor: 'pointer',
                              border: active ? `1px solid ${activeBorder}` : SM_BORDER,
                              background: active ? activeBg : 'transparent',
                              color: active ? activeColor : T.muted,
                              transition: 'all 0.15s',
                            }}>
                            {label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Summary pill */}
                    <div style={{ marginTop: '8px', padding: '4px 8px', background: T.surface, borderRadius: '6px', fontSize: '0.72rem', color: T.muted }}>
                      <span style={{ color: T.navyHi }}>{sizeName}</span>
                      <span style={{ margin: '0 4px' }}>+</span>
                      <span style={{ color: T.navyHi }}>{modName}</span>
                      <span style={{ margin: '0 4px' }}>→</span>
                      <span style={{ color: rule.enabled ? T.green : T.rose, fontWeight: 600 }}>
                        {rule.enabled ? 'ON' : 'OFF'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* RIGHT — Items (top) + Stores (bottom) */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0 }}>

            {/* ── Items ── */}
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderBottom: SM_BORDER }}>
              <div style={SECTION_HDR}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span>Items</span>
                  <span style={{ color: T.muted, fontWeight: 400, fontSize: '0.75rem' }}>
                    {selectedItems.size} selected
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <div style={{ position: 'relative' }}>
                    <input value={itemSearch} onChange={e => setItemSearch(e.target.value)}
                      placeholder="Search…"
                      style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '5px 26px 5px 10px', fontSize: '0.82rem', outline: 'none', width: '160px' }}
                      onFocus={e => (e.target.style.borderColor = T.borderHi)}
                      onBlur={e  => (e.target.style.borderColor = '')} />
                    {itemSearch && (
                      <span onClick={() => setItemSearch('')}
                        style={{ position: 'absolute', right: '7px', top: '50%', transform: 'translateY(-50%)', color: T.muted, cursor: 'pointer', fontSize: '0.8rem', lineHeight: 1 }}>✕</span>
                    )}
                  </div>
                  <button onClick={selectAll} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER, padding: '4px 10px', fontSize: '0.72rem' }}>
                    All
                  </button>
                  <button onClick={deselectAll} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER, padding: '4px 10px', fontSize: '0.72rem' }}>
                    None
                  </button>
                </div>
              </div>

              <div style={{ flex: 1, overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.81rem' }}>
                  <thead>
                    <tr>
                      <th style={{ background: T.card2, padding: '7px 10px', borderBottom: SM_BORDER, width: '36px' }}>
                        <input type="checkbox" style={OA_CHK}
                          checked={filteredItems.length > 0 && filteredItems.every(it => selectedItems.has(it.ID))}
                          onChange={e => e.target.checked ? selectAll() : deselectAll()} />
                      </th>
                      {[['ID','60px'], ['Item No','80px'], ['Name',''], ['Category','130px']].map(([lbl, w]) => (
                        <th key={lbl} style={{ background: T.card2, color: T.navyHi, fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700, padding: '7px 10px', borderBottom: SM_BORDER, textAlign: 'left', width: w || undefined, whiteSpace: 'nowrap' }}>
                          {lbl}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.map((it, idx) => {
                      const sel = selectedItems.has(it.ID);
                      return (
                        <tr key={it.ID}
                          onClick={() => toggleItem(it.ID)}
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
                        </tr>
                      );
                    })}
                    {filteredItems.length === 0 && (
                      <tr><td colSpan={5} style={{ ...TD, textAlign: 'center', color: T.muted, padding: '24px' }}>No items match.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* ── Stores ── */}
            <div style={{ flexShrink: 0, maxHeight: '220px', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div style={SECTION_HDR}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span>Target Stores</span>
                  <span style={{ color: T.muted, fontWeight: 400, fontSize: '0.75rem' }}>
                    {selectedStores.size} selected
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <div style={{ position: 'relative' }}>
                    <input value={storeSearch} onChange={e => setStoreSearch(e.target.value)}
                      placeholder="Search stores…"
                      style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '7px', color: T.text, padding: '5px 26px 5px 10px', fontSize: '0.82rem', outline: 'none', width: '160px' }}
                      onFocus={e => (e.target.style.borderColor = T.borderHi)}
                      onBlur={e  => (e.target.style.borderColor = '')} />
                    {storeSearch && (
                      <span onClick={() => setStoreSearch('')}
                        style={{ position: 'absolute', right: '7px', top: '50%', transform: 'translateY(-50%)', color: T.muted, cursor: 'pointer', fontSize: '0.8rem', lineHeight: 1 }}>✕</span>
                    )}
                  </div>
                  <button onClick={selectAllStores} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER, padding: '4px 10px', fontSize: '0.72rem' }}>
                    All
                  </button>
                  <button onClick={deselectAllStores} {...HOVER_BTN}
                    style={{ ...SM_BTN, background: T.card2, color: T.muted, border: SM_BORDER, padding: '4px 10px', fontSize: '0.72rem' }}>
                    None
                  </button>
                </div>
              </div>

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
                      const sel = selectedStores.has(s.store_key);
                      const isCurrent = currentStore && s.store_key === currentStore.store_key;
                      return (
                        <tr key={s.store_key}
                          onClick={() => toggleStore(s.store_key)}
                          style={{ cursor: 'pointer', background: sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover, borderBottom: SM_BORDER, transition: 'background 0.1s' }}
                          onMouseEnter={e => { if (!sel) e.currentTarget.style.background = T.hoverMed; }}
                          onMouseLeave={e => { e.currentTarget.style.background = sel ? T.glow : idx % 2 === 0 ? 'transparent' : T.hover; }}>
                          <td style={{ ...TD, textAlign: 'center' }}>
                            <input type="checkbox" style={OA_CHK} checked={sel} onChange={() => toggleStore(s.store_key)} onClick={e => e.stopPropagation()} />
                          </td>
                          <td style={{ ...TD, color: T.text, fontWeight: sel ? 600 : 400 }}>
                            {s.store_name}
                            {isCurrent && (
                              <span style={{ marginLeft: '6px', fontSize: '0.65rem', color: T.accent, fontWeight: 600 }}>current</span>
                            )}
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
          <div style={{
            position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(8,14,24,0.75)', borderRadius: '14px', zIndex: 10,
          }}>
            <div style={{
              background: T.card2, border: `1px solid ${resultToast.failed.length ? T.roseBorder : T.borderHi}`,
              borderRadius: '14px', padding: '28px 32px', minWidth: '320px', maxWidth: '480px',
              boxShadow: `0 20px 60px rgba(0,0,0,0.8)`,
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', textAlign: 'center',
            }}>
              {/* Icon */}
              <div style={{
                width: '48px', height: '48px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.4rem',
                background: resultToast.failed.length ? T.roseSubtle : T.greenSubtle,
                border: `1px solid ${resultToast.failed.length ? T.roseBorder : 'rgba(61,207,142,0.3)'}`,
              }}>
                {resultToast.failed.length ? '⚠' : '✓'}
              </div>

              {/* Heading */}
              <div style={{ color: T.text, fontWeight: 700, fontSize: '1rem' }}>
                {resultToast.failed.length === 0 ? 'All changes applied' : 'Completed with errors'}
              </div>

              {/* Rules applied */}
              <div style={{ color: T.muted, fontSize: '0.75rem', lineHeight: 1.5 }}>
                {resultToast.ruleSummary}
              </div>

              {/* Counts */}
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

              {/* Failed item list */}
              {resultToast.failed.length > 0 && (
                <div style={{ width: '100%', maxHeight: '80px', overflowY: 'auto', background: T.surface, borderRadius: '8px', padding: '6px 10px', textAlign: 'left' }}>
                  {resultToast.failed.map((f, i) => (
                    <div key={i} style={{ color: T.rose, fontSize: '0.72rem', padding: '2px 0' }}>✗ {f.name}: {f.msg}</div>
                  ))}
                </div>
              )}

              {/* Actions */}
              <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
                <button onClick={() => setResultToast(null)}
                  {...HOVER_BTN} style={{ ...SM_BTN, background: T.card, color: T.muted, border: SM_BORDER, padding: '7px 20px' }}>
                  Run Another
                </button>
                <button onClick={onClose}
                  {...HOVER_BTN} style={{ ...SM_BTN, background: T.accent, color: '#05181A', padding: '7px 24px' }}>
                  Done
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Progress bar (during / after execution) */}
        {progress && (
          <div style={{ padding: '10px 20px', borderTop: SM_BORDER, background: T.surface, flexShrink: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: T.muted, marginBottom: '5px' }}>
              <span>{done ? 'Complete' : 'Processing…'} {progress.done} / {progress.total}</span>
              {progress.errors.length > 0 && (
                <span style={{ color: T.rose }}>{progress.errors.length} error{progress.errors.length > 1 ? 's' : ''}</span>
              )}
            </div>
            <div style={{ height: '5px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
              <div style={{
                height: '100%', borderRadius: '999px', transition: 'width 0.3s ease',
                background: progress.errors.length ? `linear-gradient(90deg, ${T.accent}, ${T.amber})` : `linear-gradient(90deg, ${T.accent}, ${T.soft})`,
                width: `${Math.round((progress.done / progress.total) * 100)}%`,
              }} />
            </div>
            {progress.errors.length > 0 && (
              <div style={{ marginTop: '6px', maxHeight: '60px', overflowY: 'auto' }}>
                {progress.errors.map((e, i) => (
                  <div key={i} style={{ color: T.rose, fontSize: '0.72rem' }}>{e.name}: {e.msg}</div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 20px', borderTop: SM_BORDER, flexShrink: 0 }}>
          <div style={{ fontSize: '0.75rem', color: T.muted }}>
            {rules.length > 0 && selectedItems.size > 0 && selectedStores.size > 0
              ? <span>
                  <span style={{ color: T.text }}>{rules.length}</span> rule{rules.length > 1 ? 's' : ''}{' '}
                  · <span style={{ color: T.text }}>{selectedItems.size}</span> item{selectedItems.size > 1 ? 's' : ''}{' '}
                  · <span style={{ color: T.text }}>{selectedStores.size}</span> store{selectedStores.size > 1 ? 's' : ''}
                </span>
              : 'Add rules, select items and stores to continue'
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
                    {executing ? 'Running…' : `Apply to ${selectedItems.size || '—'} Item${selectedItems.size !== 1 ? 's' : ''}${selectedStores.size > 1 ? ` × ${selectedStores.size} Stores` : ''}`}
                  </button>
                </>
            }
          </div>
        </div>
      </div>
    </div>
  );
}
