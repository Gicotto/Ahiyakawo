<div align="center">

# Ahiyakawo

**A cross-platform desktop console for managing a fleet of retail store devices, networks, and back-office integrations — from one window.**

Built with [Tauri 2](https://tauri.app/) (Rust) and [React 18](https://react.dev/).

![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue)
![Frontend](https://img.shields.io/badge/frontend-React%2018-61dafb)
![Backend](https://img.shields.io/badge/backend-Rust%20%2F%20Tauri%202-orange)
![License](https://img.shields.io/badge/license-MIT-green)

</div>

---

<img width="1275" height="713" alt="image" src="https://github.com/user-attachments/assets/4a12f533-8ea8-4d65-9c3b-ef60378e0d5a" />


## Overview

Ahiyakawo is a native desktop application for operations and IT teams that manage a
distributed fleet of retail/franchise stores. Instead of juggling a dozen browser
tabs, vendor dashboards, and terminal windows, it consolidates the day-to-day tools
into a single fast, keyboard-driven console:

- Remote into store workstations over **VNC**.
- Discover and inspect store networks through the **Meraki** dashboard API.
- Manage devices and remote sessions via **Microsoft Intune** and **Graph/Outlook**.
- Pause/resume **telephony (PBX/DID)** call routing on a schedule.
- Pause/resume **online ordering** and edit **store hours** at the POS/OMS level.
- Read and drive **operational checklists** (ExpandShare) across the org hierarchy.
- Control **ecobee SmartBuildings** thermostats.
- Deploy **network printers** (IPP) to stores.
- Watch a live **status board** that merges networking, phones, and ordering health.

A React front-end renders the UI; a Rust (Tauri) back-end performs all network calls,
credential storage, PTY/terminal work, and long-running fleet scans, streaming
progress back to the UI through Tauri events.

> **Note on configuration:** This is a portfolio/reference build. Third-party service
> endpoints in the source are **placeholders** (e.g. `example-oms.com`, `pbx.example.net`),
> and all credentials/API keys must be supplied by you at runtime (see
> [Configuration](#configuration)). No secrets are committed to this repository.

---

## Features

| Area | What it does | Key modules |
| --- | --- | --- |
| **Remote access (VNC)** | Launch VNC sessions to store devices, corporate hosts, and Intune-managed machines. | `CorporateVNCView`, `IntuneVNCView`, `vnc_manager.rs` |
| **Networking (Meraki)** | Concurrent org-wide scan of networks, VLANs, clients and uplinks; duplicate-device detection. | `MerakiView`, `MerakiUplinkView`, `meraki.rs` |
| **Microsoft 365** | Graph/Outlook + Intune device and session tooling. | `OutlookView`, `outlook.rs` |
| **Telephony (PBX/DID)** | Bulk pause/resume DIDs via operation-time date exceptions; active-pause overview; deny-code routing. | `SnetView`, `SnetBulkPause`, `SnetActivePauses`, `snet.rs` |
| **POS / online ordering (OMS)** | Headless login, store-hours editing, online/third-party ordering pauses, coupons, fundraisers, transfers. | `StoreManagerView`, `UltraStorePauseView`, `CouponsTab`, `vnc_manager.rs` |
| **Operational checklists** | Walk the Region → district → store hierarchy; per-checklist item status and history. | `ExpandShareView`, `ExpandShareOverview`, `expandshare.rs` |
| **Thermostats (ecobee)** | Read/set program setpoints across store "buildings". | `EcobeeView`, `ecobee.rs` |
| **Printer deployment** | Push IPP printer configs to store networks. | `PrinterDeployCard`, `PrinterCards`, `printer_deploy.rs` |
| **Status board** | One card per store merging Meraki uplinks, phone pauses, and ordering pauses. | `StatusBoardView` |
| **Embedded terminal** | Full xterm.js terminal backed by a native PTY. | `TerminalView` (`@xterm/xterm` + `tauri-pty`) |
| **Quality-of-life** | Theming, customizable keybinds, quick links, real-time clock, in-app feedback → GitHub issue. | `SettingsView`, `KeybindsPanel`, `QuickLinks`, `themes.js` |

---

## Tech stack

- **Shell / runtime:** Tauri 2 (Rust), packaged for Windows (MSI/NSIS), macOS (DMG/app), and Linux.
- **Front-end:** React 18 (Create React App), custom theming, xterm.js.
- **Back-end (Rust):** `reqwest` (HTTP + cookies), `scraper` (HTML parsing), `tokio` (async),
  `regex`, `keyring` (OS credential store), `headless_chrome` (automated logins), `xlsx`/`jszip` (exports).
- **Auto-update:** Tauri updater with signed artifacts published via GitHub Releases.

---

## Screenshots

> _Add screenshots or a short GIF here._
>
> ```
> docs/  ← place images and reference notes
> ```

---

## Getting started

### Prerequisites

- **Node.js** 20+ and npm
- **Rust** (stable) and Cargo — install via [rustup](https://rustup.rs/)
- Tauri 2 system dependencies for your OS — see the
  [Tauri prerequisites guide](https://tauri.app/start/prerequisites/)
  (on Linux: WebKitGTK, `libayatana-appindicator`, etc.)

### Install

```bash
git clone git@github.com:Gicotto/Ahiyakawo.git
cd Ahiyakawo
npm install
```

### Run in development

```bash
# Standard dev build (hot-reloading React + Tauri window)
npm run tauri:dev

# On X11 / WSL, if you hit compositing issues:
npm run tauri:dev:x11
```

The React dev server runs on port **1986**; Tauri loads it automatically.

### Build a release

```bash
# Current platform
npm run tauri:build

# Cross-compile a Windows build from Linux (needs the mingw target)
npm run tauri build -- --target x86_64-pc-windows-gnu
```

Installers are emitted to `src-tauri/target/release/bundle/`.

---

## Configuration

Ahiyakawo never hardcodes production secrets. Credentials are provided two ways:

1. **In-app (recommended).** Open **Settings** and enter credentials for each
   integration (Meraki API key, Microsoft account, PBX login, POS/OMS login,
   ExpandShare, ecobee, …). They are stored in your OS keyring
   (Windows Credential Manager / macOS Keychain / Linux Secret Service) via the
   `keyring` crate — never written to disk in plaintext.

2. **Environment / build-time.** A few values (and the service endpoints you may
   want to repoint at your own infrastructure) can be supplied via a `.env` file.
   Copy the template and fill it in:

   ```bash
   cp .env.example .env
   ```

The default vendor endpoints in the Rust source (`src-tauri/src/*.rs`) are
**placeholders** (`example-oms.com`, `pbx.example.net`, …). Point them at your own
systems before the corresponding integrations will function.

`src-tauri/stores.json` ships with **sample** store data and is bundled as a
resource at build time; replace it with your own store roster.

---

## Project structure

```
.
├── public/                 # CRA static assets
├── src/                    # React front-end
│   ├── App.js              # top-level app + Tauri event wiring
│   ├── components/         # ~50 views/modals (VNC, Meraki, Snet, OMS, ExpandShare, …)
│   └── constants/          # themes, styles, time utils, prefs
├── src-tauri/              # Rust / Tauri back-end
│   ├── src/
│   │   ├── main.rs         # Tauri builder + command registration
│   │   ├── vnc_manager.rs  # VNC, Meraki fleet scan, POS/OMS, feedback
│   │   ├── meraki.rs       # Meraki dashboard API
│   │   ├── outlook.rs      # Microsoft Graph / Outlook
│   │   ├── snet.rs         # PBX/DID pause scheduling
│   │   ├── ecobee.rs       # ecobee SmartBuildings
│   │   ├── expandshare.rs  # operational checklists
│   │   └── printer_deploy.rs
│   ├── stores.json         # sample store roster (bundled resource)
│   ├── capabilities/       # Tauri permission capabilities
│   └── tauri.conf.json     # app config, bundle targets, updater
├── docs/                   # reference notes
└── .github/workflows/      # tagged-release build & publish
```

---

## Releases & auto-update

Pushing a tag matching `v*.*.*` triggers
[`.github/workflows/tauri-release.yml`](.github/workflows/tauri-release.yml), which
builds Windows and macOS installers and publishes them (plus the updater's
`latest.json`) to a GitHub Release. Signed auto-update artifacts require two
repository secrets:

- `TAURI_SIGNING_PRIVATE_KEY`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`

Generate a signing keypair with `npm run tauri signer generate` and set the public
key in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`).

---

## Security

- No API keys, passwords, or tokens are committed to this repository.
- Runtime credentials live in the OS keyring, not in source or config files.
- `.env`, `hars/`, and `*.xlsx` are git-ignored to keep captured requests and data
  exports local.

If you fork this project for real use, supply your own endpoints, signing keys, and
credentials, and review each integration module before pointing it at production.

---

## License

Released under the [MIT License](LICENSE).
