import React, { useState, useMemo } from 'react';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';

// ── Printer Deploy (Brother L2640DW / IPP) ──────────────────────────────────────
// CONTAINED FEATURE — Option A: script generator.
//
// Constraints (see project memory): endpoints are reachable ONLY over UltraVNC,
// the logged-in account is a standard user, and there are ~800 boxes with no
// management plane. There is no silent remote-exec channel. So Option A makes the
// MANUAL path fast + foolproof: generate the exact, idempotent PowerShell from
// docs/brother-l2640dw-ipp-deploy.md with the IP/name pre-filled, the operator
// VNCs in, opens an elevated PowerShell (admin creds), and pastes.
//
// Flip this to false to hide the card everywhere it's rendered.
export const PRINTER_DEPLOY_ENABLED = true;

const DEFAULT_PRINTER_NAME = 'Brother L2640DW';
const IPP_DRIVER = 'Microsoft IPP Class Driver';

/**
 * Build the consolidated, idempotent install script (discovery → IP fallback →
 * verify). Mirrors the "Consolidated script" section of the runbook, with
 * $PrinterIP / $PrinterName pre-filled so there's nothing to edit on the box.
 */
function buildDeployScript(printerIP, printerName) {
  const ip = printerIP || '<PRINTER_IP>';
  const name = printerName || DEFAULT_PRINTER_NAME;
  return `#requires -RunAsAdministrator
$ErrorActionPreference = "Stop"

$PrinterIP   = "${ip}"
$PrinterName = "${name}"
$DriverName  = "${IPP_DRIVER}"
$PortName    = "IPP_$PrinterIP"

function Test-Printer { (Get-Printer -Name $PrinterName -ErrorAction SilentlyContinue) -ne $null }

Write-Host "Reachability check $PrinterIP:631 ..." -NoNewline
$reach = Test-NetConnection -ComputerName $PrinterIP -Port 631 -WarningAction SilentlyContinue
if (-not $reach.TcpTestSucceeded) {
    Write-Warning " FAILED - printer not reachable on IPP. Check IP/firewall/subnet."
    return
}
Write-Host " ok"

try {
    if (-not (Get-PrinterPort   -Name $PortName   -ErrorAction SilentlyContinue)) { Add-PrinterPort   -Name $PortName -PrinterHostAddress $PrinterIP }
    if (-not (Get-PrinterDriver -Name $DriverName -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name $DriverName }
    if (-not (Test-Printer)) { Add-Printer -Name $PrinterName -DriverName $DriverName -PortName $PortName }

    if (Test-Printer) {
        Write-Host "SUCCESS: '$PrinterName' installed via $DriverName on $PortName" -ForegroundColor Green
    } else {
        throw "Printer object not created."
    }
} catch {
    Write-Warning "Install failed: $($_.Exception.Message)"
}`;
}

const btn = (enabled) => ({
  padding: '12px 10px', borderRadius: '12px',
  border: `1px solid ${T.border}`,
  background: enabled ? T.card2 : T.surface,
  color: enabled ? T.text : T.dim,
  fontSize: '0.85rem', fontWeight: 600,
  cursor: enabled ? 'pointer' : 'not-allowed',
});

/**
 * Option A deploy card. Generates the pre-filled install script for the selected
 * printer and copies it to the clipboard, ready to paste into an elevated
 * PowerShell over a VNC session.
 *
 * Props:
 *   printerIP   — the Brother printer's IP (e.g. the .54 from PrinterCards).
 *   printerName — optional display name; defaults to "Brother L2640DW".
 */
export function PrinterDeployCard({ printerIP = '', printerName = DEFAULT_PRINTER_NAME }) {
  const [copied, setCopied] = useState(false);
  const [name, setName] = useState(printerName);

  const validIP = /^(\d{1,3}\.){3}\d{1,3}$/.test((printerIP || '').trim());
  const script = useMemo(() => buildDeployScript(printerIP.trim(), name.trim()), [printerIP, name]);

  const copy = async () => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(script);
      } else {
        // Fallback for older webviews.
        const ta = document.createElement('textarea');
        ta.value = script; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Card style={{ gap: '12px' }}>
      <CardHeader
        title="Printer Deploy — Install Script"
        subtitle="Generate the elevated PowerShell to install this printer (driverless IPP)"
      />

      {!validIP && (
        <div style={{ padding: '10px 12px', borderRadius: '10px', background: T.roseSubtle, color: T.rose, fontSize: '0.8rem', border: `1px solid ${T.roseBorder}` }}>
          Select a printer / enter a valid printer IP first.
        </div>
      )}

      <label style={{ fontSize: '0.75rem', color: T.dim, fontWeight: 600 }}>Printer name (as users will see it)</label>
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={DEFAULT_PRINTER_NAME}
        style={{
          width: '100%', padding: '10px 12px', borderRadius: '10px',
          border: `1px solid ${T.border}`, fontSize: '0.95rem',
          backgroundColor: T.bg, color: T.text, outline: 'none', boxSizing: 'border-box',
        }}
        onFocus={(e) => (e.target.style.borderColor = T.borderHi)}
        onBlur={(e) => (e.target.style.borderColor = T.border)}
      />

      <pre style={{
        margin: 0, padding: '12px', borderRadius: '10px', background: T.bg,
        border: `1px solid ${T.borderMed}`, color: T.text, fontSize: '0.72rem',
        lineHeight: 1.45, overflowX: 'auto', maxHeight: '260px', overflowY: 'auto',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', whiteSpace: 'pre',
      }}>
        {script}
      </pre>

      <button onClick={copy} disabled={!validIP} style={btn(validIP)}>
        {copied ? '✓ Copied — paste into elevated PowerShell' : 'Copy install script'}
      </button>

      <div style={{ fontSize: '0.72rem', color: T.dim, lineHeight: 1.5 }}>
        <strong style={{ color: T.text }}>How to run:</strong> VNC into the box → open
        PowerShell <em>as administrator</em> (the box's admin profile; standard user must
        elevate via UAC) → paste → Enter. Idempotent — safe to re-run. Verify after with
        the <strong>Test Print</strong> card.
      </div>
    </Card>
  );
}
