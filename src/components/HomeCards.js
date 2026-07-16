import React from 'react';
import { Card } from './Card';
import { CardHeader } from './Card';
import { DraggableCard } from './DraggableCard';
import { ExtraLinksCard } from './ExtraLinksCard';
import { PrinterCardComponent } from './PrinterCards';
import { StoreSearchCardComponent } from './StoreSearchCard';
import { T } from '../constants/theme';

/**
 * Renders a single draggable home-view card by ID.
 * All App state is passed in as props so this module has zero closure over App state.
 */
export function renderCard(cardId, {
  // drag
  draggedCard, dragOverCard,
  handleDragStart, handleDragEnd, handleDragOver,
  handleDragEnter, handleDragLeave, handleDrop,
  // store search
  fetchStores, loadStoresFromCache, storesLoading, storesFetchError, setStoresFetchError,
  searchTerm, setSearchTerm, showDropdown, setShowDropdown,
  isDropdownToggled, setIsDropdownToggled,
  selectedStore, setSelectedStore, setSelectedStation, setVncText,
  clearSelection, filteredStores, handleStoreSelection, stores, hasStores,
  handleInputFocus, refreshSingleStore, storeRefreshing,
  // station tiles
  devices, selectedStation, vncText,
  handleStationSelection, stopContinuousPing, openExternalLink,
  // connection
  vncPassword, setVncPassword, vncLoading, vncResponse,
  sendVNC, ultraVncLoading, sendUConnect,
  // ping terminal
  pingLoading, pingHistory, pingStatus,
  // extra links
  codaByStore, uwuStores,
  // printer
  sendTestPage, printerIP, printLoading,
}, overrides = {}) {
  if (cardId === 'stationTiles' && (!selectedStore || !devices[selectedStore] || devices[selectedStore].length === 0)) return null;
  if (cardId === 'pingTerminal' && (!selectedStation || !vncText)) return null;
  if (cardId === 'printer' && !selectedStore) return null;

  const commonProps = {
    id: cardId,
    onDragStart: handleDragStart, onDragEnd: handleDragEnd,
    onDragOver: handleDragOver,  onDragEnter: handleDragEnter,
    onDragLeave: handleDragLeave, onDrop: handleDrop,
    isDragging: draggedCard === cardId,
    isDragOver: dragOverCard === cardId,
  };

  const clearX = (onClick) => (
    <div onClick={onClick}
      style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', fontSize: '1rem', color: T.rose, cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '20px', height: '20px', borderRadius: '50%', backgroundColor: T.roseSubtle, transition: 'background-color 0.2s, color 0.2s' }}
      onMouseEnter={e => { e.currentTarget.style.backgroundColor = T.roseBorder; }}
      onMouseLeave={e => { e.currentTarget.style.backgroundColor = T.roseSubtle; }}>
      ✕
    </div>
  );

  switch (cardId) {
    case 'storeSearch':
      return (
        <div key={cardId} style={{ position: 'relative', zIndex: 200 }}>
          <DraggableCard {...commonProps}>
            <StoreSearchCardComponent
              fetchStores={fetchStores} reloadFromCache={loadStoresFromCache}
              storesLoading={storesLoading} storesFetchError={storesFetchError}
              setStoresFetchError={setStoresFetchError} searchTerm={searchTerm}
              setSearchTerm={setSearchTerm} showDropdown={showDropdown}
              setShowDropdown={setShowDropdown} isDropdownToggled={isDropdownToggled}
              setIsDropdownToggled={setIsDropdownToggled} selectedStore={selectedStore}
              setSelectedStore={setSelectedStore} setSelectedStation={setSelectedStation}
              setVncText={setVncText} clearSelection={clearSelection}
              filteredStores={filteredStores} handleStoreSelection={handleStoreSelection}
              stores={stores} hasStores={hasStores} handleInputFocus={handleInputFocus}
              refreshSingleStore={refreshSingleStore} storeRefreshing={storeRefreshing}
              title={overrides.title} subtitle={overrides.subtitle} compact={overrides.compact}
            />
          </DraggableCard>
        </div>
      );

    case 'stationTiles':
      return (
        <DraggableCard key={cardId} {...commonProps}>
          <Card>
            <CardHeader title="Select Station" subtitle="Choose a target station tile to auto-fill IP" />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '10px' }}>
              {devices[selectedStore].map((station, idx) => {
                const isSelected = selectedStation === station.name;
                const isAdmin = /admin/i.test(station.name);
                return (
                  <button key={idx} onClick={() => handleStationSelection(station.name)}
                    style={{
                      padding: '12px 10px', borderRadius: '12px',
                      border: isSelected
                        ? `1px solid ${isAdmin ? T.roseBorder : T.borderHi}`
                        : `1px solid ${isAdmin ? T.roseSubtle : T.border}`,
                      background: isSelected
                        ? (isAdmin ? T.roseSubtle : T.glow)
                        : T.card2,
                      color: isSelected
                        ? (isAdmin ? T.rose : T.accent)
                        : (isAdmin ? T.rose : T.text),
                      fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer', textAlign: 'left',
                      display: 'flex', flexDirection: 'column', gap: '4px',
                      transition: 'background 0.15s, transform 0.1s, border-color 0.15s, box-shadow 0.15s',
                      boxShadow: isSelected
                        ? `0 10px 25px ${isAdmin ? 'rgba(224,92,106,0.3)' : 'rgba(0,196,180,0.25)'}`
                        : 'none',
                    }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                      <span>{station.deviceName}</span>
                      {station.dashboardUrl && (
                        <span title="Open in Meraki Dashboard"
                          onClick={e => { e.stopPropagation(); openExternalLink(station.dashboardUrl); }}
                          style={{ fontSize: '0.9rem', opacity: 0.75, cursor: 'pointer', padding: '2px 4px', borderRadius: '999px' }}>
                          🔗
                        </span>
                      )}
                    </div>
                    <span style={{ fontSize: '0.7rem', opacity: 0.5 }}>
                      {station.deviceIP ? `.${station.deviceIP.split('.').pop()}` : 'VLAN ' + (station.vlan || '—')}
                    </span>
                  </button>
                );
              })}
            </div>
            {selectedStation && (
              <div style={{ marginTop: '4px', padding: '10px 12px', borderRadius: '10px', backgroundColor: T.card2, border: `0.5px solid ${T.borderMed}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.85rem', color: T.text }}>
                <div><strong>Selected:</strong> {selectedStation} → <code>{vncText}</code></div>
                <button onClick={() => { setSelectedStation(''); setVncText(''); stopContinuousPing(); }}
                  style={{ border: 'none', backgroundColor: T.rose, color: 'white', borderRadius: '999px', padding: '4px 10px', fontSize: '0.75rem', cursor: 'pointer' }}>
                  ✕ Clear
                </button>
              </div>
            )}
          </Card>
        </DraggableCard>
      );

    case 'appliances':
      return (
        <DraggableCard key={cardId} {...commonProps}>
          <Card>
            <CardHeader title="Appliances" subtitle="Meraki Appliance Info" />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '10px' }}>
              {selectedStore && stores[selectedStore] ? (
                [{ key: 'firewall', label: 'Firewall', url: stores[selectedStore].firewallUrl },
                 { key: 'switch',   label: 'Switch',   url: stores[selectedStore].switchUrl }]
                  .filter(l => !!l.url)
                  .map(link => (
                    <button key={link.key} onClick={() => openExternalLink(link.url)}
                      style={{ padding: '12px 10px', borderRadius: '12px', border: `1px solid ${T.border}`, background: T.card2, color: T.text, fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                      <span>{link.label}</span>
                    </button>
                  ))
              ) : (
                [{ key: 'firewall', label: 'Firewall' }, { key: 'switch', label: 'Switch' }].map(item => (
                  <button key={item.key} disabled
                    style={{ padding: '12px 10px', borderRadius: '12px', border: `1px solid ${T.border}`, background: T.surface, color: T.dim, fontSize: '0.85rem', fontWeight: 600, cursor: 'not-allowed', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                    <span>{item.label}</span>
                  </button>
                ))
              )}
            </div>
          </Card>
        </DraggableCard>
      );

    case 'extraLinks':
      return (
        <DraggableCard key={cardId} {...commonProps}>
          <ExtraLinksCard selectedStore={selectedStore} codaByStore={codaByStore} uwuStores={uwuStores} openExternalLink={openExternalLink} />
        </DraggableCard>
      );

    case 'connection':
      return (
        <DraggableCard key={cardId} {...commonProps}>
          <Card style={{ gap: '12px' }}>
            <CardHeader title="Connection" subtitle={selectedStation ? 'Auto-filled from station selection' : 'Enter IP and password'} />
            {/* IP */}
            <div>
              <div style={{ fontSize: '0.7rem', fontWeight: 600, color: T.muted, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '5px' }}>IP Address</div>
              <div style={{ position: 'relative', width: '100%' }}>
                <input type="text" value={vncText} onChange={e => setVncText(e.target.value)}
                  placeholder="Enter IP manually or select a station"
                  style={{ width: '100%', padding: '10px 40px 10px 12px', borderRadius: '10px', border: `1px solid ${T.border}`, fontSize: '0.95rem', backgroundColor: selectedStation ? T.card2 : T.bg, color: T.text, outline: 'none', transition: 'border-color 0.2s', boxSizing: 'border-box' }}
                  onFocus={e => (e.target.style.borderColor = T.borderHi)}
                  onBlur={e => (e.target.style.borderColor = T.border)} />
                {vncText && clearX(() => { setVncText(''); setSelectedStation(''); stopContinuousPing(); })}
              </div>
            </div>
            {/* Password */}
            <div>
              <div style={{ fontSize: '0.7rem', fontWeight: 600, color: T.muted, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '5px' }}>Password</div>
              <div style={{ position: 'relative', width: '100%' }}>
                <input type="password" value={vncPassword} onChange={e => setVncPassword(e.target.value)}
                  placeholder="Leave blank to use station default"
                  style={{ width: '100%', padding: '10px 40px 10px 12px', borderRadius: '10px', border: `1px solid ${T.border}`, fontSize: '0.95rem', backgroundColor: T.bg, color: T.text, outline: 'none', transition: 'border-color 0.2s', boxSizing: 'border-box' }}
                  onFocus={e => (e.target.style.borderColor = T.borderHi)}
                  onBlur={e => (e.target.style.borderColor = T.border)} />
                {vncPassword && clearX(() => setVncPassword(''))}
              </div>
            </div>
          </Card>
        </DraggableCard>
      );

    case 'connect': {
      const busy = vncLoading || ultraVncLoading;
      const canConnect = !!vncText && !busy;
      return (
        <DraggableCard key={cardId} {...commonProps}>
          <div style={{ display: 'flex', gap: '10px' }}>
            <button onClick={sendVNC} disabled={!canConnect}
              style={{ flex: 1, padding: '14px 16px', borderRadius: '14px', border: 'none', backgroundColor: canConnect ? T.accent : T.card2, color: canConnect ? '#05181A' : T.muted, fontSize: '1rem', fontWeight: 600, cursor: canConnect ? 'pointer' : 'not-allowed', transition: 'background-color 0.2s, box-shadow 0.2s', boxShadow: canConnect ? 'rgba(0,196,180,0.35) 0 8px 24px' : 'none' }}>
              {vncLoading ? 'Launching…' : 'Connect'}
            </button>
            <button onClick={sendUConnect} disabled={!canConnect}
              style={{ flex: 1, padding: '14px 16px', borderRadius: '14px', border: `1px solid ${canConnect ? T.borderHi : T.border}`, backgroundColor: T.surface, color: canConnect ? T.navyHi : T.muted, fontSize: '1rem', fontWeight: 600, cursor: canConnect ? 'pointer' : 'not-allowed', transition: 'background-color 0.2s, border-color 0.2s' }}>
              {ultraVncLoading ? 'Launching…' : 'UConnect'}
            </button>
          </div>
        </DraggableCard>
      );
    }

    case 'pingTerminal': {
      const pingRows = (maxH) => (
        pingHistory.length > 0 ? (
          <div style={{ lineHeight: 1.4, whiteSpace: 'pre-wrap', maxHeight: maxH, overflowY: 'auto' }}>
            {pingHistory.map((ping, i) => (
              <div key={`${ping.sequence}-${i}`} style={{ color: ping.success ? T.green : T.rose, marginBottom: '2px' }}>
                {ping.success
                  ? `${new Date().toLocaleTimeString()}: 64 bytes from ${ping.ipAddress}: icmp_seq=${ping.sequence} ttl=125 time=${ping.time}`
                  : `Request timeout for icmp_seq ${ping.sequence}`}
              </div>
            ))}
          </div>
        ) : (
          <div style={{ color: T.muted, fontStyle: 'italic' }}>{pingStatus || 'Waiting for ping results…'}</div>
        )
      );
      return (
        <DraggableCard key={cardId} {...commonProps}>
          <Card style={{ backgroundColor: T.bg, border: `0.5px solid ${T.border}`, padding: '14px 16px', gap: '8px', fontFamily: 'monospace', fontSize: '0.8rem', color: T.green }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: T.text, fontWeight: 600 }}>
              <span>ping {vncText}</span>
              {pingLoading && <span style={{ fontSize: '0.75rem', opacity: 0.7 }}>starting…</span>}
            </div>
            {pingRows(undefined)}
            {pingHistory.length > 0 && <div style={{ marginTop: '4px', paddingTop: '6px', borderTop: `0.5px solid ${T.border}`, fontSize: '0.75rem', color: T.muted }}>{pingStatus}</div>}
          </Card>
        </DraggableCard>
      );
    }

    case 'vncResponse':
      return (
        <DraggableCard key={cardId} {...commonProps}>
          <Card>
            <CardHeader title="Status" subtitle="Connection status and ping results" />
            {selectedStation && vncText ? (
              <Card style={{ backgroundColor: T.bg, border: `0.5px solid ${T.border}`, padding: '14px 16px', gap: '8px', fontFamily: 'monospace', fontSize: '0.8rem', color: T.green }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: T.text, fontWeight: 600 }}>
                  <span>ping {vncText}</span>
                  {pingLoading && <span style={{ fontSize: '0.75rem', opacity: 0.7 }}>starting…</span>}
                </div>
                <div style={{ lineHeight: 1.4, whiteSpace: 'pre-wrap', maxHeight: '120px', overflowY: 'auto' }}>
                  {pingHistory.length > 0 ? pingHistory.map((ping, i) => (
                    <div key={`${ping.sequence}-${i}`} style={{ color: ping.success ? T.green : T.rose, marginBottom: '2px' }}>
                      {ping.success
                        ? `${new Date().toLocaleTimeString()}: 64 bytes from ${ping.ipAddress}: icmp_seq=${ping.sequence} ttl=125 time=${ping.time}`
                        : `Request timeout for icmp_seq ${ping.sequence}`}
                    </div>
                  )) : <div style={{ color: T.muted, fontStyle: 'italic' }}>{pingStatus || 'Waiting for ping results…'}</div>}
                </div>
                {pingHistory.length > 0 && <div style={{ marginTop: '4px', paddingTop: '6px', borderTop: `0.5px solid ${T.border}`, fontSize: '0.75rem', color: T.muted }}>{pingStatus}</div>}
              </Card>
            ) : vncResponse ? (
              <div style={{ backgroundColor: T.bg, border: `0.5px solid ${T.border}`, borderRadius: '10px', padding: '14px 16px', fontFamily: 'monospace', fontSize: '0.8rem', color: T.text, whiteSpace: 'pre-wrap', minHeight: '120px', maxHeight: '220px', overflowY: 'auto' }}>
                {vncResponse}
              </div>
            ) : (
              <div style={{ backgroundColor: T.bg, border: `0.5px solid ${T.border}`, borderRadius: '10px', padding: '14px 16px', fontFamily: 'monospace', fontSize: '0.8rem', color: T.muted, fontStyle: 'italic', minHeight: '120px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                No activity yet. Select a store and station to see status updates.
              </div>
            )}
          </Card>
        </DraggableCard>
      );

    case 'printer':
      return (
        <DraggableCard key={cardId} {...commonProps}>
          <PrinterCardComponent sendTestPage={sendTestPage} printerIP={printerIP} printLoading={printLoading} />
        </DraggableCard>
      );

    default:
      return null;
  }
}
