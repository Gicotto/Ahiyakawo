import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { SM_BORDER, SM_BTN, HOVER_BTN } from '../constants/storeManagerStyles';
import { T } from '../constants/theme';
import { ItemAvailModal } from './ItemAvailModal';
import { ModifierAvailModal } from './ModifierAvailModal';
import { BulkMenuItemModal } from './BulkMenuItemModal';
import { BulkAvailModal } from './BulkAvailModal';

// ── Shared table primitives ───────────────────────────────────────────────────

const TH_BASE = {
  background: T.card2, color: T.navyHi, fontSize: '0.68rem',
  textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700,
  padding: '8px 12px', whiteSpace: 'nowrap', userSelect: 'none',
  cursor: 'pointer', borderBottom: SM_BORDER,
};

function SortIcon({ dir }) {
  return (
    <span style={{ marginLeft: '4px', opacity: 0.7, fontSize: '0.6rem' }}>
      {dir === 'asc' ? '▲' : '▼'}
    </span>
  );
}

function SortTh({ label, col, sortKey, sortDir, onSort, style = {} }) {
  const active = sortKey === col;
  return (
    <th onClick={() => onSort(col)}
      style={{ ...TH_BASE, color: active ? T.accent : T.navyHi, ...style }}>
      {label}{active && <SortIcon dir={sortDir} />}
    </th>
  );
}

function ActiveBadge({ value }) {
  const on = value === 1 || value === true;
  return (
    <span style={{
      display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%',
      background: on ? T.green : T.dim,
      boxShadow: on ? `0 0 6px ${T.green}` : 'none',
    }} title={on ? 'Active' : 'Inactive'} />
  );
}

function SearchBar({ value, onChange, placeholder }) {
  return (
    <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: '360px' }}>
      <input
        value={value} onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        style={{
          width: '100%', background: T.card2, border: SM_BORDER, borderRadius: '8px',
          color: T.text, padding: '6px 10px 6px 30px', fontSize: '0.82rem',
          outline: 'none', boxSizing: 'border-box',
        }}
        onFocus={e => (e.target.style.borderColor = T.borderHi)}
        onBlur={e  => (e.target.style.borderColor = '')}
      />
      <span style={{ position: 'absolute', left: '9px', top: '50%', transform: 'translateY(-50%)', color: T.muted, fontSize: '0.75rem', pointerEvents: 'none' }}>⌕</span>
      {value && (
        <span onClick={() => onChange('')}
          style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', color: T.muted, cursor: 'pointer', fontSize: '0.85rem', lineHeight: 1 }}>✕</span>
      )}
    </div>
  );
}

