// Meraki module — direct Dashboard API lookups (ported from chadcloud's
// find_subnet.py / find_mac.py).
//   • find_subnet — scan appliance networks for a VLAN subnet / static route
//     overlapping (or exactly matching) a target CIDR.
//   • find_mac    — scan every network's clients for a MAC (exact or OUI/partial).
//
// Reuses MERAKI_API_KEY (+ ORG_ID, else first org) already loaded from the
// webhook config. Concurrency is bounded and 429s are honored (Retry-After).

use std::env;
use std::sync::Arc;
use tokio::sync::{Mutex as TokioMutex, Semaphore};
use tokio::time::{sleep, Duration};
use serde_json::{json, Value};
use reqwest::Client;
use tauri::{AppHandle, Emitter};

const MERAKI_BASE: &str = "https://api.meraki.com/api/v1";
const WORKERS: usize = 5; // Meraki org rate limit is ~10 req/s; stay under it.

fn api_key() -> Result<String, String> {
    env::var("MERAKI_API_KEY").ok().filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "MERAKI_API_KEY not set — reload config from webhook.".into())
}

/// GET a Meraki path; returns the JSON body, retrying on 429/transient errors.
async fn mget(client: &Client, key: &str, path: &str) -> Option<Value> {
    let url = format!("{MERAKI_BASE}{path}");
    for attempt in 0..5u32 {
        match client.get(&url).header("X-Cisco-Meraki-API-Key", key).send().await {
            Ok(r) => {
                let code = r.status().as_u16();
                if code == 200 { return r.json::<Value>().await.ok(); }
                if code == 404 { return None; }
                if code == 429 && attempt < 4 {
                    let wait = r.headers().get("Retry-After").and_then(|v| v.to_str().ok())
                        .and_then(|s| s.parse::<f64>().ok()).unwrap_or(2.0);
                    sleep(Duration::from_millis((wait * 1000.0) as u64)).await;
                    continue;
                }
                return None;
            }
            Err(_) if attempt < 4 => sleep(Duration::from_secs(1)).await,
            Err(_) => return None,
        }
    }
    None
}

async fn resolve_org(client: &Client, key: &str) -> Result<String, String> {
    if let Ok(o) = env::var("ORG_ID") { if !o.trim().is_empty() { return Ok(o); } }
    let orgs = mget(client, key, "/organizations").await.ok_or("Could not list organizations")?;
    orgs.as_array().and_then(|a| a.first()).and_then(|o| o["id"].as_str()).map(String::from)
        .ok_or_else(|| "No organizations found for this API key".into())
}

/// The networks to scan: a single one if `network_id` is given, else the whole org.
async fn list_networks(client: &Client, key: &str, network_id: Option<&str>) -> Result<Vec<Value>, String> {
    if let Some(nid) = network_id.filter(|s| !s.trim().is_empty()) {
        let n = mget(client, key, &format!("/networks/{nid}")).await
            .ok_or_else(|| format!("Network {nid} not found"))?;
        return Ok(vec![n]);
    }
    let org = resolve_org(client, key).await?;
    Ok(mget(client, key, &format!("/organizations/{org}/networks")).await
        .and_then(|v| v.as_array().cloned()).unwrap_or_default())
}

