// ── Printer Deploy (Brother L2640DW / IPP) ──────────────────────────────────────
//
// CONTAINED FEATURE — Phase 1: transport probe only.
//
// Goal: push the Brother inbox-IPP printer install (see
// docs/brother-l2640dw-ipp-deploy.md) to a remote Windows store endpoint over a
// NON-INTERACTIVE admin channel, so the logged-in user on the console session is
// never interrupted. Phase 1 only *probes* which transport is reachable; no exec
// yet.
//
// To disable the whole feature: remove `mod printer_deploy;` + its `use`/handler
// entries in main.rs, and flip PRINTER_DEPLOY_ENABLED=false in the frontend.
//
// All probing is pure std TCP — cross-platform, runs identically from a Windows,
// macOS, or Linux/WSL2 operator machine. No extra binaries.

use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;
use serde::Serialize;

/// Per-transport reachability result.
#[derive(Debug, Serialize)]
pub struct TransportProbe {
    /// Human label: "WinRM", "WinRM-S", "SSH", "SMB".
    pub name: String,
    pub port: u16,
    /// TCP handshake succeeded within the timeout.
    pub reachable: bool,
    /// Round-trip connect time in ms, when reachable.
    pub latency_ms: Option<u64>,
    /// Short operator-facing note (what this means / next step).
    pub note: String,
}

#[derive(Debug, Serialize)]
pub struct ProbeResult {
    pub ip: String,
    pub transports: Vec<TransportProbe>,
    /// Best transport to use for a silent push, given what's reachable.
    /// Ranking: WinRM(HTTPS) > WinRM(HTTP) > SSH. SMB is informational only
    /// (PsExec is Windows-operator-only, so not selectable for mixed operators).
    pub recommended: Option<String>,
    /// Operator-facing summary line.
    pub summary: String,
}

/// Transports we test, in preference order. (name, port, note-when-open)
const PROBE_TARGETS: &[(&str, u16, &str)] = &[
    ("WinRM-S", 5986, "WinRM over HTTPS — preferred silent channel (cross-OS)."),
    ("WinRM",   5985, "WinRM over HTTP — silent channel (cross-OS)."),
    ("SSH",     22,   "OpenSSH server present — usable fallback (cross-OS)."),
    ("SMB",     445,  "SMB open. PsExec/WMI possible but Windows-operator-only — not used for mixed fleets."),
];

const CONNECT_TIMEOUT: Duration = Duration::from_millis(1500);

/// TCP-connect probe a single host:port. Returns (reachable, latency_ms).
/// Resolves the address (so a hostname works too) and tries each resolved
/// SocketAddr until one connects.
fn probe_port(ip: &str, port: u16, started: std::time::Instant) -> (bool, Option<u64>) {
    let addrs = match (ip, port).to_socket_addrs() {
        Ok(a) => a,
        Err(_) => return (false, None),
    };
    for addr in addrs {
        if TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).is_ok() {
            return (true, Some(started.elapsed().as_millis() as u64));
        }
    }
    (false, None)
}

/// Tauri command — probe which remote-exec transports are reachable on a store
/// endpoint. Phase 1: reachability only, no auth, no exec.
#[tauri::command]
pub async fn probe_endpoint_transports(ip: String) -> Result<ProbeResult, String> {
    if ip.trim().is_empty() {
        return Err("No endpoint IP provided".into());
    }
    let ip_clone = ip.clone();

    // Run blocking socket work off the async runtime.
    let transports = tokio::task::spawn_blocking(move || {
        PROBE_TARGETS
            .iter()
            .map(|(name, port, open_note)| {
                let t0 = std::time::Instant::now();
                let (reachable, latency_ms) = probe_port(&ip_clone, *port, t0);
                let note = if reachable {
                    open_note.to_string()
                } else {
                    format!("Port {} closed/unreachable.", port)
                };
                TransportProbe {
                    name: name.to_string(),
                    port: *port,
                    reachable,
                    latency_ms,
                    note,
                }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| format!("Probe task failed: {}", e))?;

    // Pick the best usable transport. SMB is excluded from the recommendation
    // because PsExec/WMI can't be driven from non-Windows operators.
    let recommended = transports
        .iter()
        .find(|t| t.reachable && matches!(t.name.as_str(), "WinRM-S" | "WinRM" | "SSH"))
        .map(|t| t.name.clone());

    let summary = match &recommended {
        Some(name) => format!("Recommended transport: {}.", name),
        None => {
            let smb_open = transports.iter().any(|t| t.name == "SMB" && t.reachable);
            if smb_open {
                "No silent cross-OS transport open. Only SMB is reachable — \
                 enable WinRM on the endpoint (one-time, over console) to proceed."
                    .to_string()
            } else {
                "No exec transport reachable. Check SD-WAN routing/firewall to the endpoint."
                    .to_string()
            }
        }
    };

    Ok(ProbeResult { ip, transports, recommended, summary })
}