function useSortFilter(rows, defaultKey) {
  const [q, setQ]         = React.useState('');
  const [sortKey, setSortKey] = React.useState(defaultKey);
  const [sortDir, setSortDir] = React.useState('asc');

  function onSort(col) {
    if (sortKey === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(col); setSortDir('asc'); }
  }

  const filtered = React.useMemo(() => {
    if (!rows.length) return [];
    const lq = q.toLowerCase();
    const base = q
      ? rows.filter(r => Object.values(r).some(v => String(v ?? '').toLowerCase().includes(lq)))
      : rows;
    return [...base].sort((a, b) => {
      const av = a[sortKey] ?? '', bv = b[sortKey] ?? '';
      const cmp = typeof av === 'number' && typeof bv === 'number'
        ? av - bv
        : String(av).localeCompare(String(bv), undefined, { numeric: true });
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [rows, q, sortKey, sortDir]);

  return { q, setQ, sortKey, sortDir, onSort, filtered };
}

// ── Main component ────────────────────────────────────────────────────────────

export function ItemsAvailTab({ storeKey, stores = [], currentStore = null, log, saving, onSaveItem, onSaveMod }) {
  const [items, setItems]               = React.useState([]);
  const [mods, setMods]                 = React.useState([]);
  const [loading, setLoading]           = React.useState(false);
  const [itemModal, setItemModal]       = React.useState(null);
  const [modModal, setModModal]         = React.useState(null);
  const [modalLoading, setModalLoading] = React.useState(false);
  const [bulkOpen,      setBulkOpen]      = React.useState(false);
  const [bulkAvailOpen, setBulkAvailOpen] = React.useState(false);
  const [bulkAvailType, setBulkAvailType] = React.useState('items');

  function openBulkAvail(type) { setBulkAvailType(type); setBulkAvailOpen(true); }

  React.useEffect(() => {
    if (!storeKey) return;
    setLoading(true);
    Promise.all([
      invoke('pos_list_menu_items', { storeKey }),
      invoke('pos_list_modifiers',  { storeKey }),
    ]).then(([itms, mdfs]) => {
      setItems(Array.isArray(itms) ? itms : []);
      setMods(Array.isArray(mdfs) ? mdfs : []);
    }).catch(e => log(`✗ Load items/modifiers: ${e}`, 'error'))
      .finally(() => setLoading(false));
  }, [storeKey]); // eslint-disable-line

  async function openItemModal(item) {
    setModalLoading(true);
    try {
      const avail = await invoke('pos_get_item_availability', { storeKey, iid: Number(item.ID) });
      setItemModal({ item, avail });
    } catch (e) { log(`✗ Load item availability: ${e}`, 'error'); }
    setModalLoading(false);
  }

  async function openModModal(modifier) {
    setModalLoading(true);
    try {
      const avail = await invoke('pos_get_modifier_availability', { storeKey, mid: Number(modifier.ID) });
      setModModal({ modifier, avail });
    } catch (e) { log(`✗ Load modifier availability: ${e}`, 'error'); }
    setModalLoading(false);
  }

  const itemSF = useSortFilter(items, 'ID');
  const modSF  = useSortFilter(mods,  'ID');

  if (loading) return (
    <div style={{ color: T.muted, fontSize: '0.85rem', padding: '32px', textAlign: 'center' }}>
      Loading items &amp; modifiers…
    </div>
  );

  const ROW = (idx, clickable = true) => ({
    background: idx % 2 === 0 ? 'transparent' : T.hover,
    cursor: clickable ? 'pointer' : 'default',
    transition: 'background 0.1s',
    borderBottom: SM_BORDER,
  });

  const TD = { padding: '9px 12px', fontSize: '0.82rem', verticalAlign: 'middle' };
  const TD_MONO = { ...TD, fontFamily: 'monospace', color: T.amber, fontSize: '0.8rem' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '28px' }}>

      {/* ── Menu Items ─────────────────────────────────────── */}
      <div style={{ border: SM_BORDER, borderRadius: '12px', overflow: 'hidden' }}>
        {/* Section header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', background: T.card2, borderBottom: SM_BORDER, gap: '12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ color: T.text, fontWeight: 700, fontSize: '0.9rem' }}>Menu Items</span>
            <span style={{ color: T.muted, fontSize: '0.75rem' }}>({itemSF.filtered.length}{itemSF.q ? ` of ${items.length}` : ''})</span>
            {modalLoading && <span style={{ color: T.soft, fontSize: '0.75rem' }}>Loading…</span>}
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <SearchBar value={itemSF.q} onChange={itemSF.setQ} placeholder="Search items…" />
            <button onClick={() => setBulkOpen(true)} disabled={!items.length} {...HOVER_BTN}
              style={{ ...SM_BTN, background: T.amberSubtle, color: T.amber, border: `1px solid rgba(232,168,56,0.3)`, padding: '5px 12px', fontSize: '0.75rem', whiteSpace: 'nowrap' }}>
              Bulk Price Rules
            </button>
            <button onClick={() => openBulkAvail('items')} disabled={!items.length} {...HOVER_BTN}
              style={{ ...SM_BTN, background: T.glow, color: T.accent, border: `1px solid ${T.borderHi}`, padding: '5px 12px', fontSize: '0.75rem', whiteSpace: 'nowrap' }}>
              Bulk Toggle
            </button>
          </div>
        </div>

        <div style={{ overflowX: 'auto', maxHeight: '360px', overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
            <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
              <tr>
                <SortTh label="ID"          col="ID"          {...itemSF} style={{ width: '56px' }} />
                <SortTh label="Item No"     col="ItemNo"      {...itemSF} style={{ width: '90px' }} />
                <SortTh label="Name"        col="Name"        {...itemSF} />
                <SortTh label="Description" col="Description" {...itemSF} />
                <SortTh label="Category"    col="Category"    {...itemSF} style={{ width: '140px' }} />
                <SortTh label="Active"      col="Active"      {...itemSF} style={{ width: '64px', textAlign: 'center' }} />
              </tr>
            </thead>
            <tbody>
              {itemSF.filtered.length === 0
                ? <tr><td colSpan={6} style={{ ...TD, color: T.muted, textAlign: 'center', padding: '24px' }}>No items found.</td></tr>
                : itemSF.filtered.map((it, idx) => (
                  <tr key={it.ID} style={ROW(idx)}
                    onClick={() => openItemModal(it)}
                    onMouseEnter={e => e.currentTarget.style.background = T.hoverMed}
                    onMouseLeave={e => e.currentTarget.style.background = idx % 2 === 0 ? 'transparent' : T.hover}>
                    <td style={{ ...TD, color: T.muted, fontWeight: 600 }}>{it.ID}</td>
                    <td style={TD_MONO}>{it.ItemNo || '—'}</td>
                    <td style={{ ...TD, color: T.text, fontWeight: 600 }}>{it.Name}</td>
                    <td style={{ ...TD, color: T.muted, maxWidth: '320px' }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.Description || '—'}</div>
                    </td>
                    <td style={{ ...TD, color: T.navyHi }}>{it.Category || '—'}</td>
                    <td style={{ ...TD, textAlign: 'center' }}><ActiveBadge value={it.Active} /></td>
                  </tr>
                ))
              }
            </tbody>
          </table>
        </div>
      </div>

      {/* ── Modifiers ──────────────────────────────────────── */}
      <div style={{ border: SM_BORDER, borderRadius: '12px', overflow: 'hidden' }}>
        {/* Section header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', background: T.card2, borderBottom: SM_BORDER, gap: '12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ color: T.text, fontWeight: 700, fontSize: '0.9rem' }}>Modifiers</span>
            <span style={{ color: T.muted, fontSize: '0.75rem' }}>({modSF.filtered.length}{modSF.q ? ` of ${mods.length}` : ''})</span>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <SearchBar value={modSF.q} onChange={modSF.setQ} placeholder="Search modifiers…" />
            <button onClick={() => openBulkAvail('mods')} disabled={!mods.length} {...HOVER_BTN}
              style={{ ...SM_BTN, background: T.glow, color: T.accent, border: `1px solid ${T.borderHi}`, padding: '5px 12px', fontSize: '0.75rem', whiteSpace: 'nowrap' }}>
              Bulk Toggle
            </button>
          </div>
        </div>

        <div style={{ overflowX: 'auto', maxHeight: '360px', overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
            <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
              <tr>
                <SortTh label="ID"              col="ID"                 {...modSF} style={{ width: '56px' }} />
                <SortTh label="Modifier Code"   col="ModifierCode"       {...modSF} style={{ width: '110px' }} />
                <SortTh label="Name"            col="PNAM"               {...modSF} />
                <SortTh label="Description"     col="PDESC"              {...modSF} />
                <SortTh label="Active"          col="IsActive"           {...modSF} style={{ width: '64px', textAlign: 'center' }} />
                <SortTh label="POS Order"       col="POSSortingIndex"    {...modSF} style={{ width: '88px', textAlign: 'center' }} />
                <SortTh label="Online Order"    col="OnlineSortingIndex" {...modSF} style={{ width: '100px', textAlign: 'center' }} />
              </tr>
            </thead>
            <tbody>
              {modSF.filtered.length === 0
                ? <tr><td colSpan={7} style={{ ...TD, color: T.muted, textAlign: 'center', padding: '24px' }}>No modifiers found.</td></tr>
                : modSF.filtered.map((m, idx) => (
                  <tr key={m.ID} style={ROW(idx)}
                    onClick={() => openModModal(m)}
                    onMouseEnter={e => e.currentTarget.style.background = T.hoverMed}
                    onMouseLeave={e => e.currentTarget.style.background = idx % 2 === 0 ? 'transparent' : T.hover}>
                    <td style={{ ...TD, color: T.muted, fontWeight: 600 }}>{m.ID}</td>
                    <td style={TD_MONO}>{m.ModifierCode || '—'}</td>
                    <td style={{ ...TD, color: T.text, fontWeight: 600 }}>{m.PNAM || m.Name || '—'}</td>
                    <td style={{ ...TD, color: T.muted, maxWidth: '280px' }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.PDESC || '—'}</div>
                    </td>
                    <td style={{ ...TD, textAlign: 'center' }}><ActiveBadge value={m.IsActive} /></td>
                    <td style={{ ...TD, textAlign: 'center', color: T.navyHi }}>{m.POSSortingIndex ?? '—'}</td>
                    <td style={{ ...TD, textAlign: 'center', color: T.navyHi }}>{m.OnlineSortingIndex ?? '—'}</td>
                  </tr>
                ))
              }
            </tbody>
          </table>
        </div>
      </div>

      {itemModal && (
        <ItemAvailModal item={itemModal.item} avail={itemModal.avail} saving={saving}
          onClose={() => setItemModal(null)}
          onSave={payload => onSaveItem(payload, itemModal.item.Name, () => setItemModal(null))} />
      )}
      {modModal && (
        <ModifierAvailModal modifier={modModal.modifier} avail={modModal.avail} saving={saving}
          onClose={() => setModModal(null)}
          onSave={payload => onSaveMod(payload, modModal.modifier.PNAM || modModal.modifier.Name, () => setModModal(null))} />
      )}
      {bulkOpen && (
        <BulkMenuItemModal
          items={items} mods={mods}
          storeKey={storeKey} stores={stores} currentStore={currentStore} log={log}
          onClose={() => setBulkOpen(false)} />
      )}
      {bulkAvailOpen && (
        <BulkAvailModal
          items={items} mods={mods}
          storeKey={storeKey} stores={stores} currentStore={currentStore} log={log}
          defaultType={bulkAvailType}
          onClose={() => setBulkAvailOpen(false)} />
      )}
    </div>
  );
}
