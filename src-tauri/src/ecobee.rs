// ecobee SmartBuildings integration — read/set thermostat program setpoints
// across Example store "buildings" (sb.ecobee.com).
//
// Auth: OAuth2 password grant against /auth/login (client_id=smartbuildings,
// fixed client_secret) → short-lived Bearer (expires_in ~3600s). We keep the
// username/password in the OS keyring and simply re-login when the token lapses
// (the refresh-token endpoint isn't in the reference HARs).
//
// Set-temperature flow mirrors the captured UI: GET the thermostat, mutate the
// targeted program climates' heatTemp/coolTemp (tenths °F, e.g. 720 = 72.0°F),
// then POST {selection, thermostat:{program:{schedule, climates}}} back.

use keyring::Entry;
use reqwest::{Client, header};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};
use std::path::PathBuf;
use std::io::Write as _;
use tokio::sync::Semaphore;
use futures::future::join_all;
use tauri::Manager;
use chrono::Local;

use crate::vnc_manager::SimpleResult;

const SERVICE_NAME:  &str = "AhiyakawoVNC";
const ECO_USER_KEY:  &str = "ecobee_username";
const ECO_PASS_KEY:  &str = "ecobee_password";

const BASE: &str = "https://sb.ecobee.com";
const CLIENT_ID:     &str = "smartbuildings";
// Configure with your own ecobee SmartBuildings OAuth client secret.
const CLIENT_SECRET: &str = "REPLACE_WITH_YOUR_ECOBEE_CLIENT_SECRET";
// Your SmartBuildings company id. Required on /api/* (else 500 no_company_header).
const COMPANY_ID:    &str = "REPLACE_WITH_YOUR_COMPANY_ID";
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

// The include flags the SmartBuildings web app sends when reading a thermostat.
const SELECTION: &str = r#"{"selectionType":"smartBuildings","selectionMatch":"/","includeAlerts":false,"includeDevice":true,"includeEquipmentStatus":true,"includeEvents":false,"includeExtendedRuntime":false,"includeProgram":true,"includeRuntime":true,"includeSecuritySettings":false,"includeSensors":false,"includeSettings":true,"includeNotificationSettings":false,"includeVersion":true}"#;

// Minimal selection used when we only need the security settings (passcode read).
const SELECTION_SEC: &str = r#"{"selectionType":"smartBuildings","selectionMatch":"/","includeDevice":true,"includeSecuritySettings":true}"#;

// ── Keyring helpers ───────────────────────────────────────────────────────────

fn kr_set(key: &str, val: &str) -> Result<(), String> {
    Entry::new(SERVICE_NAME, key).map_err(|e| format!("keyring entry: {e}"))?
        .set_password(val).map_err(|e| format!("keyring set: {e}"))
}
fn kr_get(key: &str) -> Result<String, String> {
    Entry::new(SERVICE_NAME, key).map_err(|e| format!("keyring entry: {e}"))?
        .get_password().map_err(|e| format!("keyring get: {e}"))
}
fn kr_del(key: &str) -> Result<(), String> {
    Entry::new(SERVICE_NAME, key).map_err(|e| format!("keyring entry: {e}"))?
        .delete_credential().map_err(|e| format!("keyring delete: {e}"))
}

// ── Session state ─────────────────────────────────────────────────────────────

pub struct EcobeeState {
    pub client: Option<Client>,
    pub token: Option<String>,
    pub token_exp: Option<Instant>,
}

impl EcobeeState {
    pub fn new() -> Self { Self { client: None, token: None, token_exp: None } }
}

