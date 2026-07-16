import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { SM_DARK, SM_BORDER, SM_INPUT_BG, SM_BTN, SM_LABEL, HOVER_BTN } from '../constants/storeManagerStyles';
import { T } from '../constants/theme';
import { StoreSkeleton } from './StoreSkeleton';
import { StoreHoursTab } from './StoreHoursTab';
import { OnlineAvailTab } from './OnlineAvailTab';
import { HolidayHoursTab } from './HolidayHoursTab';
import { ItemsAvailTab } from './ItemsAvailTab';
import { FundraisersTab } from './FundraisersTab';
import { CouponsTab } from './CouponsTab';
import { SchedulesTab } from './SchedulesTab';
import { TransfersTab } from './TransfersTab';
import { CloudOmsLoginModal } from './CloudOmsLoginModal';
import { colorForKey } from '../constants/moduleColors';
import { EmptyState, Spinner, useToast, Toast } from './ModuleKit';

export function StoreManagerView({ addLog, cookiePrefetch, stores = [], storesLoading = false, storesError = '', reloadStores, autoStoreNumber = null, embedded = false }) {
  const color = colorForKey('StoreManager');
  const log = React.useCallback((msg, level = 'info') => {
    if (addLog) addLog(msg, level);
  }, [addLog]);

  const [search, setSearch]         = React.useState('');
  const [showDropdown, setShowDropdown] = React.useState(false);
  const [selected, setSelected]     = React.useState(null);
  const [storeData, setStoreData]   = React.useState(null);
  const [dataLoading, setDataLoading] = React.useState(false);
  const [dataError, setDataError]   = React.useState('');
  const [activeTab, setActiveTab]   = React.useState('avail');
  const [saving, setSaving]         = React.useState(false);
  const [autoFetching, setAutoFetching] = React.useState(false);
  const [toast, showToast]          = useToast();

  // Cloud Oms credential onboarding
  const [credsChecked, setCredsChecked] = React.useState(false);
  const [showCredsModal, setShowCredsModal] = React.useState(false);
  const [savedUsername, setSavedUsername] = React.useState(null);

  React.useEffect(() => {
    invoke('pos_has_moms_credentials').then(r => {
      setCredsChecked(true);
      if (r.has_credentials) {
        setSavedUsername(r.username || null);
      } else {
        setShowCredsModal(true);
      }
    }).catch((e) => {
      log(`Failed to check Cloud Oms credentials: ${String(e)}`, 'error');
      setCredsChecked(true);
    });
  }, []); // eslint-disable-line

  function isAuthError(msg) {
    const m = String(msg || '').toLowerCase();
    return m.includes('401') || m.includes('403') || m.includes('session') ||
           m.includes('login') || m.includes('unauthorized') || m.includes('expired') ||
           m.includes('not logged') || m.includes('login redirect');
  }

  const lastCookieStore = React.useRef(null);
  const autoFetchInProgress = React.useRef(false);
  const selectedRef = React.useRef(selected);
  React.useEffect(() => { selectedRef.current = selected; }, [selected]);

  async function handleAutoFetch(storeNumber = null, storeKey = null) {
    if (autoFetchInProgress.current) return;
    autoFetchInProgress.current = true;
    setAutoFetching(true);
    const label = storeNumber ? `store ${storeNumber}` : 'default store';
    log(`Auto-fetching POS cookies for ${label}…`);
    let ok = false;
    try {
      const r = await invoke('pos_auto_fetch_cookies', {
        storeNumber: storeNumber || null,
        storeKey: storeKey || null,
      });
      ok = !!r.success;
      if (r.success) { log(` ${r.message}`, 'success'); lastCookieStore.current = storeNumber; }
      else { log(`✗ ${r.message}`, 'error'); }
    } catch (e) { log(`✗ ${e}`, 'error'); }
    autoFetchInProgress.current = false;
    setAutoFetching(false);
    return ok;
  }

  // Called after the login modal saves creds. Validate them by logging in (cookie
  // fetch), toast the result, and repopulate the open store so no reload is needed.
  async function handleCredsSaved(uname) {
    setSavedUsername(uname);
    setShowCredsModal(false);
    log('Cloud Oms credentials saved to keyring', 'success');
    const sel = selectedRef.current;
    const ok = await handleAutoFetch(sel?.pos_store_number ?? null, sel?.store_key ?? null);
    if (ok) {
      showToast('Cloud Oms credentials valid', 'success');
      if (sel) selectStore(sel);
    } else {
      showToast('Cloud Oms credentials rejected', 'error');
    }
  }

  React.useEffect(() => {
    invoke('pos_validate_session').then(r => {
      if (!r.success) log(`POS session invalid (${r.message}) — will refresh on store selection`, 'warn');
    }).catch((e) => log(`POS session check failed: ${String(e)}`, 'error'));
  }, []); // eslint-disable-line

  // Controlled selection: when embedded in Ultra Store, lock to the store number
  // the parent selected (match by pos_store_number / store_name) and auto-load it.
  const autoSelectedRef = React.useRef(null);
  React.useEffect(() => {
    if (!autoStoreNumber || !stores.length) return;
    if (autoSelectedRef.current === autoStoreNumber) return;
    const match = stores.find(s => (s.pos_store_number || s.store_name) === String(autoStoreNumber));
    if (match) { autoSelectedRef.current = autoStoreNumber; selectStore(match); }
  }, [autoStoreNumber, stores]); // eslint-disable-line

  async function selectStore(store) {
    setSelected(store);
    setSearch(`${store.store_name} — ${store.city}`);
    setShowDropdown(false); setStoreData(null); setDataError('');
    if (!store.store_key) {
      setDataError(`No Cloud store key found for store ${store.store_name}. Check the UWU table mapping.`);
      return;
    }
    setDataLoading(true);
    try {
      const data = await invoke('pos_get_store_data', { storeKey: store.store_key });
      setStoreData(data);
    } catch (e) {
      const msg = String(e);
      if (isAuthError(msg)) {
        log('No cached session for this store — fetching cookies…', 'warn');
        await handleAutoFetch(store.pos_store_number, store.store_key);
        try {
          const data = await invoke('pos_get_store_data', { storeKey: store.store_key });
          setStoreData(data);
        } catch (e2) { setDataError(String(e2)); }
      } else {
        setDataError(msg);
      }
    }
    setDataLoading(false);
  }

  async function handleSave(fn, payload, label) {
    setSaving(true);
    log(`Saving ${label}…`);
    try {
      let r = await fn(payload);
      if (!r.success && isAuthError(r.message)) {
        log(`Session expired for ${label} — fetching cookies…`, 'warn');
        await handleAutoFetch(selected?.pos_store_number ?? null, selected?.store_key ?? null);
        log(`Retrying ${label}…`);
        r = await fn(payload);
      }
      log(r.success ? ` ${label}: ${r.message}` : `✗ ${label}: ${r.message}`, r.success ? 'success' : 'error');
      showToast(r.success ? `${label} saved` : `${label} failed`, r.success ? 'success' : 'error');
    } catch (e) {
      if (isAuthError(String(e))) {
        log(`No cached session for ${label} — fetching cookies…`, 'warn');
        try {
          await handleAutoFetch(selected?.pos_store_number ?? null, selected?.store_key ?? null);
          log(`Retrying ${label}…`);
          const r = await fn(payload);
          log(r.success ? ` ${label}: ${r.message}` : `✗ ${label}: ${r.message}`, r.success ? 'success' : 'error');
          showToast(r.success ? `${label} saved` : `${label} failed`, r.success ? 'success' : 'error');
        } catch (e2) { log(`${label} error after retry: ${e2}`, 'error'); showToast(`${label} failed`, 'error'); }
      } else {
        log(`${label} error: ${e}`, 'error');
        showToast(`${label} failed`, 'error');
      }
    }
    setSaving(false);
  }

  const filtered = stores.filter(s => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (s.store_name || '').toLowerCase().includes(q) ||
           (s.city || '').toLowerCase().includes(q) ||
           (s.pos_store_number || '').includes(search);
  });

  const TABS = [['avail', 'Online Availability'], ['hours', 'Store Hours'], ['holiday', 'Holiday Hours'], ['items', 'Items Availability'], ['fundraisers', 'Fundraisers'], ['coupons', 'Coupons'], ['schedules', 'Schedules'], ['transfers', 'Transfers']];

  // Narrower sidebar when embedded (Ultra Store) so content-rich tabs like
  // Items Availability get more horizontal room; full width standalone.
  const CONTEXT_W = embedded ? 178 : 210;

  return (
    <>
      {/* Credential onboarding modal (fixed — outside the grid flow) */}
      {showCredsModal && (
        <CloudOmsLoginModal
          onSaved={handleCredsSaved}
          onCancel={() => setShowCredsModal(false)}
        />
      )}

      {/* One 2×2 grid: header row + body row share the SAME column tracks, so the
          headers align with their columns no matter the box model. */}
      <div style={{ display: 'grid', gridTemplateColumns: `${CONTEXT_W}px minmax(0, 1fr)`, columnGap: embedded ? '12px' : '16px', rowGap: '12px', alignItems: 'start' }}>

        {/* Row 1 · Col 1 — 'Stores' header (aligned to the aside's left edge) */}
        <div style={{ boxSizing: 'border-box', padding: '0 12px 0 1px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={{ color: T.text, margin: 0, fontSize: '1.05rem', fontWeight: 800, letterSpacing: '-0.01em', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ width: '4px', height: '18px', borderRadius: '2px', background: color }} />
            Stores
          </h2>
          <button onClick={reloadStores} disabled={storesLoading} className="es-press" {...HOVER_BTN}
            style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.72rem', background: T.card2, color: T.muted, border: SM_BORDER }}>
            {storesLoading ? '…' : '↻'}
          </button>
        </div>

        {/* Row 1 · Col 2 — section title. paddingLeft 1 so the accent bar sits on
            the content card's LEFT EDGE (the card is a direct col-2 child at x=0). */}
        <div style={{ minWidth: 0, padding: '0 21px 0 1px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <h2 style={{ color: T.text, margin: 0, fontSize: '1.05rem', fontWeight: 800, letterSpacing: '-0.01em', display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
            <span style={{ width: '4px', height: '18px', borderRadius: '2px', background: color, flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {selected ? ((TABS.find(([k]) => k === activeTab) || [])[1] || 'Store') : 'Store Manager'}
            </span>
          </h2>
          {selected && <span style={{ color: T.muted, fontSize: '0.8rem', whiteSpace: 'nowrap', flexShrink: 0 }}>{selected.store_name}{selected.city ? ` · ${selected.city}` : ''}</span>}
        </div>

      {/* Row 2 · Col 1 — CONTEXT SIDEBAR (store selector + tab list) */}
      <aside style={{
        width: '100%', boxSizing: 'border-box',
        background: T.surface, border: SM_BORDER, borderRadius: '12px',
        padding: '12px', display: 'flex', flexDirection: 'column', gap: '12px',
        alignSelf: 'flex-start',
      }}>

        {/* Saved username + auto-fetch status */}
        {(savedUsername || autoFetching) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {savedUsername && (
              <span title={savedUsername} style={{ fontSize: '0.7rem', color: T.muted, fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {savedUsername}
              </span>
            )}
            {autoFetching && <Spinner color={color} label="Refreshing session…" />}
          </div>
        )}

        {/* Cookie prefetch */}
        {cookiePrefetch && cookiePrefetch.completed < cookiePrefetch.total && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: T.muted }}>
              <span>Warming sessions</span>
              <span>{cookiePrefetch.completed} / {cookiePrefetch.total}</span>
            </div>
            <div style={{ height: '3px', borderRadius: '999px', background: T.card2, overflow: 'hidden' }}>
              <div style={{ height: '100%', borderRadius: '999px', background: `linear-gradient(90deg, ${T.accent}, ${T.soft})`, width: `${Math.round((cookiePrefetch.completed / cookiePrefetch.total) * 100)}%`, transition: 'width 0.3s ease' }} />
            </div>
          </div>
        )}

        {/* Store search — hidden when embedded (parent controls the store) */}
        {!embedded && (
        <div style={{ position: 'relative' }}>
          <span style={SM_LABEL}>Select Store</span>
          <input
            value={search}
            onChange={e => { setSearch(e.target.value); setShowDropdown(true); }}
            onFocus={() => { setSearch(''); setShowDropdown(true); }}
            onBlur={() => {
              if (selectedRef.current) setTimeout(() => setSearch(`${selectedRef.current.store_name} — ${selectedRef.current.city}`), 150);
            }}
            placeholder="Search…"
            onMouseEnter={e => e.currentTarget.style.borderColor = T.borderHi}
            onMouseLeave={e => e.currentTarget.style.borderColor = ''}
            style={{ width: '100%', background: SM_INPUT_BG, border: SM_BORDER, borderRadius: '8px', color: T.text, padding: '8px 12px', fontSize: '0.82rem', boxSizing: 'border-box', outline: 'none', transition: 'border-color 0.15s' }}
          />
          {storesError && <div style={{ color: T.rose, fontSize: '0.72rem', marginTop: '4px' }}>{storesError}</div>}
          {showDropdown && filtered.length > 0 && (
            <div className="es-in es-stagger" style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: T.surface, border: SM_BORDER, borderRadius: '10px', zIndex: 1500, maxHeight: '320px', overflowY: 'auto', boxShadow: '0 12px 40px rgba(0,0,0,0.75)', marginTop: '4px' }}
              onMouseLeave={() => setShowDropdown(false)}>
              {filtered.slice(0, 80).map(s => (
                <div key={s.store_name} onClick={() => selectStore(s)}
                  style={{ padding: '8px 12px', cursor: 'pointer', color: T.text, fontSize: '0.78rem', borderBottom: SM_BORDER, transition: 'background 0.12s' }}
                  onMouseEnter={e => { e.currentTarget.style.background = `${color}1a`; }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}>
                  <strong>{s.store_name}</strong>
                  {s.pos_store_number !== s.store_name && (
                    <span style={{ color: T.soft, marginLeft: '6px', fontSize: '0.68rem' }}>#{s.pos_store_number}</span>
                  )}
                  <div style={{ color: T.muted, fontSize: '0.7rem', marginTop: '1px' }}>{s.city}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        )}

        {/* Selected store summary */}
        {selected && (
          <div className="es-in" style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: '4px', padding: '10px 12px 10px 14px', background: `${color}12`, border: `1px solid ${color}55`, borderRadius: '10px' }}>
            <span style={{ position: 'absolute', left: 0, top: '10px', bottom: '10px', width: '3px', borderRadius: '0 3px 3px 0', background: color }} />
            <div style={{ color: T.text, fontWeight: 700, fontSize: '0.85rem' }}>{selected.store_name}</div>
            <div style={{ color: T.muted, fontSize: '0.72rem' }}>{selected.city}</div>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '2px' }}>
              {selected.pos_store_number !== selected.store_name && (
                <span style={{ color: T.soft, fontSize: '0.68rem', fontFamily: 'monospace' }}>#{selected.pos_store_number}</span>
              )}
              {selected.store_key && <span style={{ color: T.muted, fontSize: '0.68rem', fontFamily: 'monospace' }}>{selected.store_key}</span>}
            </div>
            <button onClick={() => selectStore(selected)} disabled={dataLoading} className="es-press" {...HOVER_BTN}
              style={{ ...SM_BTN, marginTop: '6px', padding: '4px 8px', fontSize: '0.7rem', background: 'transparent', color: T.muted, border: SM_BORDER }}>
              {dataLoading ? 'Loading…' : 'Refresh'}
            </button>
          </div>
        )}

        {/* Tab list (vertical, light) */}
        {selected && (
          <div className="es-in es-stagger" style={{ display: 'flex', flexDirection: 'column', gap: '1px', borderTop: SM_BORDER, paddingTop: '12px', marginTop: '4px' }}>
            <span style={{ ...SM_LABEL, marginBottom: '6px' }}>Sections</span>
            {TABS.map(([key, label]) => {
              const active = activeTab === key;
              return (
                <button key={key} onClick={() => setActiveTab(key)} className="es-press"
                  onMouseEnter={e => { if (!active) e.currentTarget.style.background = `${color}18`; }}
                  onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}
                  style={{
                    position: 'relative',
                    background: active ? `${color}1f` : 'transparent',
                    color: active ? color : T.muted,
                    border: 'none', borderRadius: '6px',
                    padding: '6px 8px 6px 12px',
                    fontSize: '0.78rem', fontWeight: active ? 700 : 500,
                    cursor: 'pointer', textAlign: 'left',
                    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                    transition: 'background 0.15s, color 0.15s',
                  }}>
                  {active && (
                    <span style={{
                      position: 'absolute', left: 0, top: '6px', bottom: '6px',
                      width: '2px', background: color, borderRadius: '0 2px 2px 0',
                    }} />
                  )}
                  {label}
                </button>
              );
            })}
          </div>
        )}
      </aside>

      {/* RIGHT PANE — tab content */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {/* Error state */}
        {dataError && <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '10px', padding: '14px', color: T.rose, fontSize: '0.82rem' }}>{dataError}</div>}

        {/* Empty state when no store selected */}
        {!selected && !dataError && (
          <EmptyState color={color} icon="◧"
            title="No store selected"
            hint="Pick a store from the sidebar to manage its hours, availability, coupons, schedules and more." />
        )}

        {/* Tab content panel */}
        {selected && (
        <div key={`${selected.store_key || selected.store_name}-${activeTab}`} className="es-in" style={{ background: SM_DARK, border: SM_BORDER, borderRadius: '14px', padding: '20px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {dataLoading && !storeData && <StoreSkeleton tab={activeTab} />}

          {storeData && activeTab === 'hours' && (
            <StoreHoursTab hours={storeData.store_hours} saving={saving}
              onSave={hrs => handleSave(
                payload => invoke('pos_save_store_hours', { storeKey: selected.store_key, hours: payload }),
                hrs, 'Store hours'
              )} />
          )}
          {storeData && activeTab === 'avail' && (
            <OnlineAvailTab availability={storeData.online_availability} saving={saving}
              stores={stores} currentStore={selected} log={log}
              onSaveOT={(payload, name) => handleSave(
                p => invoke('pos_save_online_availability', { storeKey: selected.store_key, payload: p }),
                payload, name ? `Online: ${name}` : 'Online availability'
              )}
              onSaveTPOP={(payload, name) => handleSave(
                p => invoke('pos_save_tpop_availability', { storeKey: selected.store_key, payload: p }),
                payload, name ? `TPOP: ${name}` : 'TPOP availability'
              )} />
          )}
          {storeData && activeTab === 'holiday' && (
            <HolidayHoursTab holidays={storeData.holiday_hours} saving={saving}
              onSave={payload => handleSave(
                p => invoke('pos_save_holiday_hours', { storeKey: selected.store_key, payload: p }),
                payload, 'Holiday hours'
              )} />
          )}
          {storeData && activeTab === 'items' && (
            <ItemsAvailTab storeKey={selected?.store_key} stores={stores} currentStore={selected} log={log} saving={saving}
              onSaveItem={(payload, name, onDone) => handleSave(
                p => invoke('pos_save_item_availability', { storeKey: selected?.store_key, payload: p }),
                payload, `Item: ${name}`
              ).then(onDone)}
              onSaveMod={(payload, name, onDone) => handleSave(
                p => invoke('pos_save_modifier_availability', { storeKey: selected?.store_key, payload: p }),
                payload, `Modifier: ${name}`
              ).then(onDone)}
            />
          )}
          {activeTab === 'fundraisers' && (
            <FundraisersTab
              currentStore={selected}
              stores={stores}
              log={log}
              isAuthError={isAuthError}
              onAuthRetry={() => handleAutoFetch(selected?.pos_store_number ?? null, selected?.store_key ?? null)}
            />
          )}
          {activeTab === 'coupons' && (
            <CouponsTab
              currentStore={selected}
              stores={stores}
              log={log}
            />
          )}
          {activeTab === 'schedules' && (
            <SchedulesTab
              currentStore={selected}
              stores={stores}
              log={log}
              isAuthError={isAuthError}
              onAuthRetry={() => handleAutoFetch(selected?.pos_store_number ?? null, selected?.store_key ?? null)}
            />
          )}
          {activeTab === 'transfers' && (
            <TransfersTab
              currentStore={selected}
              stores={stores}
              log={log}
              isAuthError={isAuthError}
              onAuthRetry={() => handleAutoFetch(selected?.pos_store_number ?? null, selected?.store_key ?? null)}
            />
          )}
        </div>
        )}
      </div>
      </div>
      <Toast toast={toast} />
    </>
  );
}