/// GET returning Ok(json) on 200 or Err("[code] body") otherwise (429-aware).
async fn mget_status(client: &Client, key: &str, path: &str) -> Result<Value, String> {
    let url = format!("{MERAKI_BASE}{path}");
    for attempt in 0..5u32 {
        match client.get(&url).header("X-Cisco-Meraki-API-Key", key).send().await {
            Ok(r) => {
                let code = r.status().as_u16();
                if code == 200 { return r.json::<Value>().await.map_err(|e| format!("parse: {e}")); }
                if code == 429 && attempt < 4 {
                    let wait = r.headers().get("Retry-After").and_then(|v| v.to_str().ok())
                        .and_then(|s| s.parse::<f64>().ok()).unwrap_or(2.0);
                    sleep(Duration::from_millis((wait * 1000.0) as u64)).await;
                    continue;
                }
                let body = r.text().await.unwrap_or_default();
                return Err(format!("[{code}] {}", body.chars().take(160).collect::<String>()));
            }
            Err(_) if attempt < 4 => sleep(Duration::from_secs(1)).await,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("request failed".into())
}

// ── IPv4 CIDR helpers ──────────────────────────────────────────────────────────
fn parse_ipv4(s: &str) -> Option<u32> {
    let parts: Vec<&str> = s.trim().split('.').collect();
    if parts.len() != 4 { return None; }
    let mut out: u32 = 0;
    for p in parts { out = (out << 8) | p.parse::<u8>().ok()? as u32; }
    Some(out)
}

/// Parse "a.b.c.d/prefix" → (network_start, network_end, prefix).
fn parse_cidr(s: &str) -> Option<(u32, u32, u8)> {
    let (ip, pfx) = match s.split_once('/') {
        Some((a, b)) => (a, b.trim().parse::<u8>().ok()?),
        None => (s, 32),
    };
    if pfx > 32 { return None; }
    let addr = parse_ipv4(ip)?;
    let mask = if pfx == 0 { 0 } else { (!0u32) << (32 - pfx) };
    let net = addr & mask;
    Some((net, net | !mask, pfx))
}

fn matches_cidr(target: (u32, u32, u8), subnet: &str, exact: bool) -> bool {
    match parse_cidr(subnet) {
        Some((s, e, p)) => if exact { s == target.0 && p == target.2 } else { target.0 <= e && s <= target.1 },
        None => false,
    }
}

// ── find_subnet ────────────────────────────────────────────────────────────────
#[tauri::command]
pub async fn meraki_find_subnet(
    app:    AppHandle,
    client: tauri::State<'_, Client>,
    cidr:   String,
    exact:  bool,
    network_id: Option<String>,
) -> Result<Vec<Value>, String> {
    let key = api_key()?;
    let target = parse_cidr(cidr.trim()).ok_or_else(|| format!("Invalid CIDR: {cidr}"))?;
    let cl = (*client).clone();

    let scoped = network_id.as_ref().map(|s| !s.trim().is_empty()).unwrap_or(false);
    let networks = list_networks(&cl, &key, network_id.as_deref()).await?;
    // When scoped to one network, scan it regardless of type; else only appliances.
    let appliance: Vec<Value> = if scoped {
        networks
    } else {
        networks.into_iter()
            .filter(|n| n["productTypes"].as_array().map(|a| a.iter().any(|p| p == "appliance")).unwrap_or(false))
            .collect()
    };

    let total = appliance.len() as u32;
    let completed: Arc<TokioMutex<u32>> = Arc::new(TokioMutex::new(0));
    let hits: Arc<TokioMutex<Vec<Value>>> = Arc::new(TokioMutex::new(Vec::new()));
    let sem = Arc::new(Semaphore::new(WORKERS));
    let key = Arc::new(key);

    let mut handles = Vec::new();
    for net in appliance {
        let cl = cl.clone(); let key = key.clone(); let sem = sem.clone();
        let completed = completed.clone(); let hits = hits.clone(); let app = app.clone();
        handles.push(tokio::spawn(async move {
            let _p = sem.acquire().await.expect("sem");
            let nid = net["id"].as_str().unwrap_or("").to_string();
            let mut matches: Vec<Value> = Vec::new();

            let vlans = mget(&cl, &key, &format!("/networks/{nid}/appliance/vlans")).await
                .and_then(|v| v.as_array().cloned()).unwrap_or_default();
            for v in &vlans {
                if let Some(sub) = v["subnet"].as_str() {
                    if matches_cidr(target, sub, exact) {
                        matches.push(json!({ "kind": "vlan", "vlan_id": v["id"], "vlan_name": v["name"], "subnet": sub, "appliance_ip": v["applianceIp"] }));
                    }
                }
            }
            let routes = mget(&cl, &key, &format!("/networks/{nid}/appliance/staticRoutes")).await
                .and_then(|v| v.as_array().cloned()).unwrap_or_default();
            for r in &routes {
                if let Some(sub) = r["subnet"].as_str() {
                    if matches_cidr(target, sub, exact) {
                        matches.push(json!({ "kind": "static_route", "name": r["name"], "subnet": sub, "gateway_ip": r["gatewayIp"] }));
                    }
                }
            }

            if !matches.is_empty() {
                hits.lock().await.push(json!({
                    "network_id": nid, "network_name": net["name"].as_str().unwrap_or(""),
                    "tags": net["tags"], "matches": matches,
                }));
            }
            let done = { let mut c = completed.lock().await; *c += 1; *c };
            let _ = app.emit("meraki-subnet-progress", json!({ "completed": done, "total": total }));
        }));
    }
    for h in handles { let _ = h.await; }

    let mut out = hits.lock().await.clone();
    out.sort_by(|a, b| a["network_name"].as_str().unwrap_or("").to_lowercase().cmp(&b["network_name"].as_str().unwrap_or("").to_lowercase()));
    Ok(out)
}

// ── find_mac ───────────────────────────────────────────────────────────────────
fn normalize_mac(raw: &str) -> String {
    raw.to_lowercase().chars().filter(|c| c.is_ascii_hexdigit()).collect()
}

// Percent-encode a query value (MAC colons → %3A, etc.).
fn enc_q(s: &str) -> String {
    let mut o = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => o.push(b as char),
            _ => o.push_str(&format!("%{:02X}", b)),
        }
    }
    o
}

