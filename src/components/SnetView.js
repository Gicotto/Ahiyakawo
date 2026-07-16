import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Card } from './Card';
import { CardHeader } from './Card';
import { T } from '../constants/theme';
import { PauseDatePicker } from './PauseDatePicker';
import { SnetTimePicker } from './SnetTimePicker';
import { SnetIvrView } from './SnetIvrView';
import { SnetBulkPause } from './SnetBulkPause';
import { SnetActivePauses } from './SnetActivePauses';
import { SnetStoreRail } from './SnetStoreRail';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import { colorForKey } from '../constants/moduleColors';
import { ModuleHeader, EmptyState, Spinner, CountPill, useToast, Toast } from './ModuleKit';

const SUBVIEWS = [['store', 'Store'], ['bulk', 'Bulk Pause']];

const PBX_BASE = 'https://pbx.example.net/';
const extEditUrl = (id) => `${PBX_BASE}?app=pbxware&t=users&v=users:ext&id=${id}&server=1`;
const rgEditUrl  = (id) => `${PBX_BASE}?app=pbxware&t=enhanced_ring_groups&v=enhanced_ring_groups:edit&id=${id}&server=1`;

export function SnetView({ addLog, stores = {}, autoStore = null, embedded = false }) {
  const color = colorForKey('Snet');
  const [activeSubview, setActiveSubview] = useState('store');
  const [hoveredBtn, setHoveredBtn]       = useState(null);
  const [toast, showToast]                = useToast();
  const [credsReady, setCredsReady]       = useState(false);
  const [showCredModal, setShowCredModal] = useState(false);
  const [modalEmail, setModalEmail]       = useState('');
  const [modalPassword, setModalPassword] = useState('');
  const [modalError, setModalError]       = useState(null);
  const [modalSaving, setModalSaving]     = useState(false);

  const [storeInput, setStoreInput]       = useState('');
  const [storeDropOpen, setStoreDropOpen] = useState(false);
  const [selectedStore, setSelectedStore] = useState(null); // { newNum, oldNum, name }
  const storeDropRef                      = useRef(null);
  const [dids, setDids]                   = useState(null);
  const [didLoading, setDidLoading]       = useState(false);
  const [didError, setDidError]           = useState(null);
  const [selectedDid, setSelectedDid]     = useState(null);

  const [opStatus, setOpStatus]           = useState(null);
  const [opLoading, setOpLoading]         = useState(false);
  const [removingDesc, setRemovingDesc]   = useState(null); // desc currently being removed

  const [ivrs, setIvrs]                   = useState([]);
  const [ivrsLoading, setIvrsLoading]     = useState(false);
  const [ivrCategory, setIvrCategory]     = useState('generic');
  const [ivrSearch, setIvrSearch]         = useState('');
  const [ivrDropOpen, setIvrDropOpen]     = useState(false);
  const ivrDropRef                        = useRef(null);

  const [pauseDesc, setPauseDesc]         = useState('');
  const [pauseDateFrom, setPauseDateFrom] = useState('');
  const [pauseDateTo, setPauseDateTo]     = useState('');
  const [pauseTimeFrom, setPauseTimeFrom] = useState('00:00');
  const [pauseTimeTo, setPauseTimeTo]     = useState('23:59');
  const [pauseDest, setPauseDest]         = useState('666666');
  const [pauseStatus, setPauseStatus]     = useState(null);
  const [pauseLoading, setPauseLoading]   = useState(false);

  // Store services (extensions + ring groups) — loaded once, filtered per store.
  const [allExts, setAllExts]             = useState(null);
  const [allRgs, setAllRgs]               = useState(null);
  const [servicesTab, setServicesTab]     = useState('ext'); // 'ext' | 'rg' | 'ivr'

  // ── Styles ────────────────────────────────────────────────────────────────

  const input = {
    background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '7px',
    color: T.text, padding: '7px 10px', fontSize: '0.82rem', outline: 'none', width: '100%',
    boxSizing: 'border-box', colorScheme: 'dark',
  };
  const hoverStyle  = { filter: 'brightness(0.85)', transform: 'translateY(-1px)', boxShadow: '0 4px 12px rgba(0,0,0,0.35)' };
  const bp          = (key) => ({ onMouseEnter: () => setHoveredBtn(key), onMouseLeave: () => setHoveredBtn(null) });
  // Card/row hover lift: gentle rise + accent border + colored glow, reverting on leave.
  const lift = (baseBorder) => ({
    onMouseEnter: (e) => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.borderColor = color; e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`; },
    onMouseLeave: (e) => { e.currentTarget.style.transform = ''; e.currentTarget.style.borderColor = baseBorder; e.currentTarget.style.boxShadow = ''; },
  });
  // Primary action button (uses module accent).
  const primaryBtn = {
    padding: '7px 15px', borderRadius: '7px', background: color, border: `0.5px solid ${color}`,
    color: '#05181A', fontWeight: 600, fontSize: '0.8rem', cursor: 'pointer', alignSelf: 'flex-start',
    transition: 'filter 0.15s, transform 0.15s, box-shadow 0.15s',
  };
  const descStyle   = { fontSize: '0.78rem', color: T.muted, lineHeight: 1.5, margin: 0 };
  const label       = { fontSize: '0.78rem', color: T.muted, marginBottom: '4px', margin: 0 };

  const statusLine  = (s) => s ? (
    <span style={{ fontSize: '0.78rem', color: s.success ? T.green : T.rose, marginTop: '2px' }}>{s.message}</span>
  ) : null;

  // ── Close dropdowns on outside click ─────────────────────────────────────

  useEffect(() => {
    const handler = (e) => {
      if (ivrDropRef.current && !ivrDropRef.current.contains(e.target)) setIvrDropOpen(false);
      if (storeDropRef.current && !storeDropRef.current.contains(e.target)) setStoreDropOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Escape closes cred modal
  useEffect(() => {
    if (!showCredModal) return;
    const handler = (e) => { if (e.key === 'Escape') setShowCredModal(false); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [showCredModal]);

  // ── Init ──────────────────────────────────────────────────────────────────

  useEffect(() => {
    invoke('snet_has_credentials').then(r => {
      if (r.success) { setCredsReady(true); loadIvrs(); loadServices(); }
      else           { setShowCredModal(true); }
    }).catch(() => { setShowCredModal(true); });
  }, []);  // eslint-disable-line

  const loadServices = async () => {
    try {
      const [e, r] = await Promise.all([invoke('snet_list_extensions'), invoke('snet_list_ring_groups')]);
      setAllExts(e); setAllRgs(r);
    } catch (err) {
      addLog?.(`Store services load failed: ${err}`, 'error');
    }
  };

  const loadIvrs = async () => {
    setIvrsLoading(true);
    try {
      const list = await invoke('snet_list_ivrs');
      setIvrs(list);
    } catch (e) {
      addLog?.(`IVR list load failed: ${e}`, 'error');
    } finally {
      setIvrsLoading(false);
    }
  };

  // ── Handlers ─────────────────────────────────────────────────────────────

  const saveModalCreds = async () => {
    if (!modalEmail.trim() || !modalPassword.trim()) return;
    setModalSaving(true); setModalError(null);
    try {
      const r = await invoke('snet_save_credentials', { email: modalEmail.trim(), password: modalPassword });
      if (!r.success) { setModalError(r.message); showToast('Failed to save PBX credentials', 'error'); return; }
      // The save only stores to the keyring — prove validity with a real
      // authenticated call, then auto-populate everything for this session.
      try {
        const list = await invoke('snet_list_ivrs');
        setIvrs(list);
        setCredsReady(true);
        setShowCredModal(false);
        setModalEmail(''); setModalPassword('');
        loadServices();
        if (selectedStore) lookupDids();       // refresh the current store's DIDs
        showToast('SNET credentials valid', 'success');
        addLog?.(`PBX credentials saved for ${modalEmail.trim()}`, 'success');
      } catch (authErr) {
        setModalError(`Credentials rejected — check email/password. (${String(authErr)})`);
        showToast('SNET credentials rejected', 'error');
        addLog?.(`PBX credentials rejected: ${authErr}`, 'error');
      }
    } catch (e) {
      setModalError(String(e));
      showToast('Failed to save PBX credentials', 'error');
    } finally {
      setModalSaving(false);
    }
  };

  const lookupDids = async (store) => {
    const s = store || selectedStore;
    if (!s) return;
    // Pass both new and old numbers; Rust filters DIDs where any ORG-extracted number matches
    const storeNumbers = [s.newNum, s.oldNum].filter(Boolean);
    setDidLoading(true); setDidError(null); setDids(null); setSelectedDid(null); setOpStatus(null);
    try {
      const result = await invoke('snet_get_dids_for_store', { storeNumbers });
      setDids(result);
      if (result.length === 1) { setSelectedDid(result[0]); loadStatus(result[0].id); }
      addLog?.(`Found ${result.length} DID(s) for store ${s.newNum}`, 'success');
    } catch (e) {
      setDidError(String(e));
      addLog?.(`DID lookup failed: ${e}`, 'error');
    } finally {
      setDidLoading(false);
    }
  };

  const loadStatus = async (id) => {
    setOpLoading(true); setOpStatus(null);
    try {
      const s = await invoke('snet_get_did_status', { didId: id });
      setOpStatus(s);
    } catch (e) {
      addLog?.(`Status load failed: ${e}`, 'error');
    } finally {
      setOpLoading(false);
    }
  };

  const selectDid = (did) => { setSelectedDid(did); loadStatus(did.id); };

  // Programmatically select a store (e.g. from the Active Pauses scan) and load its DIDs.
  const selectStore = (store) => {
    if (!store) return;
    setSelectedStore(store);
    setStoreInput(store.newNum.padStart(4, '0'));
    setStoreDropOpen(false);
    lookupDids(store);
  };

  // Controlled selection: when embedded in Ultra Store, lock to the store the
  // parent selected and load its DIDs automatically.
  const autoStoreRef = useRef(null);
  useEffect(() => {
    const key = autoStore?.newNum;
    if (!key || autoStoreRef.current === key) return;
    autoStoreRef.current = key;
    selectStore(autoStore);
  }, [autoStore]); // eslint-disable-line

  const removeException = async (desc) => {
    if (!selectedDid) return;
    setRemovingDesc(desc);
    try {
      const r = await invoke('snet_resume_did', { didId: selectedDid.id, desc });
      if (r.success) { loadStatus(selectedDid.id); }
      showToast(r.success ? `Resumed ${selectedDid.number}` : `Resume failed: ${r.message}`, r.success ? 'success' : 'error');
      addLog?.(r.success ? `Removed "${desc}" from ${selectedDid.number}` : `Remove failed: ${r.message}`, r.success ? 'success' : 'error');
    } catch (e) {
      showToast(`Resume error: ${String(e)}`, 'error');
      addLog?.(`Remove error: ${e}`, 'error');
    } finally {
      setRemovingDesc(null);
    }
  };

  const pauseDid = async () => {
    if (!selectedDid || !pauseDesc.trim() || !pauseDateFrom || !pauseDateTo) return;
    setPauseLoading(true); setPauseStatus(null);
    try {
      const r = await invoke('snet_pause_did', {
        didId: selectedDid.id,
        desc: pauseDesc.trim(),
        dateFrom: pauseDateFrom,
        dateTo: pauseDateTo,
        timeFrom: pauseTimeFrom,
        timeTo: pauseTimeTo,
        destCode: pauseDest || null,
      });
      setPauseStatus(r.success ? { success: true, message: r.message } : r);
      if (r.success) { loadStatus(selectedDid.id); setPauseDesc(''); }
      showToast(r.success ? `DID ${selectedDid.number} paused` : `Pause failed: ${r.message}`, r.success ? 'success' : 'error');
      addLog?.(r.success ? `DID ${selectedDid.number} paused` : `Pause failed: ${r.message}`, r.success ? 'success' : 'error');
    } catch (e) {
      setPauseStatus({ success: false, message: String(e) });
      showToast(`Pause error: ${String(e)}`, 'error');
      addLog?.(`Pause error: ${e}`, 'error');
    } finally {
      setPauseLoading(false);
    }
  };

  const selectedIvr    = ivrs.find(a => a.code === pauseDest) || null;

  // ── Store summary derivations ───────────────────────────────────────────────
  const matchesStore = (sn, s) => sn && s && (sn === s.newNum || (s.oldNum && sn === s.oldNum));
  const storeExts = selectedStore ? (allExts || []).filter(e => matchesStore(e.store_number, selectedStore)) : [];
  const storeRgs  = selectedStore ? (allRgs  || []).filter(r => matchesStore(r.store_number, selectedStore)) : [];
  const primaryRg = storeRgs.find(r => /^ERG-/i.test(r.name)) || storeRgs[0] || null;

  // Resolve an IVR/destination code to a friendly name (e.g. 623504 → HolidayIVR-3504).
  const destName = (code) => ivrs.find(i => i.code === code)?.name || code;

  // Is an exception active right now (covers today's date + current time)?
  const pad = (n) => String(n).padStart(2, '0');
  const nowDate = (() => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; })();
  const nowTime = (() => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; })();
  const activeException = (opStatus?.exceptions || []).find(ex =>
    ex.date_from <= nowDate && nowDate <= ex.date_to && ex.time_from <= nowTime && nowTime <= ex.time_to
  );

  // IVR list filtered by category + search + optional store match
  const IVR_CATS = [
    { key: 'generic',    label: 'Generic' },
    { key: 'afterhours', label: 'After Hours' },
    { key: 'holiday',    label: 'Holiday' },
    { key: 'holiday2',   label: 'Holiday 2' },
  ];
  const filteredIvrs = ivrs.filter(ivr => {
    if (ivr.category !== ivrCategory) return false;
    if (ivrSearch) {
      const q = ivrSearch.toLowerCase();
      if (!ivr.code.includes(q) && !ivr.name.toLowerCase().includes(q)) return false;
    }
    if (ivrCategory !== 'generic' && selectedStore) {
      const { newNum, oldNum } = selectedStore;
      const nameMatch = (newNum && ivr.name.includes(newNum)) || (oldNum && ivr.name.includes(oldNum));
      if (!nameMatch) return false;
    }
    return true;
  });

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '16px' }}>

      {!embedded && (
      <ModuleHeader
        color={color}
        title="Snet PBX"
        subtitle="Pause store phones, manage schedules & IVR destinations"
        right={selectedStore && dids ? <CountPill color={color}>{dids.length} DID{dids.length === 1 ? '' : 's'}</CountPill> : null}
      />
      )}

      {/* ── Credentials modal ─────────────────────────────────────────── */}
      {showCredModal && (
        <div
          onMouseDown={(e) => { if (e.target === e.currentTarget) setShowCredModal(false); }}
          style={{
            position: 'fixed', inset: 0, zIndex: 9999,
            background: 'rgba(0,0,0,0.65)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
          <div style={{
            background: T.surface, border: `1px solid ${T.border}`, borderRadius: '16px',
            padding: '32px', width: '380px', maxWidth: '92vw',
            display: 'flex', flexDirection: 'column', gap: '20px',
            boxShadow: '0 16px 48px rgba(0,0,0,0.6)',
          }}>
            <div>
              <h2 style={{ color: T.text, margin: '0 0 4px', fontSize: '1.05rem', fontWeight: 700 }}>
                PBX Credentials Required
              </h2>
              <p style={{ color: T.muted, margin: 0, fontSize: '0.8rem', lineHeight: 1.5 }}>
                Enter your pbx.example.net login. Saved to the OS keyring.
              </p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <p style={label}>Email</p>
                <input
                  style={input} type="email" autoFocus
                  value={modalEmail} onChange={e => setModalEmail(e.target.value)}
                  placeholder="pbx@example.com"
                  onKeyDown={e => e.key === 'Enter' && saveModalCreds()}
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <p style={label}>Password</p>
                <input
                  style={input} type="password"
                  value={modalPassword} onChange={e => setModalPassword(e.target.value)}
                  placeholder="••••••••"
                  onKeyDown={e => e.key === 'Enter' && saveModalCreds()}
                />
              </div>
              {modalError && (
                <span style={{ fontSize: '0.78rem', color: T.rose }}>{modalError}</span>
              )}
              <button
                className="es-press"
                style={{ ...primaryBtn, width: '100%', justifyContent: 'center', alignSelf: 'stretch', opacity: (!modalEmail.trim() || !modalPassword.trim()) ? 0.5 : 1 }}
                onClick={saveModalCreds}
                disabled={modalSaving || !modalEmail.trim() || !modalPassword.trim()}
              >
                {modalSaving ? 'Saving…' : 'Save Credentials'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Subview tab bar (hidden when embedded — store is parent-controlled) ─ */}
      {!embedded && (
      <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '10px', border: `0.5px solid ${T.border}`, width: 'fit-content' }}>
        {SUBVIEWS.map(([key, label]) => (
          <button key={key} className="es-press" onClick={() => setActiveSubview(key)}
            style={{
              padding: '6px 18px', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600,
              background: activeSubview === key ? color : 'transparent',
              color: activeSubview === key ? '#05181A' : T.muted,
              transition: 'background 0.15s',
            }}
          >
            {label}
          </button>
        ))}
      </div>
      )}

      {/* ── Bulk Pause subview ───────────────────────────────────────────── */}
      {!embedded && activeSubview === 'bulk' && (
        <SnetBulkPause stores={stores} ivrs={ivrs} ivrsLoading={ivrsLoading} addLog={addLog} />
      )}

      {/* ── Store subview: fleet active pauses, then DID/IVR, then services ──── */}
      {(embedded || activeSubview === 'store') && (<>

      {/* Fleet-wide active pauses (works before a store is selected) — hidden when embedded */}
      {!embedded && <SnetActivePauses stores={stores} onSelectStore={selectStore} addLog={addLog} />}

      {/* ── Store lookup (compact, full width) — hidden when embedded ─────────── */}
      {!embedded && (
      <Card>
        <CardHeader title="Store DID Lookup" subtitle="Find the phone line(s) for a store by 4-digit number" />
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <div ref={storeDropRef} style={{ flex: 1, position: 'relative' }}>
            <input
              style={{ ...input, background: selectedStore ? `${color}1a` : T.card2, borderColor: selectedStore ? color : T.border }}
              type="text"
              value={storeInput}
              onChange={e => { const v = e.target.value.replace(/\D/g, '').slice(0, 4); setStoreInput(v); setSelectedStore(null); setStoreDropOpen(true); }}
              onFocus={() => setStoreDropOpen(true)}
              placeholder="Select Store"
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  if (selectedStore) { lookupDids(); }
                  else {
                    const matches = Object.entries(stores).filter(([num, s]) => { if (!storeInput) return true; const display = num.padStart(4, '0'); return display.includes(storeInput) || s.store_name?.toLowerCase().includes(storeInput.toLowerCase()); });
                    if (matches.length > 0) { const [num, s] = matches[0]; const store = { newNum: num, oldNum: s.old_store_number || null, name: s.store_name }; setSelectedStore(store); setStoreInput(num.padStart(4, '0')); setStoreDropOpen(false); lookupDids(store); }
                  }
                } else if (e.key === 'Escape') { setStoreDropOpen(false); }
              }}
              maxLength={4}
            />
            {storeDropOpen && (() => {
              const matches = Object.entries(stores).filter(([num, s]) => { if (!storeInput) return true; const display = num.padStart(4, '0'); return display.includes(storeInput) || s.store_name?.toLowerCase().includes(storeInput.toLowerCase()); }).slice(0, 30);
              return matches.length > 0 ? (
                <div className="es-stagger" style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 200, background: T.surface, border: `1px solid ${T.borderHi}`, borderRadius: '8px', maxHeight: '220px', overflowY: 'auto', boxShadow: '0 8px 28px rgba(0,0,0,0.7)' }}>
                  {matches.map(([num, s]) => { const display = num.padStart(4, '0'); return (
                    <div key={num} onMouseDown={e => { e.preventDefault(); const store = { newNum: num, oldNum: s.old_store_number || null, name: s.store_name }; setSelectedStore(store); setStoreInput(display); setStoreDropOpen(false); lookupDids(store); }}
                      style={{ padding: '7px 12px', cursor: 'pointer', borderBottom: `0.5px solid ${T.border}`, fontSize: '0.82rem' }}
                      onMouseEnter={e => { e.currentTarget.style.background = T.hover; }} onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}>
                      <span style={{ fontWeight: 600, color: T.text }}>{display}</span>
                      <span style={{ color: T.muted, marginLeft: '10px' }}>{s.store_name}</span>
                      {s.old_store_number && <span style={{ color: T.dim, marginLeft: '8px', fontSize: '0.75rem' }}>old: {s.old_store_number}</span>}
                    </div>
                  ); })}
                </div>
              ) : null;
            })()}
          </div>
          <button className="es-press" style={{ ...primaryBtn, ...(hoveredBtn === 'lookup' ? hoverStyle : {}), flexShrink: 0, opacity: (didLoading || !selectedStore) ? 0.5 : 1 }} {...bp('lookup')} onClick={() => lookupDids()} disabled={didLoading || !selectedStore}>
            {didLoading ? 'Looking up…' : 'Lookup'}
          </button>
          <button title="Refresh DID list from SNET (clear cache)" disabled={didLoading}
            onClick={async () => { try { await invoke('snet_refresh_cache'); } catch { /* ignore */ } if (selectedStore) lookupDids(); }}
            style={{ flexShrink: 0, background: T.card2, border: `0.5px solid ${T.border}`, color: T.muted, borderRadius: '7px', padding: '7px 11px', fontSize: '0.95rem', cursor: didLoading ? 'default' : 'pointer', lineHeight: 1 }}>
            ↻
          </button>
        </div>
        {didError && <span style={{ fontSize: '0.78rem', color: T.rose, marginTop: '4px', display: 'block' }}>{didError}</span>}
        {didLoading && <Spinner color={color} label="Looking up DIDs…" />}
        {!selectedStore && !didLoading && (
          <div style={{ marginTop: '10px' }}>
            <EmptyState color={color} icon="☎" title="No store selected" hint="Pick a store to see its phones, schedule, and services." />
          </div>
        )}
      </Card>
      )}

      {selectedStore && (
      <div style={{ display: 'grid', gridTemplateColumns: window.innerWidth < 1000 ? '1fr' : '300px 1fr', gap: '16px', alignItems: 'start' }}>

        {/* LEFT RAIL — store summary */}
        <SnetStoreRail
          store={selectedStore}
          dids={dids}
          didLoading={didLoading}
          selectedDid={selectedDid}
          onSelectDid={selectDid}
          exceptionCount={opStatus?.exceptions?.length || 0}
          extCount={storeExts.length}
          rgCount={storeRgs.length}
          primaryRg={primaryRg}
          activeException={activeException}
          destName={destName}
        />

        {/* WORK AREA */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>

        {/* DID lookup in progress — show a spinner instead of the empty states below */}
        {didLoading && (
          <Card><Spinner color={color} label="Looking up DIDs…" /></Card>
        )}

        {/* Lookup finished with no DIDs (or an error) — make it explicit, not "No DID selected" */}
        {!didLoading && didError && (
          <Card><EmptyState color={color} icon="☎" title="No DIDs found" hint={didError} /></Card>
        )}

        {/* Active Schedule */}
        {selectedDid && (
          <Card>
            <CardHeader title="Active Schedule" subtitle={opStatus && opStatus.exceptions.length > 0 ? `${opStatus.exceptions.length} exception${opStatus.exceptions.length === 1 ? '' : 's'}` : 'Date exceptions on this line'} />
            {opLoading && <Spinner color={color} label="Loading schedule…" />}
            {opStatus && opStatus.exceptions.length === 0 && (
              <EmptyState color={color} icon="🗓" title="No date exceptions" hint="Store is using regular hours — no pauses are scheduled on this line." />
            )}
            {opStatus && opStatus.exceptions.length > 0 && (
              <div className="es-stagger" style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '280px', overflowY: 'auto', paddingRight: '2px' }}>
                {opStatus.exceptions.map((ex, i) => {
                  const isNow = activeException && activeException === ex;
                  const baseBorder = isNow ? color : T.borderMed;
                  return (
                  <div key={i} {...lift(baseBorder)} style={{ background: isNow ? `${color}1a` : T.card2, border: `0.5px solid ${baseBorder}`, borderRadius: '6px', padding: '6px 9px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', boxShadow: isNow ? `0 0 0 1px ${color}33` : 'none', transition: 'transform 0.15s, border-color 0.15s, box-shadow 0.15s' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                      <span style={{ fontWeight: 600, fontSize: '0.8rem', color: T.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ex.desc}{isNow && <span style={{ marginLeft: '6px', fontSize: '0.66rem', color: color, fontWeight: 700 }}>● ACTIVE NOW</span>}</span>
                      <span style={{ fontSize: '0.72rem', color: T.muted, display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span>{ex.date_from === ex.date_to ? ex.date_from : `${ex.date_from} → ${ex.date_to}`}</span>
                        <span style={{ color: T.dim }}>{ex.time_from}–{ex.time_to}</span>
                        <span style={{ background: `${color}1f`, color: color, borderRadius: '4px', padding: '0 6px', fontSize: '0.68rem', fontWeight: 600 }} title={ex.dest}>{destName(ex.dest)}</span>
                      </span>
                    </div>
                    <button onClick={() => removeException(ex.desc)} disabled={removingDesc === ex.desc}
                      style={{ background: removingDesc === ex.desc ? T.card : T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '5px', color: T.rose, fontSize: '0.72rem', fontWeight: 600, padding: '3px 9px', cursor: removingDesc === ex.desc ? 'default' : 'pointer', flexShrink: 0, transition: 'filter 0.15s' }}
                      onMouseEnter={e => { if (removingDesc !== ex.desc) e.currentTarget.style.filter = 'brightness(0.8)'; }} onMouseLeave={e => { e.currentTarget.style.filter = ''; }}>
                      {removingDesc === ex.desc ? '…' : 'Remove'}
                    </button>
                  </div>
                ); })}
              </div>
            )}
          </Card>
        )}

        {/* ── Pause phones ──────────────────────────────────────────────────── */}
        {!didLoading && !(didError && !dids) && (
        <Card>
          <CardHeader title="Pause Phones" subtitle="Add a date exception to block calls for a time window" />
          {!selectedDid && <EmptyState color={color} icon="☎" title="No DID selected" hint="Look up a store first, then pick a DID to schedule a pause." />}
          {selectedDid && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <p style={label}>Description (used to identify / remove this pause)</p>
                <input style={input} type="text" value={pauseDesc} onChange={e => setPauseDesc(e.target.value)} placeholder="Temp Close" />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <p style={label}>Date from</p>
                  <PauseDatePicker value={pauseDateFrom} onChange={setPauseDateFrom} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <p style={label}>Date to</p>
                  <PauseDatePicker value={pauseDateTo} onChange={setPauseDateTo} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <p style={label}>Time from</p>
                  <SnetTimePicker value={pauseTimeFrom} onChange={setPauseTimeFrom} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <p style={label}>Time to</p>
                  <SnetTimePicker value={pauseTimeTo} onChange={setPauseTimeTo} />
                </div>
              </div>

              {/* IVR action code picker */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <p style={label}>Action code (IVR destination)</p>
                <div ref={ivrDropRef} style={{ position: 'relative' }}>
                  <button
                    type="button"
                    onClick={() => { setIvrDropOpen(o => !o); setIvrSearch(''); }}
                    style={{ ...input, display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', textAlign: 'left', padding: '7px 10px', border: `0.5px solid ${ivrDropOpen ? T.borderHi : T.border}` }}
                  >
                    <span style={{ color: selectedIvr ? T.text : T.muted, fontSize: '0.82rem' }}>
                      {selectedIvr ? `${selectedIvr.code} — ${selectedIvr.name}` : ivrsLoading ? 'Loading IVRs…' : 'Select IVR…'}
                    </span>
                    <span style={{ color: T.muted, fontSize: '0.7rem', marginLeft: '8px' }}>{ivrDropOpen ? '▲' : '▼'}</span>
                  </button>

                  {ivrDropOpen && (
                    <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 200, background: T.surface, border: `1px solid ${T.borderHi}`, borderRadius: '10px', boxShadow: '0 12px 36px rgba(0,0,0,0.75)', overflow: 'hidden' }}>
                      <div style={{ display: 'flex', borderBottom: `0.5px solid ${T.border}`, background: T.card }}>
                        {IVR_CATS.map(cat => (
                          <button key={cat.key} type="button" onMouseDown={e => { e.preventDefault(); setIvrCategory(cat.key); setIvrSearch(''); }}
                            style={{ flex: 1, padding: '7px 4px', border: 'none', cursor: 'pointer', fontSize: '0.75rem', fontWeight: ivrCategory === cat.key ? 700 : 400, color: ivrCategory === cat.key ? color : T.muted, background: ivrCategory === cat.key ? `${color}1a` : 'transparent', borderBottom: ivrCategory === cat.key ? `2px solid ${color}` : '2px solid transparent', transition: 'background 0.1s' }}>
                            {cat.label}
                          </button>
                        ))}
                      </div>
                      <div style={{ padding: '6px 8px', borderBottom: `0.5px solid ${T.border}` }}>
                        <input autoFocus style={{ ...input, padding: '5px 8px', fontSize: '0.8rem' }}
                          placeholder={ivrCategory !== 'generic' && selectedStore ? `Filter ${selectedStore.newNum}…` : 'Search code or name…'}
                          value={ivrSearch} onChange={e => setIvrSearch(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Escape') setIvrDropOpen(false); if (e.key === 'Enter' && filteredIvrs.length > 0) { setPauseDest(filteredIvrs[0].code); setIvrDropOpen(false); } }} />
                      </div>
                      {ivrCategory !== 'generic' && selectedStore && (
                        <div style={{ padding: '4px 10px', background: T.card2, borderBottom: `0.5px solid ${T.border}`, fontSize: '0.73rem', color: T.muted }}>
                          Showing store {selectedStore.newNum} only
                          <button type="button" onMouseDown={e => { e.preventDefault(); setIvrSearch(''); }} style={{ marginLeft: '8px', background: 'none', border: 'none', color: color, cursor: 'pointer', fontSize: '0.73rem', padding: 0 }}>clear</button>
                        </div>
                      )}
                      <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
                        {filteredIvrs.length === 0 ? (
                          <div style={{ padding: '12px', fontSize: '0.8rem', color: T.muted, textAlign: 'center' }}>{ivrsLoading ? 'Loading…' : 'No matches'}</div>
                        ) : filteredIvrs.map((ivr, i) => {
                          const active = ivr.code === pauseDest;
                          return (
                            <div key={ivr.code} onMouseDown={e => { e.preventDefault(); setPauseDest(ivr.code); setIvrDropOpen(false); }}
                              style={{ padding: '7px 12px', cursor: 'pointer', fontSize: '0.82rem', background: active ? `${color}1a` : 'transparent', borderBottom: i < filteredIvrs.length - 1 ? `0.5px solid ${T.border}` : 'none', display: 'flex', gap: '10px', alignItems: 'baseline' }}
                              onMouseEnter={e => { if (!active) e.currentTarget.style.background = T.hover; }} onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}>
                              <span style={{ fontWeight: 600, color: active ? color : T.text, flexShrink: 0 }}>{ivr.code}</span>
                              <span style={{ color: active ? color : T.muted, fontSize: '0.78rem' }}>{ivr.name}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <button className="es-press" style={{ ...primaryBtn, ...(hoveredBtn === 'pause' ? hoverStyle : {}), opacity: (pauseLoading || !pauseDesc.trim() || !pauseDateFrom || !pauseDateTo) ? 0.5 : 1 }} {...bp('pause')} onClick={pauseDid} disabled={pauseLoading || !pauseDesc.trim() || !pauseDateFrom || !pauseDateTo}>
                {pauseLoading ? 'Pausing…' : `Pause ${selectedDid.number}`}
              </button>
              {pauseStatus && <span className="es-in">{statusLine(pauseStatus)}</span>}
            </div>
          )}
        </Card>
        )}

        {/* Services tabs: Extensions / Ring Groups / IVR */}
        <Card style={{ gap: '12px' }}>
          <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '9px', border: `0.5px solid ${T.border}`, width: 'fit-content' }}>
            {[['ext', `Extensions (${storeExts.length})`], ['rg', `Ring Groups (${storeRgs.length})`], ['ivr', 'IVRs']].map(([key, lbl]) => (
              <button key={key} className="es-press" onClick={() => setServicesTab(key)} style={{ padding: '5px 14px', border: 'none', borderRadius: '7px', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 600, background: servicesTab === key ? color : 'transparent', color: servicesTab === key ? '#05181A' : T.muted }}>{lbl}</button>
            ))}
          </div>

          {servicesTab === 'ext' && (
            <div className="es-stagger" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {storeExts.length === 0 ? <EmptyState color={color} icon="☎" title="No extensions" hint="No extensions found for this store." /> :
                storeExts.map(e => (
                  <div key={e.id} {...lift(T.borderMed)} style={{ background: T.card2, border: `0.5px solid ${T.borderMed}`, borderRadius: '7px', padding: '8px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', transition: 'transform 0.15s, border-color 0.15s, box-shadow 0.15s' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontWeight: 700, color: T.text, fontSize: '0.84rem' }}>{e.number}</span>
                        <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 7px', borderRadius: '999px', background: /active/i.test(e.status) ? T.greenSubtle : T.roseSubtle, color: /active/i.test(e.status) ? T.green : T.rose, border: `0.5px solid ${/active/i.test(e.status) ? T.green : T.roseBorder}` }}>{e.status || '—'}</span>
                      </div>
                      <span style={{ fontSize: '0.74rem', color: T.muted }}>{e.device || '—'}{e.protocol ? ` · ${e.protocol}` : ''}{e.mac ? ` · ${e.mac}` : ''}</span>
                    </div>
                    <button className="es-press" onClick={() => openExternal(extEditUrl(e.id)).catch(() => {})} style={{ background: T.card2, border: `0.5px solid ${T.border}`, color: color, borderRadius: '5px', fontSize: '0.72rem', fontWeight: 600, padding: '3px 9px', cursor: 'pointer', flexShrink: 0 }}>Open ↗</button>
                  </div>
                ))}
            </div>
          )}

          {servicesTab === 'rg' && (
            <div className="es-stagger" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {storeRgs.length === 0 ? <EmptyState color={color} icon="☎" title="No ring groups" hint="No ring groups found for this store." /> :
                storeRgs.map(r => (
                  <div key={r.id} {...lift(T.borderMed)} style={{ background: T.card2, border: `0.5px solid ${T.borderMed}`, borderRadius: '7px', padding: '8px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', transition: 'transform 0.15s, border-color 0.15s, box-shadow 0.15s' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 700, color: T.text, fontSize: '0.84rem' }}>{r.number}</span>
                        <span style={{ fontSize: '0.78rem', color: T.muted }}>{r.name}</span>
                      </div>
                      <span style={{ fontSize: '0.74rem', color: T.dim }}>{r.strategy || '—'}{r.members ? ` · ${r.members} member${r.members === '1' ? '' : 's'}` : ''}</span>
                    </div>
                    <button className="es-press" onClick={() => openExternal(rgEditUrl(r.id)).catch(() => {})} style={{ background: T.card2, border: `0.5px solid ${T.border}`, color: color, borderRadius: '5px', fontSize: '0.72rem', fontWeight: 600, padding: '3px 9px', cursor: 'pointer', flexShrink: 0 }}>Open ↗</button>
                  </div>
                ))}
            </div>
          )}

          {servicesTab === 'ivr' && (
            <SnetIvrView ivrs={ivrs} ivrsLoading={ivrsLoading} addLog={addLog} storeFilter={selectedStore} />
          )}
        </Card>

        </div>{/* end WORK AREA */}
      </div>
      )}

      </>)}

      <Toast toast={toast} />
    </div>
  );
}
