import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Card } from './Card';
import { CardHeader } from './Card';
import { T } from '../constants/theme';

const IVR_CATS = [
  { key: 'generic',    label: 'Generic' },
  { key: 'afterhours', label: 'After Hours' },
  { key: 'holiday',    label: 'Holiday' },
  { key: 'holiday2',   label: 'Holiday 2' },
];

const KEY_LABELS = ['0','1','2','3','4','5','6','7','8','9','*','#'];

const DEST_TYPES = [
  { value: '',       label: 'None' },
  { value: 'aa',     label: 'IVR' },
  { value: 'aatree', label: 'IVR Tree' },
  { value: 'rg',     label: 'Ring Group' },
  { value: 'qu',     label: 'Queue' },
  { value: 'ex',     label: 'Extension' },
  { value: 'cf',     label: 'Conference' },
  { value: 'vm',     label: 'Voicemail' },
  { value: 'dy',     label: 'Deny' },
];

const AATYPE_LABELS = { '0': 'Standard', '1': 'Multi-digit', '2': 'PIN-based' };

export function SnetIvrView({ ivrs = [], ivrsLoading = false, addLog, storeFilter = null }) {
  const [category, setCategory]         = useState(storeFilter ? 'afterhours' : 'generic');
  const [search, setSearch]             = useState('');
  const [dropOpen, setDropOpen]         = useState(false);
  const [selectedIvr, setSelectedIvr]   = useState(null);
  const dropRef                         = useRef(null);

  const [config, setConfig]             = useState(null);
  const [configLoading, setConfigLoading] = useState(false);
  const [configError, setConfigError]   = useState(null);

  const [editSlots, setEditSlots]       = useState([]);
  const [saving, setSaving]             = useState(false);
  const [saveStatus, setSaveStatus]     = useState(null);

  const input = {
    background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '7px',
    color: T.text, padding: '7px 10px', fontSize: '0.82rem', outline: 'none', width: '100%',
    boxSizing: 'border-box', colorScheme: 'dark',
  };
  const label = { fontSize: '0.78rem', color: T.muted, marginBottom: '4px', margin: 0 };
  const accentBtn = {
    padding: '7px 15px', borderRadius: '7px', background: T.glow,
    border: `0.5px solid ${T.accent}`, color: T.accent, fontWeight: 600,
    fontSize: '0.8rem', cursor: 'pointer',
    transition: 'filter 0.15s',
  };
  const ghostBtn = {
    padding: '7px 15px', borderRadius: '7px', background: T.roseSubtle,
    border: `0.5px solid ${T.roseBorder}`, color: T.rose, fontWeight: 500,
    fontSize: '0.8rem', cursor: 'pointer',
    transition: 'filter 0.15s',
  };

  useEffect(() => {
    const handler = (e) => {
      if (dropRef.current && !dropRef.current.contains(e.target)) setDropOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const filteredIvrs = ivrs.filter(ivr => {
    if (ivr.category !== category) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!ivr.code.includes(q) && !ivr.name.toLowerCase().includes(q)) return false;
    }
    // When scoped to a store, non-generic categories show only that store's IVRs.
    if (storeFilter && category !== 'generic') {
      const { newNum, oldNum } = storeFilter;
      const nameMatch = (newNum && ivr.name.includes(newNum)) || (oldNum && ivr.name.includes(oldNum));
      if (!nameMatch) return false;
    }
    return true;
  });

  const loadConfig = async (ivr) => {
    if (!ivr?.id) return;
    setConfigLoading(true); setConfigError(null); setConfig(null); setEditSlots([]); setSaveStatus(null);
    try {
      const c = await invoke('snet_get_ivr', { ivrId: ivr.id });
      setConfig(c);
      setEditSlots(c.char_slots.map(s => ({ ...s })));
    } catch (e) {
      setConfigError(String(e));
      addLog?.(`IVR load failed: ${e}`, 'error');
    } finally {
      setConfigLoading(false);
    }
  };

  const selectIvr = (ivr) => {
    setSelectedIvr(ivr);
    setSearch(ivr.code);
    setDropOpen(false);
    setConfig(null);
    setEditSlots([]);
    setSaveStatus(null);
  };

  const updateSlot = (index, field, value) => {
    setEditSlots(prev => prev.map(s =>
      s.index === index ? { ...s, [field]: value, ...(field === 'dest_type' ? { value: '' } : {}) } : s
    ));
  };

  const saveConfig = async () => {
    if (!config || !selectedIvr) return;
    setSaving(true); setSaveStatus(null);
    try {
      const r = await invoke('snet_save_ivr', {
        ivrId:     config.id,
        name:      config.name,
        number:    config.number,
        aasound:   config.aasound,
        aatype:    config.aatype,
        charSlots: editSlots,
      });
      setSaveStatus({ success: r.success, message: r.message });
      addLog?.(r.success ? `IVR ${config.number} saved` : `IVR save failed: ${r.message}`, r.success ? 'success' : 'error');
    } catch (e) {
      setSaveStatus({ success: false, message: String(e) });
      addLog?.(`IVR save error: ${e}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>

      {/* IVR selector */}
      <Card>
        <CardHeader title="Select IVR" subtitle="Browse and load an IVR to view or edit its key routing" />
        <div ref={dropRef} style={{ position: 'relative' }}>
          {/* Category tabs */}
          <div style={{ display: 'flex', gap: '2px', marginBottom: '8px' }}>
            {IVR_CATS.map(cat => (
              <button
                key={cat.key}
                type="button"
                onClick={() => { setCategory(cat.key); setSearch(''); }}
                style={{
                  padding: '5px 12px', border: 'none', borderRadius: '6px',
                  cursor: 'pointer', fontSize: '0.75rem',
                  fontWeight: category === cat.key ? 700 : 400,
                  color: category === cat.key ? T.accent : T.muted,
                  background: category === cat.key ? T.glow : T.card2,
                  transition: 'background 0.1s',
                }}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <input
              style={{ ...input, flex: 1 }}
              type="text"
              value={search}
              placeholder="Search code or name…"
              onChange={e => { setSearch(e.target.value); setDropOpen(true); }}
              onFocus={() => setDropOpen(true)}
              onKeyDown={e => {
                if (e.key === 'Enter' && filteredIvrs.length > 0) selectIvr(filteredIvrs[0]);
                if (e.key === 'Escape') setDropOpen(false);
              }}
            />
            <button
              style={{ ...accentBtn, flexShrink: 0, opacity: (!selectedIvr?.id || configLoading) ? 0.5 : 1 }}
              onClick={() => loadConfig(selectedIvr)}
              disabled={!selectedIvr?.id || configLoading}
            >
              {configLoading ? 'Loading…' : 'Load'}
            </button>
          </div>

          {selectedIvr && !selectedIvr.id && (
            <span style={{ fontSize: '0.75rem', color: T.amber, marginTop: '4px', display: 'block' }}>
              Internal ID not resolved for this IVR — cannot load config
            </span>
          )}

          {dropOpen && filteredIvrs.length > 0 && (
            <div style={{
              position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 200,
              background: T.surface, border: `1px solid ${T.borderHi}`, borderRadius: '8px',
              maxHeight: '240px', overflowY: 'auto', boxShadow: '0 8px 28px rgba(0,0,0,0.7)',
            }}>
              {ivrsLoading && (
                <div style={{ padding: '10px 12px', fontSize: '0.8rem', color: T.muted }}>Loading IVRs…</div>
              )}
              {filteredIvrs.slice(0, 80).map(ivr => (
                <div
                  key={ivr.code}
                  onMouseDown={e => { e.preventDefault(); selectIvr(ivr); }}
                  style={{
                    padding: '7px 12px', cursor: 'pointer', fontSize: '0.82rem',
                    borderBottom: `0.5px solid ${T.border}`,
                    display: 'flex', gap: '8px', alignItems: 'baseline',
                  }}
                  onMouseEnter={e => { e.currentTarget.style.background = T.hover; }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
                >
                  <span style={{ fontWeight: 600, color: T.text, flexShrink: 0 }}>{ivr.code}</span>
                  <span style={{ color: T.muted, fontSize: '0.78rem' }}>{ivr.name}</span>
                  {!ivr.id && <span style={{ color: T.dim, fontSize: '0.72rem', marginLeft: 'auto' }}>no id</span>}
                </div>
              ))}
            </div>
          )}
        </div>
        {configError && (
          <div style={{ marginTop: '8px', color: T.rose, fontSize: '0.8rem', background: T.roseSubtle, borderRadius: '7px', padding: '8px 12px', border: `0.5px solid ${T.roseBorder}` }}>
            {configError}
          </div>
        )}
      </Card>

      {/* IVR config editor */}
      {config && (
        <Card>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
            <div>
              <div style={{ fontWeight: 700, color: T.text, fontSize: '0.95rem' }}>{config.name}</div>
              <div style={{ display: 'flex', gap: '12px', marginTop: '4px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.75rem', color: T.muted }}>Number: <span style={{ color: T.text }}>{config.number}</span></span>
                <span style={{ fontSize: '0.75rem', color: T.muted }}>Type: <span style={{ color: T.text }}>{AATYPE_LABELS[config.aatype] ?? config.aatype}</span></span>
                {config.aasound && (
                  <span style={{ fontSize: '0.75rem', color: T.muted }}>Greeting: <span style={{ color: T.dim }}>{config.aasound}</span></span>
                )}
              </div>
            </div>
            <button
              style={{ ...accentBtn, opacity: saving ? 0.5 : 1 }}
              onClick={saveConfig}
              disabled={saving}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>

          {saveStatus && (
            <div style={{ marginBottom: '12px', fontSize: '0.78rem', color: saveStatus.success ? T.green : T.rose }}>
              {saveStatus.message}
            </div>
          )}

          {/* Key slot table */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '32px 1fr 1fr', gap: '6px', padding: '0 2px', marginBottom: '2px' }}>
              <span style={{ ...label, textAlign: 'center' }}>Key</span>
              <span style={label}>Type</span>
              <span style={label}>Value</span>
            </div>
            {editSlots.map(slot => (
              <div
                key={slot.index}
                style={{
                  display: 'grid', gridTemplateColumns: '32px 1fr 1fr', gap: '6px', alignItems: 'center',
                  padding: '6px 8px', borderRadius: '6px',
                  background: slot.dest_type ? T.card2 : 'transparent',
                  border: `0.5px solid ${slot.dest_type ? T.border : 'transparent'}`,
                }}
              >
                <span style={{
                  textAlign: 'center', fontWeight: 700, fontSize: '0.82rem',
                  color: slot.dest_type ? T.accent : T.dim,
                  background: slot.dest_type ? T.glow : T.card,
                  borderRadius: '5px', padding: '2px 0',
                }}>
                  {KEY_LABELS[slot.index]}
                </span>
                <select
                  value={slot.dest_type}
                  onChange={e => updateSlot(slot.index, 'dest_type', e.target.value)}
                  style={{
                    ...input, padding: '5px 8px', width: '100%',
                    appearance: 'none', cursor: 'pointer',
                  }}
                >
                  {DEST_TYPES.map(dt => (
                    <option key={dt.value} value={dt.value}>{dt.label}</option>
                  ))}
                </select>
                <input
                  style={{ ...input, padding: '5px 8px', opacity: slot.dest_type && slot.dest_type !== 'dy' ? 1 : 0.4 }}
                  type="text"
                  value={slot.value}
                  disabled={!slot.dest_type || slot.dest_type === 'dy'}
                  onChange={e => updateSlot(slot.index, 'value', e.target.value)}
                  placeholder={slot.dest_type === 'aa' ? 'IVR number' : slot.dest_type === 'rg' ? 'Ring Group id' : ''}
                />
              </div>
            ))}
          </div>

          <div style={{ marginTop: '12px', display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button
              style={{ ...accentBtn, opacity: saving ? 0.5 : 1 }}
              onClick={saveConfig}
              disabled={saving}
            >
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
            <button
              style={{ ...ghostBtn }}
              onClick={() => { setEditSlots(config.char_slots.map(s => ({ ...s }))); setSaveStatus(null); }}
            >
              Reset
            </button>
          </div>
        </Card>
      )}
    </div>
  );
}