#[tauri::command]
pub async fn meraki_find_mac(
    app:      AppHandle,
    client:   tauri::State<'_, Client>,
    mac:      String,
    exact:    bool,
    timespan: u64,
    network_id: Option<String>,
) -> Result<Vec<Value>, String> {
    let key = api_key()?;
    let target = normalize_mac(&mac);
    if target.is_empty() { return Err(format!("Invalid MAC '{mac}': no hex digits")); }
    if exact && target.len() != 12 { return Err(format!("Exact match needs a full 12-digit MAC, got {}", target.len())); }
    let cl = (*client).clone();

    let networks = list_networks(&cl, &key, network_id.as_deref()).await?;
    let total = networks.len() as u32;
    let ts = timespan.clamp(1, 2_678_400);

    let completed: Arc<TokioMutex<u32>> = Arc::new(TokioMutex::new(0));
    let hits: Arc<TokioMutex<Vec<Value>>> = Arc::new(TokioMutex::new(Vec::new()));
    let sem = Arc::new(Semaphore::new(WORKERS));
    let key = Arc::new(key);
    let target = Arc::new(target);

    let mut handles = Vec::new();
    for net in networks {
        let cl = cl.clone(); let key = key.clone(); let sem = sem.clone();
        let completed = completed.clone(); let hits = hits.clone(); let app = app.clone(); let target = target.clone();
        handles.push(tokio::spawn(async move {
            let _p = sem.acquire().await.expect("sem");
            let nid = net["id"].as_str().unwrap_or("").to_string();
            let clients = mget(&cl, &key, &format!("/networks/{nid}/clients?timespan={ts}&perPage=1000")).await
                .and_then(|v| v.as_array().cloned()).unwrap_or_default();
            let mut local = Vec::new();
            for c in &clients {
                let cmac = c["mac"].as_str().unwrap_or("");
                if cmac.is_empty() { continue; }
                let cm = normalize_mac(cmac);
                let hit = if exact { cm == *target } else { cm.contains(target.as_str()) };
                if !hit { continue; }
                local.push(json!({
                    "network_id": nid, "network_name": net["name"].as_str().unwrap_or(""),
                    "client_id": c["id"],
                    "mac": cmac, "description": c["description"], "ip": c["ip"], "vlan": c["vlan"],
                    "manufacturer": c["manufacturer"], "switchport": c["switchport"], "ssid": c["ssid"],
                    "recent_device": c["recentDeviceName"], "last_seen": c["lastSeen"], "status": c["status"],
                }));
            }
            if !local.is_empty() { hits.lock().await.extend(local); }
            let done = { let mut c = completed.lock().await; *c += 1; *c };
            let _ = app.emit("meraki-mac-progress", json!({ "completed": done, "total": total }));
        }));
    }
    for h in handles { let _ = h.await; }

    let mut out = hits.lock().await.clone();
    out.sort_by(|a, b| a["network_name"].as_str().unwrap_or("").to_lowercase().cmp(&b["network_name"].as_str().unwrap_or("").to_lowercase()));
    Ok(out)
}

// ── Client event history (where it's been connected) ────────────────────────────
/// Connection/port history for one client from the Meraki client-events log.
/// Networks with multiple product types require a productType param, so we try
/// the bare call first then fall back across switch/wireless/appliance and merge.
#[tauri::command]
pub async fn meraki_client_events(
    client:     tauri::State<'_, Client>,
    network_id: String,
    client_id:  String,
    mac:        Option<String>,
) -> Result<Vec<Value>, String> {
    let key = api_key()?;
    let cl = (*client).clone();

    fn extract(v: &Value) -> Vec<Value> {
        if let Some(arr) = v["events"].as_array() { arr.clone() }
        else if let Some(arr) = v.as_array() { arr.clone() }
        else { vec![] }
    }

    // Per-client history lives in the NETWORK event log filtered by clientMac —
    // there is no /clients/{id}/events route (it 404s). Combined networks require
    // productType, so try each (appliance first = the firewall/MX log).
    let _ = client_id;
    let macq = enc_q(mac.as_deref().unwrap_or("").trim());
    if macq.is_empty() { return Err("No MAC available to look up events".into()); }

    let mut got_ok = false;
    let mut errors: Vec<String> = Vec::new();
    for pt in ["appliance", "switch", "wireless", ""] {
        let mut path = format!("/networks/{network_id}/events?perPage=100&clientMac={macq}");
        if !pt.is_empty() { path.push_str(&format!("&productType={pt}")); }
        match mget_status(&cl, &key, &path).await {
            Ok(v) => {
                got_ok = true;
                let mut events = extract(&v);
                if !events.is_empty() {
                    events.sort_by(|a, b| b["occurredAt"].as_str().unwrap_or("").cmp(a["occurredAt"].as_str().unwrap_or("")));
                    return Ok(events);
                }
            }
            Err(e) => {
                let code = e.split(']').next().map(|s| s.trim_start_matches('[')).unwrap_or("err");
                errors.push(format!("{path} → [{code}]"));
            }
        }
    }
    if got_ok { Ok(vec![]) } else { Err(format!("Meraki events failed — {}", errors.join(" | "))) }
}
