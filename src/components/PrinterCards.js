import React from 'react';
import { Card } from './Card';
import { CardHeader } from './Card';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';
import { EmptyState } from './ModuleKit';

export function PrinterCardComponent({ sendTestPage, printerIP, printLoading }) {
  const color = colorForKey('Printer');
  const disabled = printLoading || !printerIP;
  return (
    <Card>
      <CardHeader title="Printer" subtitle="Send a test print to the receipt printer" />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '10px' }}>
        <button
          className="es-press"
          onClick={() => sendTestPage(printerIP)}
          disabled={disabled}
          style={{
            padding: '12px 10px', borderRadius: '12px',
            border: `1px solid ${disabled ? T.border : color}`,
            background: disabled ? T.surface : color,
            color: disabled ? T.dim : '#05181A',
            fontSize: '0.85rem', fontWeight: 700,
            cursor: disabled ? 'not-allowed' : 'pointer',
            textAlign: 'center', transition: 'transform 0.1s, filter 0.15s, box-shadow 0.15s',
          }}
          onMouseEnter={(e) => {
            if (!disabled) {
              e.currentTarget.style.transform = 'translateY(-1px)';
              e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`;
            }
          }}
          onMouseLeave={(e) => {
            if (!disabled) {
              e.currentTarget.style.transform = 'translateY(0)';
              e.currentTarget.style.boxShadow = 'none';
            }
          }}
        >
          {printLoading ? 'Sending…' : 'Test Print'}
        </button>
      </div>
    </Card>
  );
}

export function SelectPrinterCardComponent({ selectedStore, devices, selectedPrinter, setSelectedPrinter, setPrinterIP, startPrinterPing, printerIP }) {
  const color = colorForKey('Printer');
  const printerOptions = [
    { id: 'dp1',     label: 'DP1',     lastOctet: '50' },
    { id: 'rp1',     label: 'RP1',     lastOctet: '51' },
    { id: 'cp1',     label: 'CP1',     lastOctet: '52' },
    { id: 'brother', label: 'Brother', lastOctet: '54' },
  ];

  const handlePrinterSelection = (printer) => {
    setSelectedPrinter(printer.id);
    if (selectedStore && devices[selectedStore] && devices[selectedStore].length > 0) {
      const firstDevice = devices[selectedStore][0];
      if (firstDevice && firstDevice.deviceIP) {
        const ipParts = firstDevice.deviceIP.split('.');
        if (ipParts.length === 4) {
          const printerFullIP = `${ipParts[0]}.${ipParts[1]}.${ipParts[2]}.${printer.lastOctet}`;
          setPrinterIP(printerFullIP);
          startPrinterPing(printerFullIP);
        }
      }
    }
  };

  return (
    <Card>
      <CardHeader title="Select Printer" subtitle="Choose a printer type" />
      {!selectedStore ? (
        <EmptyState color={color} icon="🖨" title="No store selected" hint="Pick a store first to choose a printer and auto-fill its IP." />
      ) : (
      <div className="es-stagger" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '10px' }}>
        {printerOptions.map((printer) => {
          const isSelected = selectedPrinter === printer.id;
          return (
            <button key={printer.id} className="es-press" onClick={() => handlePrinterSelection(printer)} disabled={!selectedStore}
              style={{
                padding: '12px 10px', borderRadius: '12px',
                border: isSelected ? `1px solid ${color}` : `1px solid ${T.border}`,
                background: isSelected ? `${color}1f` : T.card2,
                color: isSelected ? color : T.text,
                fontSize: '0.85rem', fontWeight: isSelected ? 700 : 600,
                cursor: 'pointer',
                textAlign: 'left', display: 'flex', flexDirection: 'column', gap: '4px',
                transition: 'transform 0.1s, border-color 0.15s, box-shadow 0.15s',
                boxShadow: isSelected ? `0 8px 20px ${color}22` : 'none',
              }}
              onMouseEnter={(e) => {
                if (!isSelected) {
                  e.currentTarget.style.transform = 'translateY(-2px)';
                  e.currentTarget.style.borderColor = color;
                  e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`;
                }
              }}
              onMouseLeave={(e) => {
                if (!isSelected) {
                  e.currentTarget.style.transform = 'translateY(0)';
                  e.currentTarget.style.borderColor = T.border;
                  e.currentTarget.style.boxShadow = 'none';
                }
              }}>
              <span>{printer.label}</span>
              <span style={{ fontSize: '0.7rem', opacity: 0.5 }}>.{printer.lastOctet}</span>
            </button>
          );
        })}
      </div>
      )}
      {selectedPrinter && (
        <div className="es-in" style={{ marginTop: '4px', padding: '10px 12px', borderRadius: '10px', backgroundColor: `${color}10`, border: `0.5px solid ${color}55`, display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.85rem', color: T.text }}>
          <div>
            <strong>Selected:</strong> {printerOptions.find(p => p.id === selectedPrinter)?.label} → <code>{printerIP}</code>
          </div>
          <button onClick={() => { setSelectedPrinter(''); setPrinterIP(''); }}
            style={{ border: 'none', backgroundColor: T.rose, color: 'white', borderRadius: '999px', padding: '4px 10px', fontSize: '0.75rem', cursor: 'pointer' }}>
            ✕ Clear
          </button>
        </div>
      )}
    </Card>
  );
}

export function PrinterIPCardComponent({ selectedPrinter, printerIP, setPrinterIP, printerPingInterval, stopPrinterPing, startPrinterPing }) {
  const color = colorForKey('Printer');
  return (
    <Card style={{ gap: '10px' }}>
      <CardHeader
        title="Printer IP Address"
        subtitle={selectedPrinter ? 'Auto-filled from printer selection' : 'Enter IP manually or select a printer'}
      />
      <div style={{ position: 'relative', width: '100%' }}>
        <input type="text" value={printerIP}
          onChange={(e) => { setPrinterIP(e.target.value); if (printerPingInterval) stopPrinterPing(); }}
          placeholder="Enter printer IP manually or select a printer"
          style={{ width: '100%', padding: '10px 40px 10px 12px', borderRadius: '10px', border: `1px solid ${T.border}`, fontSize: '0.95rem', backgroundColor: selectedPrinter ? T.card2 : T.bg, color: T.text, outline: 'none', transition: 'border-color 0.2s', boxSizing: 'border-box' }}
          onFocus={(e) => (e.target.style.borderColor = color)}
          onBlur={(e) => { e.target.style.borderColor = T.border; if (printerIP && /^(\d{1,3}\.){3}\d{1,3}$/.test(printerIP)) startPrinterPing(printerIP); }}
        />
        {printerIP && (
          <div onClick={() => { setPrinterIP(''); stopPrinterPing(); }}
            style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', fontSize: '1rem', color: T.rose, cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '20px', height: '20px', borderRadius: '50%', backgroundColor: T.roseSubtle, transition: 'background-color 0.2s, color 0.2s' }}
            onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = T.roseBorder; }}
            onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = T.roseSubtle; }}>
            ✕
          </div>
        )}
      </div>
    </Card>
  );
}
