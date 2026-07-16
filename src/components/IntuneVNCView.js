import { useState } from 'react';
import { Card } from './Card';
import { CardHeader } from './Card';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';
import { EmptyState, Spinner, CountPill } from './ModuleKit';

/**
 * IntuneVNCView
 *
 * Left column  — network list with search + refresh controls
 * Right column — Windows device table (description / IP / MAC) + VNC connect + Appliances
 */
export function IntuneVNCView({
  intuneNetworks,       // { [network_number]: { network_name, location, devices: [...], network_base_url, firewall_dashboard_url, switch_dashboard_url, ... } }
  fetchLoading,
  fetchError,
  selectedNetwork,
  setSelectedNetwork,
  selectedDevice,       // { description, ip, mac, client_id } | null
  onDeviceSelect,       // (dev) => void — starts ping on select
  password,
  setPassword,
  ipOverride,
  setIpOverride,
  vncLoading,
  sendVNC,
  uConnectLoading,
  sendUConnect,
  networkRefreshing,
  refreshNetwork,
  onFullRefresh,
  openExternalLink,     // (url) => void
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const color = colorForKey('IntuneVNC');

  const networkList = Object.values(intuneNetworks).sort((a, b) =>
    a.network_number.localeCompare(b.network_number)
  );

  const filtered = networkList.filter((n) => {
    const q = searchTerm.toLowerCase();
    return (
      n.network_number.toLowerCase().includes(q) ||
      n.location.toLowerCase().includes(q) ||
      n.network_name.toLowerCase().includes(q)
    );
  });

  const selectedNet = selectedNetwork ? intuneNetworks[selectedNetwork] : null;
  const devices = selectedNet?.devices ?? [];

  const hasNetworks = networkList.length > 0;

  const buildClientUrl = (dev) => {
    const base = selectedNet?.network_base_url;
    const id   = dev?.client_id;
    if (!base || !id) {
      console.log('[IntuneVNC] buildClientUrl missing:', { network_base_url: base, client_id: id, dev });
      return null;
    }
    return `${base}/manage/clients/${id}/overview?eventsIncluded=authentication%2Cdhcp%2Cdns%2Capplication`;
  };

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: window.innerWidth < 768 ? '1fr' : '1fr 1fr',
        gap: '20px',
        alignItems: 'start',
        width: '100%',
        maxWidth: '100%',
        boxSizing: 'border-box',
      }}
    >
      {/* ── LEFT COLUMN — network list ─────────────────────────────────────── */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
        <Card>
          <CardHeader
            title="Intune Networks"
            subtitle="Select a network to see Windows devices"
          />

          {/* Action row */}
          <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
            <button
              onClick={onFullRefresh}
              disabled={fetchLoading}
              className="es-press"
              style={{
                flex: 1,
                padding: '8px 12px',
                borderRadius: '10px',
                border: 'none',
                background: color,
                color: '#05181A',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: fetchLoading ? 'not-allowed' : 'pointer',
                opacity: fetchLoading ? 0.5 : 1,
              }}
            >
              {fetchLoading ? 'Fetching…' : 'Refresh All'}
            </button>

            {selectedNetwork && (
              <button
                onClick={refreshNetwork}
                disabled={networkRefreshing}
                className="es-press"
                style={{
                  flex: 1,
                  padding: '8px 12px',
                  borderRadius: '10px',
                  border: 'none',
                  background: color,
                  color: '#05181A',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: networkRefreshing ? 'not-allowed' : 'pointer',
                  opacity: networkRefreshing ? 0.5 : 1,
                }}
              >
                {networkRefreshing ? 'Refreshing…' : `Refresh ${selectedNetwork}`}
              </button>
            )}
          </div>

          {/* Error */}
          {fetchError && (
            <div style={{ color: T.rose, fontSize: '0.8rem', marginBottom: '8px' }}>
              {fetchError}
            </div>
          )}

          {/* Search */}
          {hasNetworks && (
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search by number or location…"
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: '10px',
                border: `1px solid ${T.border}`,
                background: T.bg,
                color: T.text,
                fontSize: '0.85rem',
                outline: 'none',
                boxSizing: 'border-box',
                marginBottom: '10px',
              }}
            />
          )}

          {/* Network tiles */}
          {!hasNetworks && fetchLoading ? (
            <Spinner color={color} label="Fetching networks…" />
          ) : !hasNetworks ? (
            <EmptyState
              color={color}
              icon="◐"
              title="No Intune networks found"
              hint="Click Refresh All to fetch."
            />
          ) : (
            <div className="es-stagger" style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '420px', overflowY: 'auto' }}>
              {filtered.map((net) => {
                const isSelected = selectedNetwork === net.network_number;
                return (
                  <button
                    key={net.network_number}
                    onClick={() => setSelectedNetwork(net.network_number)}
                    style={{
                      padding: '10px 14px',
                      borderRadius: '10px',
                      border: isSelected
                        ? `1px solid ${color}`
                        : `1px solid ${T.border}`,
                      background: isSelected ? `${color}1f` : T.card2,
                      color: isSelected ? color : T.text,
                      textAlign: 'left',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: '0.85rem',
                      fontWeight: isSelected ? 600 : 400,
                      boxShadow: isSelected ? `0 4px 14px ${color}33` : 'none',
                      transition: 'background 0.15s, border-color 0.15s, transform 0.15s, box-shadow 0.15s',
                    }}
                    onMouseEnter={(e) => {
                      if (isSelected) return;
                      e.currentTarget.style.transform = 'translateY(-2px)';
                      e.currentTarget.style.borderColor = color;
                      e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`;
                    }}
                    onMouseLeave={(e) => {
                      if (isSelected) return;
                      e.currentTarget.style.transform = 'translateY(0)';
                      e.currentTarget.style.borderColor = T.border;
                      e.currentTarget.style.boxShadow = 'none';
                    }}
                  >
                    <span>
                      <span style={{ fontWeight: 700 }}>{net.network_number}</span>
                      {' — '}
                      {net.location}
                    </span>
                    <CountPill color={isSelected ? color : T.muted}>
                      {net.devices.length} device{net.devices.length !== 1 ? 's' : ''}
                    </CountPill>
                  </button>
                );
              })}
              {filtered.length === 0 && searchTerm && (
                <div style={{ color: T.muted, fontSize: '0.8rem', padding: '8px 0' }}>
                  No networks match "{searchTerm}"
                </div>
              )}
            </div>
          )}
        </Card>
      </div>

      {/* ── RIGHT COLUMN — device list + connect + appliances ──────────────── */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
        {selectedNet ? (
          <>
            {/* Device list */}
            <Card>
              <CardHeader
                title={`${selectedNet.network_number} — ${selectedNet.location}`}
                subtitle="Windows devices — select one to connect"
              />
              {devices.length === 0 ? (
                <EmptyState
                  color={color}
                  icon="◐"
                  title="No Windows devices"
                  hint="No Windows devices found in this network."
                />
              ) : (
                <div className="es-stagger" style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '360px', overflowY: 'auto' }}>
                  {/* Header row */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 120px 130px 28px',
                      gap: '8px',
                      padding: '6px 10px',
                      fontSize: '0.7rem',
                      fontWeight: 700,
                      color: T.muted,
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                      borderBottom: `1px solid ${T.border}`,
                      marginBottom: '4px',
                    }}
                  >
                    <span>Description</span>
                    <span>IP Address</span>
                    <span>MAC</span>
                    <span></span>
                  </div>

                  {devices.map((dev, idx) => {
                    const isSelected =
                      selectedDevice?.mac === dev.mac && selectedDevice?.ip === dev.ip;
                    const clientUrl = buildClientUrl(dev);
                    return (
                      <div
                        key={idx}
                        role="button"
                        tabIndex={0}
                        onClick={() => onDeviceSelect(dev)}
                        onKeyDown={(e) => e.key === 'Enter' && onDeviceSelect(dev)}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 120px 130px 28px',
                          gap: '8px',
                          alignItems: 'center',
                          padding: '8px 10px',
                          borderRadius: '8px',
                          border: isSelected
                            ? `1px solid ${color}`
                            : `1px solid ${T.border}`,
                          background: isSelected ? `${color}1f` : T.card2,
                          color: isSelected ? color : T.text,
                          fontSize: '0.8rem',
                          textAlign: 'left',
                          cursor: 'pointer',
                          transition: 'background 0.12s, border-color 0.12s, transform 0.12s, box-shadow 0.12s',
                          boxShadow: isSelected ? `0 2px 8px ${color}26` : 'none',
                        }}
                        onMouseEnter={(e) => {
                          if (isSelected) return;
                          e.currentTarget.style.transform = 'translateY(-2px)';
                          e.currentTarget.style.borderColor = color;
                          e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`;
                        }}
                        onMouseLeave={(e) => {
                          if (isSelected) return;
                          e.currentTarget.style.transform = 'translateY(0)';
                          e.currentTarget.style.borderColor = T.border;
                          e.currentTarget.style.boxShadow = 'none';
                        }}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            fontWeight: isSelected ? 600 : 400,
                          }}
                          title={dev.description}
                        >
                          {dev.description || '—'}
                        </span>
                        <span style={{ fontFamily: 'monospace', fontSize: '0.78rem' }}>
                          {dev.ip}
                        </span>
                        <span
                          style={{
                            fontFamily: 'monospace',
                            fontSize: '0.75rem',
                            color: isSelected ? color : T.muted,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={dev.mac}
                        >
                          {dev.mac}
                        </span>

                        {/* Chain icon — 4th column, inside the row */}
                        <button
                          onClick={(e) => { e.stopPropagation(); clientUrl && openExternalLink(clientUrl); }}
                          disabled={!clientUrl}
                          title={clientUrl ? 'Open in Meraki dashboard' : 'No Meraki URL available'}
                          style={{
                            padding: '4px',
                            borderRadius: '5px',
                            border: 'none',
                            background: 'transparent',
                            color: clientUrl ? T.muted : T.dim,
                            fontSize: '0.8rem',
                            cursor: clientUrl ? 'pointer' : 'default',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            transition: 'color 0.12s',
                          }}
                          onMouseEnter={(e) => { if (clientUrl) e.currentTarget.style.color = color; }}
                          onMouseLeave={(e) => { if (clientUrl) e.currentTarget.style.color = T.muted; }}
                        >
                          🔗
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            {/* Connect card */}
            <Card style={{ gap: '12px' }}>
              <CardHeader
                title="Connect"
                subtitle={
                  ipOverride.trim()
                    ? `${ipOverride.trim()} (override)`
                    : selectedDevice
                    ? `${selectedDevice.description} — ${selectedDevice.ip}`
                    : 'Select a device above'
                }
              />

              {/* Password */}
              <div>
                <div
                  style={{
                    fontSize: '0.7rem',
                    fontWeight: 600,
                    color: T.muted,
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                    marginBottom: '5px',
                  }}
                >
                  Password
                </div>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Leave blank for default (storesales)"
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: `1px solid ${T.border}`,
                    background: T.bg,
                    color: T.text,
                    fontSize: '0.9rem',
                    outline: 'none',
                    boxSizing: 'border-box',
                  }}
                />
              </div>

              {/* IP override */}
              <div>
                <div style={{ fontSize: '0.7rem', fontWeight: 600, color: T.muted, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '5px' }}>
                  IP Override
                  {ipOverride.trim() && (
                    <span style={{ marginLeft: '8px', color: T.amber, fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>
                      overriding {selectedDevice?.ip || 'device IP'}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={ipOverride}
                  onChange={(e) => setIpOverride(e.target.value)}
                  placeholder={selectedDevice?.ip || 'e.g. 10.0.1.50'}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: `1px solid ${ipOverride.trim() ? T.amber : T.border}`,
                    background: T.bg,
                    color: T.text,
                    fontSize: '0.9rem',
                    outline: 'none',
                    boxSizing: 'border-box',
                    transition: 'border-color 0.15s',
                  }}
                />
              </div>

              {/* Connect buttons */}
              <div style={{ display: 'flex', gap: '10px' }}>
                {/* TightVNC — Connect */}
                {(() => {
                  const canConnect = !vncLoading && !uConnectLoading && (!!selectedDevice || !!ipOverride.trim());
                  return (
                    <button
                      onClick={sendVNC}
                      disabled={!canConnect}
                      className="es-press"
                      style={{
                        flex: 1,
                        padding: '13px 16px',
                        borderRadius: '12px',
                        border: 'none',
                        background: color,
                        color: '#05181A',
                        fontSize: '1rem',
                        fontWeight: 700,
                        cursor: canConnect ? 'pointer' : 'not-allowed',
                        opacity: canConnect ? 1 : 0.5,
                        transition: 'background 0.2s, opacity 0.2s',
                        boxShadow: canConnect ? `${color}59 0 8px 24px` : 'none',
                      }}
                    >
                      {vncLoading ? 'Launching…' : 'Connect'}
                    </button>
                  );
                })()}

                {/* UltraVNC — UConnect */}
                {(() => {
                  const canConnect = !vncLoading && !uConnectLoading && (!!selectedDevice || !!ipOverride.trim());
                  return (
                    <button
                      onClick={sendUConnect}
                      disabled={!canConnect}
                      title="Connect using UltraVNC (Windows only)"
                      style={{
                        flex: 1,
                        padding: '13px 16px',
                        borderRadius: '12px',
                        border: `1px solid ${canConnect ? T.borderMed : T.border}`,
                        background: canConnect ? T.surface : T.card2,
                        color: canConnect ? T.navyHi : T.muted,
                        fontSize: '1rem',
                        fontWeight: 700,
                        cursor: canConnect ? 'pointer' : 'not-allowed',
                        transition: 'background 0.2s, border-color 0.2s',
                      }}
                      onMouseEnter={e => { if (canConnect) { e.currentTarget.style.background = T.card2; e.currentTarget.style.borderColor = T.borderHi; } }}
                      onMouseLeave={e => { if (canConnect) { e.currentTarget.style.background = T.surface; e.currentTarget.style.borderColor = T.borderMed; } }}
                    >
                      {uConnectLoading ? 'Launching…' : 'UConnect'}
                    </button>
                  );
                })()}
              </div>
            </Card>

            {/* Appliances card */}
            <Card>
              <CardHeader title="Appliances" subtitle="Meraki Appliance Info" />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '10px' }}>
                {[
                  { key: 'firewall', label: 'Firewall', url: selectedNet.firewall_dashboard_url, online: selectedNet.firewall_online },
                  { key: 'switch',   label: 'Switch',   url: selectedNet.switch_dashboard_url,   online: selectedNet.switch_online },
                ].map((item) => (
                  <button
                    key={item.key}
                    onClick={() => item.url && openExternalLink(item.url)}
                    disabled={!item.url}
                    style={{
                      padding: '12px 10px',
                      borderRadius: '12px',
                      border: `1px solid ${item.url ? T.border : T.border}`,
                      background: item.url ? T.card2 : T.surface,
                      color: item.url ? T.text : T.dim,
                      fontSize: '0.85rem',
                      fontWeight: 600,
                      cursor: item.url ? 'pointer' : 'not-allowed',
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '4px',
                    }}
                  >
                    <span>{item.label}</span>
                    {item.url && (
                      <span
                        style={{
                          fontSize: '0.65rem',
                          fontWeight: 400,
                          color: item.online ? T.accent : T.muted,
                        }}
                      >
                        {item.online ? 'Online' : 'Offline'}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </Card>

          </>
        ) : (
          <Card>
            <EmptyState
              color={color}
              icon="◐"
              title="No network selected"
              hint="Select an Intune network to view devices."
            />
          </Card>
        )}
      </div>
    </div>
  );
}
