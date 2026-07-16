# Brother L2640DW — Driverless (IPP) Deployment Runbook

Programmatic install of a Brother HL-/DCP-L2640DW network printer on Windows
endpoints **without** the vendor installer, using the built-in **Microsoft IPP
Class Driver**. Designed to be run per-machine (e.g. pasted into a PowerShell
session over UltraVNC), but the logic is idempotent and scriptable across a fleet.

---

## Why this approach

| Constraint | Consequence |
|---|---|
| No vendor installer / no Brother download access | Cannot run `setup.exe`; rely on inbox driver instead |
| Local admin available, but no MDM/GPO/SCCM | Must configure each box directly; no central push |
| L2640DW supports IPP Everywhere + Mopria | Windows can drive it with `Microsoft IPP Class Driver` — no driver sourcing, no signing, no `pnputil` staging |

**Net result:** basic + duplex printing works with zero sourced files. The only
gap is Brother-specific extras (toner-save, secure print) and, on the DCP model,
the scanner — see [Scanner / full-feature fallback](#scanner--full-feature-fallback).

---

## Prerequisites

- Local administrator on the target Windows 10/11 machine.
- Printer reachable on the network with a **stable IP** (static or DHCP reservation — do this first so the port never points at the wrong host).
- TCP **631** (IPP) reachable from the endpoint; **5353/UDP** (mDNS) helps auto-discovery but isn't required if you add by IP.

Fill these in before running:

```powershell
$PrinterIP   = "10.0.0.50"            # printer's reserved IP
$PrinterName = "Brother L2640DW"      # name users will see
$DriverName  = "Microsoft IPP Class Driver"   # ships with Windows; do not change
$PortName    = "IPP_$PrinterIP"
```

---

## Method A — Auto-discovery (simplest)

If the printer is on the same subnet and mDNS is open, Windows finds and adds it
with the IPP class driver, no elevation prompt:

```powershell
# Trigger discovery + add; -ErrorAction lets you fall through to Method B
Add-Printer -ConnectionName $null -ErrorAction SilentlyContinue
Get-Printer | Where-Object Name -match "Brother"
```

In the GUI this is **Settings → Bluetooth & devices → Printers & scanners →
Add device**. If it appears, you're done. If not, use Method B.

---

## Method B — Add by IP (reliable, recommended for scripting)

This is the workhorse. It does not depend on discovery and is fully idempotent.

```powershell
# 1. Create the IPP port (skip if it already exists)
if (-not (Get-PrinterPort -Name $PortName -ErrorAction SilentlyContinue)) {
    Add-PrinterPort -Name $PortName -PrinterHostAddress $PrinterIP
}

# 2. Confirm the inbox driver is present (it ships with Win10/11)
if (-not (Get-PrinterDriver -Name $DriverName -ErrorAction SilentlyContinue)) {
    Add-PrinterDriver -Name $DriverName
}

# 3. Create the printer (skip if already present)
if (-not (Get-Printer -Name $PrinterName -ErrorAction SilentlyContinue)) {
    Add-Printer -Name $PrinterName -DriverName $DriverName -PortName $PortName
}
```

---

## Consolidated script (discovery → IP fallback)

Paste this whole block per machine. It tries discovery, falls back to IP, then
verifies. Safe to re-run.

```powershell
#requires -RunAsAdministrator
$ErrorActionPreference = "Stop"

$PrinterIP   = "10.0.0.50"
$PrinterName = "Brother L2640DW"
$DriverName  = "Microsoft IPP Class Driver"
$PortName    = "IPP_$PrinterIP"

function Test-Printer { (Get-Printer -Name $PrinterName -ErrorAction SilentlyContinue) -ne $null }

Write-Host "Reachability check $PrinterIP:631 ..." -NoNewline
$reach = Test-NetConnection -ComputerName $PrinterIP -Port 631 -WarningAction SilentlyContinue
if (-not $reach.TcpTestSucceeded) {
    Write-Warning " FAILED — printer not reachable on IPP. Check IP/firewall/subnet."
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
}
```

---

## Verification

```powershell
Get-Printer -Name $PrinterName | Format-List Name, DriverName, PortName, PrinterStatus

# Send a Windows test page
$p = Get-WmiObject -Class Win32_Printer -Filter "Name='$PrinterName'"
$p.PrintTestPage()
```

A clean test page = communication path and rendering both work.

---

## Set as default (optional)

```powershell
(Get-WmiObject -Class Win32_Printer -Filter "Name='$PrinterName'").SetDefaultPrinter()
```

---

## Rollback / removal

```powershell
Remove-Printer     -Name $PrinterName -ErrorAction SilentlyContinue
Remove-PrinterPort -Name $PortName    -ErrorAction SilentlyContinue
# Leave the inbox driver in place — it's a Windows component, nothing to clean up.
```

---

## Scanner / full-feature fallback

The IPP class driver handles **printing only**. If this is the **DCP** (MFP)
variant and users need scanning, or they need Brother-specific print features,
pull the real driver from **Windows Update** — the legitimate substitute for the
vendor site you've lost access to (and it arrives signed, so `pnputil` won't
balk):

1. **Settings → Add a printer manually → "The printer I want isn't listed" → Add a local/network printer with manual settings.**
2. Choose the existing `IPP_<ip>` port.
3. On the driver screen click **Windows Update**, wait for the list to populate, then pick the Brother L2640DW model.

Or stage a driver folder you've obtained elsewhere (e.g. extracted from a `.cab`
with 7-Zip — note Brother packages are often self-extracting archives):

```powershell
pnputil /add-driver "C:\drivers\brother-l2640dw\*.inf" /install /subdirs
Get-PrinterDriver | Where-Object Name -match "Brother"   # find the exact model string
```

Then re-run Method B using the discovered Brother driver name instead of the IPP
class driver.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `Test-NetConnection ...:631` fails | Wrong IP, different subnet, or firewall | Verify printer IP from its control panel; confirm routing/ACLs to port 631 |
| Printer adds but jobs stick in queue | Port points at stale/old IP | Set a DHCP reservation; recreate the port with the correct IP |
| Auto-discovery finds nothing | mDNS (5353/UDP) blocked across subnets | Skip discovery; use Method B (add by IP) |
| `Add-PrinterDriver` can't find IPP class driver | Very old/stripped Windows build | Run `pnputil /enum-drivers`; ensure Win10 1809+ / Win11; otherwise use Windows Update path |
| Need scan on DCP model | IPP is print-only | Use the [Windows Update fallback](#scanner--full-feature-fallback) |

---

## Fleet notes

- The consolidated script is **idempotent** — re-running it on an already-configured machine is a no-op, so it's safe to blanket-apply.
- Keep the printer on one **reserved IP** so a single `$PrinterIP` value works everywhere.
- Over UltraVNC, ensure the server runs in **service mode** so any UAC prompt (only relevant for the `pnputil` fallback, not the inbox path) is visible on the secure desktop.