fn build_client() -> Result<Client, String> {
    // Headers the SmartBuildings SPA sends on every request. The gateway 500s
    // without x-smartbuildings-platform; the rest keep it looking like the web app.
    let mut h = header::HeaderMap::new();
    h.insert("x-smartbuildings-platform", header::HeaderValue::from_static("web"));
    h.insert(header::ACCEPT, header::HeaderValue::from_static("application/json"));
    h.insert(header::ORIGIN, header::HeaderValue::from_static(BASE));
    h.insert(header::REFERER, header::HeaderValue::from_static("https://sb.ecobee.com/"));
    h.insert(header::ACCEPT_LANGUAGE, header::HeaderValue::from_static("en-US,en;q=0.9"));
    Client::builder()
        .cookie_store(true)         // carries the Incapsula visid_incap_* cookie
        .user_agent(UA)
        .default_headers(h)
        .build()
        .map_err(|e| format!("HTTP client build failed: {e}"))
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)] expires_in: u64,
}

/// OAuth2 password grant. Stores the Bearer + a slightly-early expiry.
async fn login(state: &mut EcobeeState) -> Result<(), String> {
    let username = kr_get(ECO_USER_KEY)
        .map_err(|_| "No ecobee credentials saved — add them in Settings.".to_string())?;
    let password = kr_get(ECO_PASS_KEY)
        .map_err(|_| "No ecobee credentials saved — add them in Settings.".to_string())?;

    if state.client.is_none() {
        let client = build_client()?;
        // Seed the WAF cookie before authenticating.
        let _ = client.get(format!("{BASE}/")).send().await;
        state.client = Some(client);
    }
    let client = state.client.as_ref().unwrap();

    let res = client
        .post(format!("{BASE}/auth/login"))
        .form(&[
            ("client_id",     CLIENT_ID),
            ("client_secret", CLIENT_SECRET),
            ("grant_type",    "password"),
            ("username",      username.as_str()),
            ("password",      password.as_str()),
        ])
        .send().await
        .map_err(|e| format!("ecobee login failed: {e}"))?;

    if !res.status().is_success() {
        return Err(format!("ecobee login rejected ({}). Check credentials.", res.status()));
    }
    let tok: TokenResponse = res.json().await.map_err(|e| format!("login parse: {e}"))?;
    let ttl = if tok.expires_in > 120 { tok.expires_in - 60 } else { tok.expires_in };
    state.token = Some(tok.access_token);
    state.token_exp = Some(Instant::now() + Duration::from_secs(ttl));
    Ok(())
}

/// Ensure a live token; (re)login when missing or expired. Returns (client, token).
async fn ensure(state: &mut EcobeeState) -> Result<(Client, String), String> {
    let stale = state.token.is_none()
        || state.token_exp.map(|e| Instant::now() >= e).unwrap_or(true);
    if stale { login(state).await?; }
    Ok((state.client.as_ref().unwrap().clone(), state.token.clone().unwrap()))
}

async fn api_get(client: &Client, token: &str, path: &str, query: &[(&str, &str)]) -> Result<Value, String> {
    let res = client
        .get(format!("{BASE}{path}"))
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json;charset=UTF-8")
        .header("x-smartbuildings-company", COMPANY_ID)
        .header("accountreference", COMPANY_ID)
        .query(query)
        .send().await
        .map_err(|e| format!("request failed: {e}"))?;
    if res.status() == 401 { return Err("ecobee session expired.".into()); }
    if !res.status().is_success() {
        let code = res.status();
        let body = res.text().await.unwrap_or_default();
        return Err(format!("ecobee returned {code}: {}", body.chars().take(200).collect::<String>()));
    }
    res.json::<Value>().await.map_err(|e| format!("bad JSON: {e}"))
}

/// Run an ecobee API op with self-healing re-login: on an expired session
/// (surfaced as "session expired"), drop the cached token so `ensure` logs in
/// again, and retry once. Complements the proactive `expires_in`-based refresh
/// — this catches a token revoked server-side before its estimated expiry.
async fn ecobee_call<T, F, Fut>(
    state: &tokio::sync::Mutex<EcobeeState>,
    op: F,
) -> Result<T, String>
where
    F: Fn(Client, String) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    for attempt in 0..2 {
        let (client, token) = ensure(&mut *state.lock().await).await?;
        match op(client, token).await {
            Err(e) if attempt == 0 && e.contains("session expired") => {
                let mut g = state.lock().await;
                g.token = None; g.token_exp = None;
            }
            other => return other,
        }
    }
    unreachable!()
}

