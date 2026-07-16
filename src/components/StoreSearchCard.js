import React from 'react';
import { Card } from './Card';
import { CardHeader } from './Card';
import { T } from '../constants/theme';

export function StoreSearchCardComponent({
  fetchStores,
  reloadFromCache,
  storesLoading,
  storesFetchError,
  setStoresFetchError,
  searchTerm,
  setSearchTerm,
  showDropdown,
  setShowDropdown,
  isDropdownToggled,
  setIsDropdownToggled,
  selectedStore,
  setSelectedStore,
  setSelectedStation,
  setVncText,
  clearSelection,
  filteredStores,
  handleStoreSelection,
  stores,
  hasStores,
  handleInputFocus,
  refreshSingleStore,
  storeRefreshing,
  title = 'Select Store',
  subtitle = 'Browse or search store, then pick a station',
  compact = false, // slim single-row search (Ultra Store) — no header/chevron
}) {
  const anyLoading = storesLoading || storeRefreshing;
  const [refreshMenuOpen, setRefreshMenuOpen] = React.useState(false);

  return (
    <div style={{ position: 'relative' }}>
      {/* Chevron — pinned to top-right corner of the card (hidden in compact mode) */}
      {!compact && (
      <div style={{ position: 'absolute', top: '14px', right: '14px', zIndex: 10 }}>
        <button
          onClick={() => setRefreshMenuOpen(o => !o)}
          disabled={anyLoading}
          title="Refresh options"
          style={{
            width: '24px', height: '24px', border: 'none',
            backgroundColor: 'transparent',
            color: anyLoading ? T.dim : T.muted,
            cursor: anyLoading ? 'not-allowed' : 'pointer',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '0.85rem', padding: 0,
          }}
          onMouseEnter={e => { if (!anyLoading) e.currentTarget.style.color = T.text; }}
          onMouseLeave={e => { if (!anyLoading) e.currentTarget.style.color = T.muted; }}
        >
          ˄
        </button>

        {refreshMenuOpen && (
          <>
            <div onClick={() => setRefreshMenuOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 999 }} />
            <div style={{
              position: 'absolute', top: '28px', right: 0, zIndex: 1000,
              backgroundColor: T.surface, border: `0.5px solid ${T.borderMed}`,
              borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
              minWidth: '180px', overflow: 'hidden',
            }}>
              <button
                onClick={() => { setRefreshMenuOpen(false); reloadFromCache(); }}
                style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', borderBottom: `0.5px solid ${T.border}`, color: T.soft, fontSize: '0.82rem', textAlign: 'left', cursor: 'pointer', borderRadius: 0 }}
                onMouseEnter={e => { e.currentTarget.style.backgroundColor = T.hover; }}
                onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; }}
              >
                Reload from Cache
              </button>
              {selectedStore && (
                <button
                  onClick={() => { setRefreshMenuOpen(false); refreshSingleStore(); }}
                  style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', borderBottom: `0.5px solid ${T.border}`, color: T.soft, fontSize: '0.85rem', textAlign: 'left', cursor: 'pointer' }}
                  onMouseEnter={e => { e.currentTarget.style.backgroundColor = T.hover; }}
                  onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; }}
                >
                  Refetch Store #{selectedStore}
                </button>
              )}
              <button
                onClick={() => { setRefreshMenuOpen(false); fetchStores(); }}
                style={{ display: 'block', width: '100%', padding: '10px 16px', background: 'none', border: 'none', color: T.green, fontSize: '0.85rem', textAlign: 'left', cursor: 'pointer' }}
                onMouseEnter={e => { e.currentTarget.style.backgroundColor = T.hover; }}
                onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; }}
              >
                Refresh All Stores
              </button>
            </div>
          </>
        )}
      </div>
      )}

      <Card style={compact ? { padding: '10px 12px', gap: '8px' } : undefined}>
        {!compact && <CardHeader title={title} subtitle={subtitle} />}

        {storesLoading && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ width: '100%', height: '3px', borderRadius: '999px', background: T.card2, overflow: 'hidden' }}>
              <div style={{ height: '100%', width: '30%', borderRadius: '999px', background: `linear-gradient(90deg, ${T.accent}, ${T.soft})`, animation: 'fetchSlide 1.4s ease-in-out infinite' }} />
            </div>
            <span style={{ fontSize: '0.75rem', color: T.soft, letterSpacing: '0.03em' }}>
              Fetching stores{Object.keys(stores).length > 0 ? ` — ${Object.keys(stores).length} loaded so far…` : '…'}
            </span>
          </div>
        )}

        {storesFetchError && !storesLoading && (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '12px 14px', borderRadius: '10px', background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}` }}>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 600, color: T.rose }}>Store fetch failed</span>
              <span style={{ fontSize: '0.78rem', color: T.rose, wordBreak: 'break-word' }}>{storesFetchError}</span>
              <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
                <button onClick={fetchStores} style={{ padding: '5px 12px', borderRadius: '8px', border: 'none', background: T.rose, color: '#fff', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer' }}>Retry</button>
                <button onClick={() => setStoresFetchError(null)} style={{ padding: '5px 12px', borderRadius: '8px', border: `0.5px solid ${T.roseBorder}`, background: 'transparent', color: T.rose, fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer' }}>Dismiss</button>
              </div>
            </div>
          </div>
        )}

        <div className="search-container" style={{ position: 'relative', width: '100%' }}>
          <input
            type="text"
            value={searchTerm}
            onChange={e => {
              setSearchTerm(e.target.value);
              setShowDropdown(true);
              setIsDropdownToggled(false);
              if (e.target.value === '') {
                setSelectedStore('');
                setSelectedStation('');
                setVncText('');
              }
            }}
            onFocus={e => {
              handleInputFocus();
              setShowDropdown(true);
              e.target.style.borderColor = T.borderHi;
              if (selectedStore) setSearchTerm('');
            }}
            onBlur={e => {
              e.target.style.borderColor = '';
              if (selectedStore) {
                setTimeout(() => {
                  setSearchTerm(`${selectedStore} - ${stores[selectedStore]?.name ?? ''}`);
                }, 150);
              }
            }}
            placeholder={selectedStore ? searchTerm : 'Browse or Type store number/name'}
            autoComplete="off"
            style={{
              width: '100%', padding: '10px 70px 10px 12px', borderRadius: '10px',
              border: `1px solid ${T.border}`, fontSize: '0.95rem', outline: 'none',
              backgroundColor: selectedStore ? T.card2 : T.bg,
              color: T.text, transition: 'border-color 0.2s, background-color 0.2s',
              boxSizing: 'border-box',
            }}
          />

          {selectedStore && (
            <div onClick={clearSelection}
              style={{ position: 'absolute', right: '42px', top: '50%', transform: 'translateY(-50%)', fontSize: '1rem', color: T.rose, cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '20px', height: '20px', borderRadius: '50%', backgroundColor: T.roseSubtle, transition: 'background-color 0.2s, color 0.2s' }}
              onMouseEnter={e => { e.currentTarget.style.backgroundColor = T.roseBorder; }}
              onMouseLeave={e => { e.currentTarget.style.backgroundColor = T.roseSubtle; }}
            >
              ✕
            </div>
          )}

          <div style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', fontSize: '0.9rem', color: T.muted, cursor: 'pointer', userSelect: 'none' }}
            onMouseDown={e => {
              e.preventDefault();
              const next = !showDropdown;
              setShowDropdown(next);
              setIsDropdownToggled(next);
            }}
          >
            {showDropdown ? '▲' : '▼'}
          </div>

          {showDropdown && (
            <div style={{ position: 'absolute', marginTop: '6px', left: 0, right: 0, maxHeight: '260px', overflowY: 'auto', overflowX: 'hidden', backgroundColor: T.bg, borderRadius: '10px', border: `0.5px solid ${T.border}`, boxShadow: '0 18px 40px rgba(8,14,24,0.85)', boxSizing: 'border-box', zIndex: 9999 }}>
              {searchTerm && !storesLoading && (
                <div style={{ padding: '8px 12px', fontSize: '0.8rem', color: T.muted, borderBottom: `0.5px solid ${T.border}` }}>
                  {filteredStores.length} store(s) matching "{searchTerm}"
                </div>
              )}
              {storesLoading && !hasStores ? (
                <div style={{ padding: '14px', fontSize: '0.85rem', textAlign: 'center', color: T.muted }}>Loading stores...</div>
              ) : filteredStores.length > 0 ? (
                filteredStores.map(([storeId, storeData]) => (
                  <div key={storeId}
                    onMouseDown={() => handleStoreSelection(storeId, storeData.name)}
                    style={{ padding: '10px 12px', cursor: 'pointer', borderBottom: `0.5px solid ${T.border}`, backgroundColor: selectedStore === storeId ? T.card2 : 'transparent', transition: 'background-color 0.15s' }}
                    onMouseEnter={e => { e.currentTarget.style.backgroundColor = selectedStore === storeId ? T.card2 : T.hover; }}
                    onMouseLeave={e => { e.currentTarget.style.backgroundColor = selectedStore === storeId ? T.card2 : 'transparent'; }}
                  >
                    <div style={{ fontWeight: 600, color: selectedStore === storeId ? T.accent : T.text, marginBottom: '2px', fontSize: '0.9rem' }}>
                      {storeId} — {storeData.name}
                    </div>
                    <div style={{ fontSize: '0.8rem', color: T.muted }}>
                      Network: {storeData.network_name}
                      {storeData.old_store_number && ` · Old #: ${storeData.old_store_number}`}
                    </div>
                  </div>
                ))
              ) : (
                <div style={{ padding: '14px', fontSize: '0.85rem', textAlign: 'center', color: T.muted }}>
                  {searchTerm ? `No stores found for "${searchTerm}"` : 'No stores available'}
                </div>
              )}
              {!storesLoading && !searchTerm && Object.keys(stores).length > 0 && (
                <div style={{ padding: '8px 12px', fontSize: '0.75rem', color: T.muted, borderTop: `0.5px solid ${T.border}`, textAlign: 'center' }}>
                  {Object.keys(stores).length} stores total
                </div>
              )}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