// ── Audit log ─────────────────────────────────────────────────────────────────
// Every mutating ecobee command appends a JSON line (previous + new values) to
// `ecobee-changes.jsonl` in the app log dir — a failsafe / manual-revert record.

pub struct AuditLog { path: PathBuf, lock: std::sync::Mutex<()> }

impl AuditLog {
    fn write(&self, rec: &Value) {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(dir) = self.path.parent() { let _ = std::fs::create_dir_all(dir); }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&self.path) {
            let _ = writeln!(f, "{rec}");
        }
    }
}

/// Resolve the audit-log file (app log dir → app data dir → temp) for this run.
fn audit_log(app: &tauri::AppHandle) -> Arc<AuditLog> {
    let base = app.path().app_log_dir()
        .or_else(|_| app.path().app_data_dir())
        .unwrap_or_else(|_| std::env::temp_dir());
    Arc::new(AuditLog { path: base.join("ecobee-changes.jsonl"), lock: std::sync::Mutex::new(()) })
}

fn now_ts() -> String { Local::now().to_rfc3339() }

// ── Data types ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct EcoBuilding {
    pub id: String,
    pub name: String,
    pub store_num: Option<String>,
    pub address: String,
    pub city: String,
    pub state: String,
    pub time_zone: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct EcoClimate {
    pub climate_ref: String,
    pub name: String,
    pub heat_temp: i64, // tenths °F
    pub cool_temp: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct EcoThermostat {
    pub id: String,
    pub name: String,
    pub actual_temperature: i64, // tenths °F
    pub actual_humidity: i64,
    pub hvac_mode: String,
    pub current_climate_ref: String,
    pub desired_heat: i64,
    pub desired_cool: i64,
    pub connected: bool,
    pub climates: Vec<EcoClimate>,
    pub schedule: Vec<Vec<String>>, // 7 days × 48 half-hour blocks of climateRef
}

#[derive(Debug, Clone, Deserialize)]
pub struct EcoSetpointChange {
    pub climate_ref: String,
    pub heat_temp: i64, // tenths °F
    pub cool_temp: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EcoTarget {
    pub building_id: String,
    pub thermostat_id: String,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EcoBulkResult {
    pub thermostat_id: String,
    pub label: String,
    pub success: bool,
    pub message: String,
}

// First 3–4 digit run in a building name, e.g. "MP 3696 Nashville" → "3696".
fn store_num_from(name: &str) -> Option<String> {
    let mut cur = String::new();
    for ch in name.chars() {
        if ch.is_ascii_digit() { cur.push(ch); }
        else { if (3..=4).contains(&cur.len()) { return Some(cur); } cur.clear(); }
    }
    if (3..=4).contains(&cur.len()) { Some(cur) } else { None }
}

fn parse_building(v: &Value) -> Option<EcoBuilding> {
    let id = v.get("id")?.as_str()?.to_string();
    let a = v.get("attributes")?;
    let s = |k: &str| a.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let name = s("name");
    Some(EcoBuilding {
        store_num: store_num_from(&name),
        id, name,
        address: s("address"), city: s("city"), state: s("state"), time_zone: s("timeZone"),
    })
}

fn parse_thermostat(v: &Value) -> Option<EcoThermostat> {
    let id = v.get("id")?.as_str()?.to_string();
    let a = v.get("attributes")?;
    let rt = a.get("runtime");
    let prog = a.get("program");
    let geti = |o: Option<&Value>, k: &str| o.and_then(|x| x.get(k)).and_then(|x| x.as_i64()).unwrap_or(0);
    let climates = prog.and_then(|p| p.get("climates")).and_then(|c| c.as_array())
        .map(|arr| arr.iter().filter_map(|c| Some(EcoClimate {
            climate_ref: c.get("climateRef")?.as_str()?.to_string(),
            name: c.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            heat_temp: c.get("heatTemp").and_then(|x| x.as_i64()).unwrap_or(0),
            cool_temp: c.get("coolTemp").and_then(|x| x.as_i64()).unwrap_or(0),
        })).collect())
        .unwrap_or_default();
    Some(EcoThermostat {
        name: a.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        actual_temperature: geti(rt, "actualTemperature"),
        actual_humidity: geti(rt, "actualHumidity"),
        hvac_mode: a.get("settings").and_then(|s| s.get("hvacMode")).and_then(|x| x.as_str()).unwrap_or("").to_string(),
        current_climate_ref: prog.and_then(|p| p.get("currentClimateRef")).and_then(|x| x.as_str()).unwrap_or("").to_string(),
        desired_heat: geti(rt, "desiredHeat"),
        desired_cool: geti(rt, "desiredCool"),
        connected: rt.and_then(|r| r.get("connected")).and_then(|x| x.as_bool()).unwrap_or(false),
        schedule: prog.and_then(|p| p.get("schedule")).and_then(|s| s.as_array())
            .map(|days| days.iter().map(|d| d.as_array()
                .map(|blocks| blocks.iter().filter_map(|b| b.as_str().map(String::from)).collect())
                .unwrap_or_default()).collect())
            .unwrap_or_default(),
        id, climates,
    })
}

/// Raw thermostat `data` array for a building (used by both read and set).
async fn raw_thermostats(client: &Client, token: &str, building_id: &str) -> Result<Vec<Value>, String> {
    let body = api_get(client, token, "/api/thermostat",
        &[("buildingId", building_id), ("selection", SELECTION), ("format", "json")]).await?;
    Ok(body.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default())
}

/// Apply setpoint and/or schedule changes to one thermostat: fetch its program,
/// mutate the targeted climates and (optionally) merge the schedule, POST back.
///
/// `new_schedule` (when Some) is a 7×48 grid of climateRefs. `schedule_days`, when
/// Some & non-empty, restricts the write to just those day indices — the store's
/// existing schedule is kept for every other day (protects untouched days in bulk).
/// `schedule_days` = None means full replace (single-store, editing the real grid).
/// Records a before/after line to the audit log on success.
async fn set_one(
    client: &Client, token: &str, building_id: &str, thermostat_id: &str,
    changes: &[EcoSetpointChange], new_schedule: Option<&Vec<Vec<String>>>,
    schedule_days: Option<&[usize]>, audit: &AuditLog, action: &str, label: &str,
) -> Result<(), String> {
    if let Some(s) = new_schedule {
        if s.len() != 7 || s.iter().any(|d| d.len() != 48) {
            return Err(format!("schedule must be 7 days × 48 blocks (got {} days)", s.len()));
        }
    }
    let data = raw_thermostats(client, token, building_id).await?;
    let therm = data.iter()
        .find(|t| t.get("id").and_then(|x| x.as_str()) == Some(thermostat_id))
        .ok_or_else(|| format!("thermostat {thermostat_id} not found in building"))?;
    let program = therm.get("attributes").and_then(|a| a.get("program"))
        .ok_or("thermostat has no program")?;

    let existing_schedule = program.get("schedule").cloned().unwrap_or(json!([]));

    // Build the schedule to write. With schedule_days, overwrite only those day
    // rows onto the store's existing grid; otherwise full-replace.
    let (schedule_final, sched_changed) = match new_schedule {
        Some(s) => {
            let merged = match (schedule_days, existing_schedule.as_array()) {
                (Some(days), Some(ex)) if !days.is_empty() && ex.len() == 7 => {
                    let mut ex = ex.clone();
                    for &d in days { if d < 7 && d < s.len() { ex[d] = json!(s[d]); } }
                    json!(ex)
                }
                _ => json!(s),
            };
            (merged, true)
        }
        None => (existing_schedule.clone(), false),
    };

    let mut climates = program.get("climates").and_then(|c| c.as_array()).cloned()
        .ok_or("thermostat program has no climates")?;

    let mut sp_log: Vec<Value> = Vec::new();
    for clim in climates.iter_mut() {
        let cref = clim.get("climateRef").and_then(|x| x.as_str()).unwrap_or("").to_string();
        if let Some(ch) = changes.iter().find(|c| c.climate_ref == cref) {
            let heat_before = clim.get("heatTemp").and_then(|x| x.as_i64());
            let cool_before = clim.get("coolTemp").and_then(|x| x.as_i64());
            clim["heatTemp"] = json!(ch.heat_temp);
            clim["coolTemp"] = json!(ch.cool_temp);
            sp_log.push(json!({
                "climate_ref": cref,
                "heat_before": heat_before, "heat_after": ch.heat_temp,
                "cool_before": cool_before, "cool_after": ch.cool_temp,
            }));
        }
    }

    let payload = json!({
        "selection": { "selectionType": "smartBuildings", "selectionMatch": thermostat_id },
        "thermostat": { "program": { "schedule": schedule_final.clone(), "climates": climates } }
    });
    post_thermostat(client, token, &payload).await?;

    // Audit (previous + new). Only include the schedule when it actually changed.
    let mut rec = json!({
        "ts": now_ts(), "action": action, "label": label,
        "building_id": building_id, "thermostat_id": thermostat_id,
    });
    if !sp_log.is_empty() { rec["setpoints"] = json!(sp_log); }
    if sched_changed {
        rec["schedule_before"] = existing_schedule;
        rec["schedule_after"] = schedule_final;
        if let Some(days) = schedule_days { if !days.is_empty() { rec["schedule_days"] = json!(days); } }
    }
    audit.write(&rec);
    Ok(())
}

/// POST a `{selection, thermostat}` mutation to /api/thermostat and check the
/// SmartBuildings status envelope (code 0 = success).
async fn post_thermostat(client: &Client, token: &str, payload: &Value) -> Result<(), String> {
    let res = client
        .post(format!("{BASE}/api/thermostat"))
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json;charset=UTF-8")
        .header("x-smartbuildings-company", COMPANY_ID)
        .header("accountreference", COMPANY_ID)
        .query(&[("format", "json")])
        .json(payload)
        .send().await
        .map_err(|e| format!("set failed: {e}"))?;
    if res.status() == 401 { return Err("ecobee session expired.".into()); }
    if !res.status().is_success() {
        return Err(format!("ecobee set returned {}", res.status()));
    }
    let body: Value = res.json().await.map_err(|e| format!("set parse: {e}"))?;
    let code = body.get("status").and_then(|s| s.get("code")).and_then(|x| x.as_i64()).unwrap_or(-1);
    if code != 0 {
        let msg = body.get("status").and_then(|s| s.get("message")).and_then(|x| x.as_str()).unwrap_or("unknown");
        return Err(format!("ecobee rejected set (code {code}): {msg}"));
    }
    Ok(())
}

/// Set a thermostat's 4-digit lock passcode (`securitySettings.userAccessCode`).
/// Reads the current security settings first so the access toggles are preserved;
/// falls back to full-access defaults if the thermostat reports none.
async fn set_passcode_one(
    client: &Client, token: &str, building_id: &str, thermostat_id: &str, code: &str,
    audit: &AuditLog, label: &str,
) -> Result<(), String> {
    let body = api_get(client, token, "/api/thermostat",
        &[("buildingId", building_id), ("selection", SELECTION_SEC), ("format", "json")]).await?;
    let data = body.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default();
    let therm = data.iter()
        .find(|t| t.get("id").and_then(|x| x.as_str()) == Some(thermostat_id))
        .ok_or_else(|| format!("thermostat {thermostat_id} not found in building"))?;

    let mut sec = therm.get("attributes").and_then(|a| a.get("securitySettings")).cloned()
        .unwrap_or(Value::Null);
    let code_before = sec.get("userAccessCode").and_then(|x| x.as_str()).unwrap_or("").to_string();
    if !sec.is_object() {
        // Full-access defaults matching the SmartBuildings web app's payload.
        sec = json!({
            "quickSaveAccess": true, "detailsAccess": true, "programAccess": true,
            "vacationAccess": true, "allUserAccess": true, "systemModeAccess": true
        });
    }
    sec["userAccessCode"] = json!(code);

    let payload = json!({
        "selection": { "selectionType": "smartBuildings", "selectionMatch": thermostat_id },
        "thermostat": { "securitySettings": sec }
    });
    post_thermostat(client, token, &payload).await?;

    audit.write(&json!({
        "ts": now_ts(), "action": "passcode", "label": label,
        "building_id": building_id, "thermostat_id": thermostat_id,
        "code_before": code_before, "code_after": code,
    }));
    Ok(())
}

/// A passcode is a 4-digit numeric code, or blank to clear it.
fn valid_code(code: &str) -> Result<(), String> {
    if code.is_empty() || (code.len() == 4 && code.chars().all(|c| c.is_ascii_digit())) {
        Ok(())
    } else {
        Err("Passcode must be exactly 4 digits (or blank to clear).".into())
    }
}

// ── Commands: credentials ──────────────────────────────────────────────────────

#[tauri::command]
pub async fn ecobee_save_credentials(username: String, password: String) -> SimpleResult {
    match (kr_set(ECO_USER_KEY, &username), kr_set(ECO_PASS_KEY, &password)) {
        (Ok(_), Ok(_)) => SimpleResult { success: true, message: username },
        (Err(e), _) | (_, Err(e)) => SimpleResult { success: false, message: e },
    }
}

#[tauri::command]
pub async fn ecobee_has_credentials() -> SimpleResult {
    match kr_get(ECO_USER_KEY) {
        Ok(u) if !u.is_empty() => SimpleResult { success: true, message: u },
        _ => SimpleResult { success: false, message: String::new() },
    }
}

#[tauri::command]
pub async fn ecobee_clear_credentials(
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<SimpleResult, String> {
    let _ = kr_del(ECO_USER_KEY);
    let _ = kr_del(ECO_PASS_KEY);
    let mut s = state.lock().await;
    s.token = None; s.token_exp = None;
    Ok(SimpleResult { success: true, message: "ecobee credentials cleared".into() })
}

// ── Commands: data ─────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn ecobee_list_buildings(
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<Vec<EcoBuilding>, String> {
    let body = ecobee_call(state.inner(), |client, token| async move {
        api_get(&client, &token, "/api/building", &[]).await
    }).await?;
    let mut out: Vec<EcoBuilding> = body.get("data").and_then(|d| d.as_array())
        .map(|a| a.iter().filter_map(parse_building).collect())
        .unwrap_or_default();
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

#[tauri::command]
pub async fn ecobee_get_thermostats(
    building_id: String,
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<Vec<EcoThermostat>, String> {
    let data = ecobee_call(state.inner(), |client, token| {
        let building_id = building_id.clone();
        async move { raw_thermostats(&client, &token, &building_id).await }
    }).await?;
    Ok(data.iter().filter_map(parse_thermostat).collect())
}

#[tauri::command]
pub async fn ecobee_set_setpoints(
    app: tauri::AppHandle,
    building_id: String,
    thermostat_id: String,
    changes: Vec<EcoSetpointChange>,
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<SimpleResult, String> {
    let audit = audit_log(&app);
    ecobee_call(state.inner(), |client, token| {
        let (bid, tid, changes, audit) = (building_id.clone(), thermostat_id.clone(), changes.clone(), audit.clone());
        async move { set_one(&client, &token, &bid, &tid, &changes, None, None, &audit, "setpoints", &tid).await }
    }).await?;
    Ok(SimpleResult { success: true, message: "Setpoints saved".into() })
}

#[tauri::command]
pub async fn ecobee_set_schedule(
    app: tauri::AppHandle,
    building_id: String,
    thermostat_id: String,
    schedule: Vec<Vec<String>>,
    days: Option<Vec<usize>>,
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<SimpleResult, String> {
    let audit = audit_log(&app);
    ecobee_call(state.inner(), |client, token| {
        let (bid, tid, schedule, days, audit) = (building_id.clone(), thermostat_id.clone(), schedule.clone(), days.clone(), audit.clone());
        async move { set_one(&client, &token, &bid, &tid, &[], Some(&schedule), days.as_deref(), &audit, "schedule", &tid).await }
    }).await?;
    Ok(SimpleResult { success: true, message: "Schedule saved".into() })
}

/// Apply a 7×48 schedule to many thermostats. `days` (when given) limits the
/// write to those day indices, preserving each store's other days.
#[tauri::command]
pub async fn ecobee_bulk_set_schedule(
    app: tauri::AppHandle,
    targets: Vec<EcoTarget>,
    schedule: Vec<Vec<String>>,
    days: Option<Vec<usize>>,
    concurrency: Option<usize>,
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<Vec<EcoBulkResult>, String> {
    let audit = audit_log(&app);
    let (client, token) = ensure(&mut *state.lock().await).await?;
    Ok(bulk_apply(client, token, targets, vec![], Some(schedule), days, concurrency.unwrap_or(6), audit, "bulk_schedule").await)
}

/// Run `set_one` over many targets with bounded concurrency. `workers` is clamped
/// to 1..=16 (default 6). Results preserve the input order.
async fn bulk_apply(
    client: Client, token: String, targets: Vec<EcoTarget>,
    changes: Vec<EcoSetpointChange>, schedule: Option<Vec<Vec<String>>>,
    schedule_days: Option<Vec<usize>>, workers: usize,
    audit: Arc<AuditLog>, action: &'static str,
) -> Vec<EcoBulkResult> {
    let sem = Arc::new(Semaphore::new(workers.clamp(1, 16)));
    let changes = Arc::new(changes);
    let schedule = Arc::new(schedule);
    let schedule_days = Arc::new(schedule_days);
    let token = Arc::new(token);

    let tasks = targets.into_iter().map(|t| {
        let sem = sem.clone();
        let client = client.clone();
        let token = token.clone();
        let changes = changes.clone();
        let schedule = schedule.clone();
        let schedule_days = schedule_days.clone();
        let audit = audit.clone();
        async move {
            let _permit = sem.acquire().await.unwrap();
            let label = t.label.clone().unwrap_or_else(|| t.thermostat_id.clone());
            let r = set_one(&client, token.as_str(), &t.building_id, &t.thermostat_id,
                            changes.as_slice(), (*schedule).as_ref(),
                            (*schedule_days).as_deref(), &audit, action, &label).await;
            match r {
                Ok(_) => EcoBulkResult { thermostat_id: t.thermostat_id, label, success: true, message: "OK".into() },
                Err(e) => EcoBulkResult { thermostat_id: t.thermostat_id, label, success: false, message: e },
            }
        }
    });
    join_all(tasks).await
}

/// Apply the same setpoint changes to many thermostats across stores.
#[tauri::command]
pub async fn ecobee_bulk_set_setpoints(
    app: tauri::AppHandle,
    targets: Vec<EcoTarget>,
    changes: Vec<EcoSetpointChange>,
    concurrency: Option<usize>,
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<Vec<EcoBulkResult>, String> {
    let audit = audit_log(&app);
    let (client, token) = ensure(&mut *state.lock().await).await?;
    Ok(bulk_apply(client, token, targets, changes, None, None, concurrency.unwrap_or(6), audit, "bulk_setpoints").await)
}

/// Apply setpoint changes AND a schedule to many thermostats in a SINGLE pass
/// (one GET→POST per thermostat, writing both climates and schedule together).
/// `days` (when given) limits the schedule write to those day indices.
#[tauri::command]
pub async fn ecobee_bulk_set_all(
    app: tauri::AppHandle,
    targets: Vec<EcoTarget>,
    changes: Vec<EcoSetpointChange>,
    schedule: Vec<Vec<String>>,
    days: Option<Vec<usize>>,
    concurrency: Option<usize>,
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<Vec<EcoBulkResult>, String> {
    let audit = audit_log(&app);
    let (client, token) = ensure(&mut *state.lock().await).await?;
    Ok(bulk_apply(client, token, targets, changes, Some(schedule), days, concurrency.unwrap_or(6), audit, "bulk_combined").await)
}

// ── Commands: passcodes ─────────────────────────────────────────────────────────

/// Set the lock passcode on a single thermostat.
#[tauri::command]
pub async fn ecobee_set_passcode(
    app: tauri::AppHandle,
    building_id: String,
    thermostat_id: String,
    code: String,
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<SimpleResult, String> {
    valid_code(&code)?;
    let audit = audit_log(&app);
    ecobee_call(state.inner(), |client, token| {
        let (bid, tid, code, audit) = (building_id.clone(), thermostat_id.clone(), code.clone(), audit.clone());
        async move { set_passcode_one(&client, &token, &bid, &tid, &code, &audit, &tid).await }
    }).await?;
    Ok(SimpleResult { success: true, message: "Passcode saved".into() })
}

/// Set the same passcode on many thermostats across stores.
#[tauri::command]
pub async fn ecobee_bulk_set_passcode(
    app: tauri::AppHandle,
    targets: Vec<EcoTarget>,
    code: String,
    concurrency: Option<usize>,
    state: tauri::State<'_, tokio::sync::Mutex<EcobeeState>>,
) -> Result<Vec<EcoBulkResult>, String> {
    valid_code(&code)?;
    let audit = audit_log(&app);
    let (client, token) = ensure(&mut *state.lock().await).await?;
    Ok(bulk_passcode(client, token, targets, code, concurrency.unwrap_or(6), audit).await)
}

/// Run `set_passcode_one` over many targets with bounded concurrency (1..=16).
async fn bulk_passcode(
    client: Client, token: String, targets: Vec<EcoTarget>, code: String, workers: usize,
    audit: Arc<AuditLog>,
) -> Vec<EcoBulkResult> {
    let sem = Arc::new(Semaphore::new(workers.clamp(1, 16)));
    let code = Arc::new(code);
    let token = Arc::new(token);

    let tasks = targets.into_iter().map(|t| {
        let sem = sem.clone();
        let client = client.clone();
        let token = token.clone();
        let code = code.clone();
        let audit = audit.clone();
        async move {
            let _permit = sem.acquire().await.unwrap();
            let label = t.label.clone().unwrap_or_else(|| t.thermostat_id.clone());
            match set_passcode_one(&client, token.as_str(), &t.building_id, &t.thermostat_id, code.as_str(), &audit, &label).await {
                Ok(_)  => EcoBulkResult { thermostat_id: t.thermostat_id, label, success: true,  message: "OK".into() },
                Err(e) => EcoBulkResult { thermostat_id: t.thermostat_id, label, success: false, message: e },
            }
        }
    });
    join_all(tasks).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn store_num_parsing() {
        assert_eq!(store_num_from("MP 3696 Nashville"), Some("3696".to_string()));
        assert_eq!(store_num_from("MP 3995 La Vergne 8537"), Some("3995".to_string()));
        assert_eq!(store_num_from("No Number Here"), None);
    }

    #[test]
    fn parses_thermostat_climates() {
        let v = json!({
            "id": "532590312529",
            "attributes": {
                "name": "ei",
                "settings": { "hvacMode": "auto" },
                "runtime": { "actualTemperature": 772, "actualHumidity": 40, "desiredHeat": 650, "desiredCool": 730, "connected": true },
                "program": {
                    "currentClimateRef": "home",
                    "climates": [
                        {"climateRef": "home", "name": "Home", "heatTemp": 650, "coolTemp": 730},
                        {"climateRef": "away", "name": "Away", "heatTemp": 620, "coolTemp": 820}
                    ]
                }
            }
        });
        let t = parse_thermostat(&v).unwrap();
        assert_eq!(t.actual_temperature, 772);
        assert_eq!(t.current_climate_ref, "home");
        assert_eq!(t.climates.len(), 2);
        assert_eq!(t.climates[0].cool_temp, 730);
    }
}
