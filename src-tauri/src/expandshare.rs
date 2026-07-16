// ExpandShare integration — operational reporting + checklists across the
// Region → territory/district → store hierarchy (your ExpandShare company).
//
// Two backing services, one cookie jar:
//   • app.expandshare.com        — Django session (sessionid + csrftoken + my_company_id).
//                                   Login happens here; it also issues the shared
//                                   `es_auth_token` JWT cookie used by olympus.
//   • olympus.prod.expandshare.com — the reporting/ops API (/api/v1/...). Reads the
//                                   es_auth_token cookie; expects app.expandshare.com
//                                   as Origin/Referer.
//
// Hierarchy is walked entirely through the reporting endpoint:
//   home_location → root id (e.g. 9193) → location_report children → … → store
//   (a node with is_management_level == false).
//
// Overviews-first: every node (region/district/store) exposes a rollup report so
// data doesn't have to be forced into the individual-store view. Drill into a
// store for per-checklist item status + history.
//
// NOTE: the login POST itself was not present in the reference HARs. `es_login`
// implements the standard Django form-login flow but its URL/field names are
// marked TODO and must be confirmed against a real login HAR before it works.

use keyring::Entry;
use reqwest::{Client, header};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio::time::{sleep, Duration};
use futures::future::join_all;

use crate::vnc_manager::SimpleResult;

const SERVICE_NAME:  &str = "AhiyakawoVNC";
const ES_EMAIL_KEY:  &str = "expandshare_email";
const ES_PASS_KEY:   &str = "expandshare_password";

const APP_BASE:     &str = "https://app.expandshare.com";
const OLYMPUS_BASE: &str = "https://olympus.prod.expandshare.com";

// Confirmed from expandshare_login.har: POST /login/ with form {email, passwd},
// seeded by a GET /login/ for the csrftoken cookie. 302 → / on success.
const LOGIN_PATH:   &str = "/login/";

// ── Keyring helpers ───────────────────────────────────────────────────────────

fn kr_set(key: &str, val: &str) -> Result<(), String> {
    Entry::new(SERVICE_NAME, key)
        .map_err(|e| format!("keyring entry: {e}"))?
        .set_password(val)
        .map_err(|e| format!("keyring set: {e}"))
}

fn kr_get(key: &str) -> Result<String, String> {
    Entry::new(SERVICE_NAME, key)
        .map_err(|e| format!("keyring entry: {e}"))?
        .get_password()
        .map_err(|e| format!("keyring get: {e}"))
}

fn kr_del(key: &str) -> Result<(), String> {
    Entry::new(SERVICE_NAME, key)
        .map_err(|e| format!("keyring entry: {e}"))?
        .delete_credential()
        .map_err(|e| format!("keyring delete: {e}"))
}

// ── Session state ─────────────────────────────────────────────────────────────

pub struct ExpandShareState {
    pub client: Option<Client>,
}

impl ExpandShareState {
    pub fn new() -> Self { Self { client: None } }
}

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

fn build_client() -> Result<Client, String> {
    // No auto-redirect: a successful login answers 302 → / and a rejected one
    // re-renders /login/ (200). We check the 302 explicitly. The browser UA keeps
    // the WAF from serving a challenge page to a headless client.
    Client::builder()
        .cookie_store(true)
        .user_agent(UA)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("HTTP client build failed: {e}"))
}

/// ExpandShare form login (POST /login/ with email + passwd). A GET first seeds
/// the csrftoken cookie; a 302 response means success.
async fn es_login(client: &Client) -> Result<(), String> {
    let email = kr_get(ES_EMAIL_KEY)
        .map_err(|_| "No ExpandShare credentials saved — add them in Settings.".to_string())?;
    let password = kr_get(ES_PASS_KEY)
        .map_err(|_| "No ExpandShare credentials saved — add them in Settings.".to_string())?;

    // Seed csrftoken (+ session) cookies into the jar.
    client.get(format!("{APP_BASE}{LOGIN_PATH}"))
        .header(header::USER_AGENT, UA)
        .send().await
        .map_err(|e| format!("ExpandShare login seed failed: {e}"))?;

    let res = client
        .post(format!("{APP_BASE}{LOGIN_PATH}"))
        .header(header::ORIGIN, APP_BASE)
        .header(header::REFERER, format!("{APP_BASE}{LOGIN_PATH}"))
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .form(&[
            ("email",  email.as_str()),
            ("passwd", password.as_str()),
        ])
        .send().await
        .map_err(|e| format!("ExpandShare login failed: {e}"))?;

    let status = res.status();
    // 302 (or any redirect away from the login page) = success.
    if status.is_redirection() {
        return Ok(());
    }
    // Otherwise report what actually came back so we can tell creds-rejected
    // (200 login re-render) from a WAF block / server error.
    let body = res.text().await.unwrap_or_default();
    let snippet: String = body.chars().take(180).collect();
    Err(format!("ExpandShare login failed (HTTP {status}). {}",
        if status == 200 { "Credentials rejected, or a WAF challenge was returned.".to_string() } else { snippet.trim().to_string() }))
}

async fn ensure_logged_in(state: &mut ExpandShareState) -> Result<Client, String> {
    if state.client.is_none() {
        let client = build_client()?;
        es_login(&client).await?;
        state.client = Some(client);
    }
    Ok(state.client.as_ref().unwrap().clone())
}

/// GET + parse JSON with retry on transient gateway errors (502/503/504) and
/// network failures. `label` is used in error messages. Up to 4 attempts.
async fn get_json_retry(req: reqwest::RequestBuilder, label: &str) -> Result<Value, String> {
    let mut last = String::new();
    for attempt in 0..4u32 {
        // RequestBuilder isn't Clone-safe across awaits in all cases, so rebuild via try_clone.
        let r = match req.try_clone() {
            Some(b) => b.send().await,
            None => return Err(format!("{label}: request not retryable")),
        };
        match r {
            Ok(res) => {
                let code = res.status();
                if code == 401 || code == 403 {
                    return Err("ExpandShare session expired or unauthorized.".into());
                }
                if code.is_success() {
                    return res.json::<Value>().await.map_err(|e| format!("{label}: bad JSON: {e}"));
                }
                // 502/503/504 (and 500) are transient — back off and retry.
                let transient = matches!(code.as_u16(), 500 | 502 | 503 | 504);
                let body: String = res.text().await.unwrap_or_default().chars().take(160).collect();
                last = format!("{label} returned {code}: {}", body.trim());
                if !transient || attempt == 3 { return Err(last); }
            }
            Err(e) => {
                last = format!("{label}: request failed: {e}");
                if attempt == 3 { return Err(last); }
            }
        }
        sleep(Duration::from_millis(400 * (attempt as u64 + 1) * (attempt as u64 + 1))).await; // 0.4s, 1.6s, 3.6s
    }
    Err(last)
}

/// GET an olympus API path with the headers the service expects, parse JSON.
async fn olympus_get(client: &Client, path: &str) -> Result<Value, String> {
    let req = client
        .get(format!("{OLYMPUS_BASE}{path}"))
        .header(header::ORIGIN, APP_BASE)
        .header(header::REFERER, format!("{APP_BASE}/"));
    get_json_retry(req, "ExpandShare (olympus)").await
}

async fn app_get(client: &Client, path: &str) -> Result<Value, String> {
    let req = client
        .get(format!("{APP_BASE}{path}"))
        .header(header::USER_AGENT, UA)
        .header(header::REFERER, format!("{APP_BASE}/"));
    get_json_retry(req, "ExpandShare (app)").await
}

/// Run an ExpandShare API op with self-healing re-login: if it reports an
/// expired/unauthorized session, drop the cached client, log in again, and retry
/// once — so the module recovers mid-session without an app restart.
async fn es_call<T, F, Fut>(
    state: &tokio::sync::Mutex<ExpandShareState>,
    op: F,
) -> Result<T, String>
where
    F: Fn(Client) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    for attempt in 0..2 {
        let client = ensure_logged_in(&mut *state.lock().await).await?;
        match op(client).await {
            Err(e) if attempt == 0 && (e.contains("session expired") || e.contains("unauthorized")) => {
                state.lock().await.client = None; // force a fresh login
            }
            other => return other,
        }
    }
    unreachable!()
}

// ── Data types ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EsLocation {
    pub id: i64,
    #[serde(default)] pub label: String,
    #[serde(default)] pub is_territory: bool,
    #[serde(default)] pub is_management_level: bool,
}

/// A reporting rollup for one node (region / district / store). Only the fields
/// the overview UI consumes are typed; the rest of the payload is ignored.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EsLocationReport {
    pub id: i64,
    pub location: EsLocation,
    #[serde(rename = "location__display_name", default)] pub location_display_name: String,
    #[serde(default)] pub daily_ops_reporting_date: String,

    // String percentages as returned by the API ("35", "73", …).
    #[serde(default)] pub todays_ops_percent_completed: String,
    #[serde(default)] pub yesterdays_ops_percent_completed: String,
    #[serde(default)] pub seven_day_ops_percent_completed: String,
    #[serde(default)] pub thirty_day_ops_percent_completed: String,
    #[serde(default)] pub avg_audit_score: String,
    #[serde(default)] pub periodic_percent_completed: String,
    #[serde(default)] pub audits_percent_completed: String,

    // Counts used for completion / overdue framing.
    #[serde(default)] pub audits_due: i64,
    #[serde(default)] pub audits_assigned: i64,
    #[serde(default)] pub audit_overdue_count: i64,
    #[serde(default)] pub periodic_due: i64,
    #[serde(default)] pub periodic_assigned: i64,
    #[serde(default)] pub periodic_overdue_count: i64,
    #[serde(default)] pub overdue_task_count: i64,
    #[serde(default)] pub incomplete_task_count: i64,
    #[serde(default)] pub total_task_count: i64,
    #[serde(default)] pub total_ops_assigned: i64,
    #[serde(default)] pub total_ops_completed: i64,
    #[serde(default)] pub yesterday_ops_assigned: i64,
    #[serde(default)] pub yesterday_ops_completed: i64,
    #[serde(default)] pub location_count: i64,
    #[serde(default)] pub modified: String,
}

#[derive(Debug, Deserialize)]
#[allow(dead_code)] // count/next retained for future pagination
struct Paginated {
    #[serde(default)] count: i64,
    #[serde(default)] next: Option<String>,
    #[serde(default)] results: Vec<Value>,
}

/// One routine task (a checklist) at a location, normalized across the
/// operations / periodic / audits endpoints into a single overview shape.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EsChecklistItem {
    pub id: i64,
    pub label: String,
    pub checklist: i64,
    pub frequency: String,
    pub is_active: bool,
    pub is_archived: bool,
    pub time_due: Option<String>,
    pub due_every_in_days: Option<i64>,
    // Daily/operations + audits: today's instances.
    pub completed_count: i64,
    pub total_count: i64,
    pub completed: bool,
    // Periodic: scheduling + last touch.
    pub days_remaining: Option<i64>,
    pub due_date: Option<String>,
    pub last_completed_date: Option<String>,
    pub last_completed_by: Option<String>,
    // Most recent audit score from the last completed submission, when scored.
    pub last_score: Option<f64>,
    pub last_max_score: Option<f64>,
    pub overdue: bool,
}

/// Pull (final_score, max_score) out of a checklist_response (form_data or esform_response).
fn score_from(cr: &Value) -> (Option<f64>, Option<f64>) {
    let fd = cr.get("form_data");
    let es = cr.get("esform_response");
    let pick = |k: &str| fd.and_then(|f| f.get(k)).and_then(|x| x.as_f64())
        .or_else(|| es.and_then(|e| e.get(k)).and_then(|x| x.as_f64()));
    (pick("final_score"), pick("max_score"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EsHistoryItem {
    pub id: i64,
    #[serde(default)] pub completed_date: Option<String>,
    #[serde(default)] pub created_date: Option<String>,
    #[serde(default)] pub over_due_submission: bool,
    pub completed_by: Option<String>,
}

// ── Normalization (pure; unit-tested against HAR fixtures) ─────────────────────

/// Collapse a routine_tasks/{operations,audits} result into an overview item.
pub fn normalize_routine_task(v: &Value) -> EsChecklistItem {
    let daily = v.get("daily_tasks").and_then(|d| d.as_array()).cloned().unwrap_or_default();
    let total = daily.len() as i64;
    let completed = daily.iter()
        .filter(|t| t.get("completed_date").map(|c| !c.is_null()).unwrap_or(false))
        .count() as i64;

    // Periodic items carry irregular_tasks with last_submission instead.
    let irr = v.get("irregular_tasks").and_then(|d| d.as_array()).cloned().unwrap_or_default();
    let first_irr = irr.first();
    let days_remaining = first_irr.and_then(|t| t.get("days_remaining")).and_then(|x| x.as_i64());
    let due_date = first_irr.and_then(|t| t.get("due_date")).and_then(|x| x.as_str()).map(String::from);
    let last_sub = first_irr.and_then(|t| t.get("last_submission"));
    let last_completed_date = last_sub
        .and_then(|s| s.get("checklist_response"))
        .and_then(|c| c.get("form_data"))
        .and_then(|f| f.get("submitted_date"))
        .and_then(|x| x.as_str())
        .or_else(|| last_sub.and_then(|s| s.get("completed_date")).and_then(|x| x.as_str()))
        .map(String::from);
    let last_completed_by = last_sub
        .and_then(|s| s.get("checklist_response"))
        .and_then(|c| c.get("owner"))
        .and_then(|o| o.get("fullname"))
        .and_then(|x| x.as_str())
        .map(String::from);

    // Score from the periodic last submission (if scored).
    let (mut last_score, mut last_max_score) = last_sub
        .and_then(|s| s.get("checklist_response"))
        .map(score_from)
        .unwrap_or((None, None));

    // For operations/audits (daily_tasks): the "last touched" is the most recently
    // completed instance and who completed it (+ its score, for audits).
    let mut daily_last_date: Option<String> = None;
    let mut daily_last_by: Option<String> = None;
    for t in &daily {
        if let Some(cd) = t.get("completed_date").and_then(|x| x.as_str()) {
            if daily_last_date.as_deref().map(|cur| cd > cur).unwrap_or(true) {
                daily_last_date = Some(cd.to_string());
                daily_last_by = t.get("completed_by").and_then(|c| c.get("fullname")).and_then(|x| x.as_str()).map(String::from);
                if let Some(cr) = t.get("checklist_response") {
                    let (s, m) = score_from(cr);
                    last_score = s; last_max_score = m;
                }
            }
        }
    }
    let last_completed_date = last_completed_date.or(daily_last_date);
    let last_completed_by = last_completed_by.or(daily_last_by);

    EsChecklistItem {
        id: v.get("id").and_then(|x| x.as_i64()).unwrap_or(0),
        label: v.get("label").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        checklist: v.get("checklist").and_then(|x| x.as_i64()).unwrap_or(0),
        frequency: v.get("frequency").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        is_active: v.get("is_active").and_then(|x| x.as_bool()).unwrap_or(false),
        is_archived: v.get("is_archived").and_then(|x| x.as_bool()).unwrap_or(false),
        time_due: v.get("time_due").and_then(|x| x.as_str()).map(String::from),
        due_every_in_days: v.get("due_every_in_days").and_then(|x| x.as_i64()),
        completed_count: completed,
        total_count: total,
        completed: total > 0 && completed == total,
        days_remaining,
        due_date,
        last_completed_date,
        last_completed_by,
        last_score,
        last_max_score,
        overdue: days_remaining.map(|d| d < 0).unwrap_or(false),
    }
}

pub fn normalize_history(v: &Value) -> EsHistoryItem {
    let by = v.get("completed_by").and_then(|c| c.get("fullname")).and_then(|x| x.as_str()).map(String::from);
    EsHistoryItem {
        id: v.get("id").and_then(|x| x.as_i64()).unwrap_or(0),
        completed_date: v.get("completed_date").and_then(|x| x.as_str()).map(String::from),
        created_date: v.get("created_date").and_then(|x| x.as_str()).map(String::from),
        over_due_submission: v.get("over_due_submission").and_then(|x| x.as_bool()).unwrap_or(false),
        completed_by: by,
    }
}

// ── Commands: credentials ──────────────────────────────────────────────────────

#[tauri::command]
pub async fn expandshare_save_credentials(email: String, password: String) -> SimpleResult {
    match (kr_set(ES_EMAIL_KEY, &email), kr_set(ES_PASS_KEY, &password)) {
        (Ok(_), Ok(_)) => SimpleResult { success: true, message: email },
        (Err(e), _) | (_, Err(e)) => SimpleResult { success: false, message: e },
    }
}

#[tauri::command]
pub async fn expandshare_has_credentials() -> SimpleResult {
    match kr_get(ES_EMAIL_KEY) {
        Ok(email) if !email.is_empty() => SimpleResult { success: true, message: email },
        _ => SimpleResult { success: false, message: String::new() },
    }
}

#[tauri::command]
pub async fn expandshare_clear_credentials(
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<SimpleResult, String> {
    let _ = kr_del(ES_EMAIL_KEY);
    let _ = kr_del(ES_PASS_KEY);
    state.lock().await.client = None;
    Ok(SimpleResult { success: true, message: "ExpandShare credentials cleared".into() })
}

// ── Commands: hierarchy + overviews ────────────────────────────────────────────

/// The user's home/root location (top of the accessible tree).
#[tauri::command]
pub async fn expandshare_root(
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<EsLocation, String> {
    let v = es_call(state.inner(), |client| async move {
        app_get(&client, "/api/v2/team/home_location/profile/").await
    }).await?;
    let id = v.get("id").and_then(|x| x.as_i64()).ok_or("home location has no id")?;
    let label = v.get("daily_stats").and_then(|d| d.get("display_name")).and_then(|x| x.as_str())
        .unwrap_or("").to_string();
    let is_mgmt = v.get("daily_stats").and_then(|d| d.get("is_management_level")).and_then(|x| x.as_bool())
        .unwrap_or(true);
    Ok(EsLocation { id, label, is_territory: is_mgmt, is_management_level: is_mgmt })
}

/// Direct children of a node, each with its rollup report. Empty = leaf (store).
#[tauri::command]
pub async fn expandshare_children(
    location_id: i64,
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<Vec<EsLocationReport>, String> {
    let v = es_call(state.inner(), |client| async move {
        let path = format!(
            "/api/v1/reporting/location_report/?only_include_locations_with_checklist=false&page=1&location_root={location_id}&direct_children_from_location={location_id}"
        );
        olympus_get(&client, &path).await
    }).await?;
    let page: Paginated = serde_json::from_value(v).map_err(|e| format!("parse children: {e}"))?;
    Ok(page.results.into_iter()
        .filter_map(|r| serde_json::from_value::<EsLocationReport>(r).ok())
        .collect())
}

/// The rollup report for a single node.
#[tauri::command]
pub async fn expandshare_location_report(
    location_id: i64,
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<EsLocationReport, String> {
    let v = es_call(state.inner(), |client| async move {
        olympus_get(&client, &format!("/api/v1/reporting/location_report/{location_id}/")).await
    }).await?;
    serde_json::from_value(v).map_err(|e| format!("parse report: {e}"))
}

// ── Aggregate: all stores ──────────────────────────────────────────────────────

async fn fetch_children(client: &Client, location_id: i64) -> Result<Vec<EsLocationReport>, String> {
    let path = format!(
        "/api/v1/reporting/location_report/?only_include_locations_with_checklist=false&page=1&location_root={location_id}&direct_children_from_location={location_id}"
    );
    let v = olympus_get(client, &path).await?;
    let page: Paginated = serde_json::from_value(v).map_err(|e| format!("parse children: {e}"))?;
    Ok(page.results.into_iter()
        .filter_map(|r| serde_json::from_value::<EsLocationReport>(r).ok())
        .collect())
}

async fn home_root_id(client: &Client) -> Result<i64, String> {
    let v = app_get(client, "/api/v2/team/home_location/profile/").await?;
    v.get("id").and_then(|x| x.as_i64()).ok_or_else(|| "home location has no id".into())
}

/// Walk the location tree (BFS, level-parallel) and collect every leaf store's
/// rollup report. Management nodes (territories/districts) are recursed, not returned.
async fn collect_all_stores(client: &Client) -> Result<Vec<EsLocationReport>, String> {
    let root = home_root_id(client).await?;
    let mut frontier = vec![root];
    let mut stores: Vec<EsLocationReport> = Vec::new();
    let mut guard = 0;
    while !frontier.is_empty() && guard < 12 {
        guard += 1;
        let lists = join_all(frontier.iter().map(|id| fetch_children(client, *id))).await;
        let mut next = Vec::new();
        for list in lists {
            for rep in list.map_err(|e| e)? {
                if rep.location.is_management_level && rep.location_count > 0 {
                    next.push(rep.location.id);
                } else {
                    stores.push(rep);
                }
            }
        }
        frontier = next;
    }
    stores.sort_by(|a, b| {
        let an = if a.location_display_name.is_empty() { &a.location.label } else { &a.location_display_name };
        let bn = if b.location_display_name.is_empty() { &b.location.label } else { &b.location_display_name };
        an.to_lowercase().cmp(&bn.to_lowercase())
    });
    Ok(stores)
}

/// Flat rollup for EVERY store — powers the cross-store Overview (daily/periodic/
/// audit at a glance, no drill-down needed).
#[tauri::command]
pub async fn expandshare_all_stores(
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<Vec<EsLocationReport>, String> {
    es_call(state.inner(), |client| async move {
        collect_all_stores(&client).await
    }).await
}

#[derive(Debug, Clone, Serialize)]
pub struct EsTrainingRow {
    pub id: i64,
    pub name: String,
    pub total_users: i64,
    pub certified_users: i64,
    pub users_in_training: i64,
    pub overdue_users: i64,
    pub total_certifications: i64,
    pub percent_cross_trained: f64,
    // Employee training completion: cert-event completions / assignments.
    pub cert_assigned: i64,
    pub cert_completed: i64,
    pub training_pct: f64,
}

fn parse_training(id: i64, name: String, v: &Value) -> EsTrainingRow {
    let d = v.get("daily_stats");
    let gi = |k: &str| d.and_then(|x| x.get(k)).and_then(|x| x.as_i64()).unwrap_or(0);
    let gf = |k: &str| d.and_then(|x| x.get(k)).and_then(|x| x.as_f64()).unwrap_or(0.0);
    let cert_assigned = gi("total_cert_event_assignments");
    let cert_completed = gi("total_cert_event_completions");
    EsTrainingRow {
        id, name,
        total_users: gi("total_users"),
        certified_users: gi("certified_users"),
        users_in_training: gi("users_in_training"),
        overdue_users: gi("overdue_users"),
        total_certifications: gi("total_certifications"),
        percent_cross_trained: gf("percent_of_cross_trained_users"),
        cert_assigned,
        cert_completed,
        training_pct: if cert_assigned > 0 { cert_completed as f64 / cert_assigned as f64 * 100.0 } else { 0.0 },
    }
}

/// Training/learning summary for EVERY store (certified, in-training, overdue, …).
/// Fetches each store's profile with bounded concurrency.
#[tauri::command]
pub async fn expandshare_all_training(
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<Vec<EsTrainingRow>, String> {
    es_call(state.inner(), |client| async move {
        let stores = collect_all_stores(&client).await?;
        let targets: Vec<(i64, String)> = stores.into_iter().map(|s| {
            let name = if s.location_display_name.is_empty() { s.location.label } else { s.location_display_name };
            (s.location.id, name)
        }).collect();

        let sem = Arc::new(Semaphore::new(5)); // gentle on the olympus/app gateway
        let client = Arc::new(client);
        let tasks = targets.into_iter().map(|(id, name)| {
            let sem = sem.clone();
            let client = client.clone();
            async move {
                let _permit = sem.acquire().await.unwrap();
                match app_get(&client, &format!("/api/v2/team/location/{id}/profile")).await {
                    Ok(v) => Some(parse_training(id, name, &v)),
                    Err(_) => None,
                }
            }
        });
        let rows: Vec<EsTrainingRow> = join_all(tasks).await.into_iter().flatten().collect();
        Ok(rows)
    }).await
}

// ── Members + per-user learning tracks (individual training drill-down) ─────────

#[derive(Debug, Clone, Serialize)]
pub struct EsMember {
    pub user_id: i64,
    pub full_name: String,
    pub email: String,
    pub role: String,
    pub career_role: String,
    // Training-event progress (general learning).
    pub event_assigned: i64,
    pub event_completed: i64,
    pub training_pct: f64,
    // Role certification-requirement progress (distinct from training events).
    pub cert_assigned: i64,
    pub cert_completed: i64,
    pub cert_pct: f64,
}

fn parse_member(v: &Value) -> EsMember {
    let user = v.get("user");
    let assigned = v.get("event_assignment_count").and_then(|x| x.as_i64()).unwrap_or(0);
    let completed = v.get("event_completion_count").and_then(|x| x.as_i64()).unwrap_or(0);
    let cert_assigned = v.get("cert_requirements_assigned").and_then(|x| x.as_i64()).unwrap_or(0);
    let cert_completed = v.get("cert_requirements_completed").and_then(|x| x.as_i64()).unwrap_or(0);
    // user_career_role may be null, a string, or an object — read a name defensively.
    let career_role = v.get("user_career_role").map(|cr| {
        if let Some(s) = cr.as_str() { s.to_string() }
        else {
            cr.get("name").or_else(|| cr.get("display_name")).or_else(|| cr.get("title"))
                .or_else(|| cr.get("career_role").and_then(|x| x.get("name")))
                .and_then(|x| x.as_str()).unwrap_or("").to_string()
        }
    }).unwrap_or_default();
    EsMember {
        user_id: user.and_then(|u| u.get("id")).and_then(|x| x.as_i64()).unwrap_or(0),
        full_name: user.and_then(|u| u.get("full_name")).and_then(|x| x.as_str()).unwrap_or("").to_string(),
        email: user.and_then(|u| u.get("email")).and_then(|x| x.as_str()).unwrap_or("").to_string(),
        role: user.and_then(|u| u.get("user_roles")).and_then(|r| r.as_array())
            .and_then(|a| a.first())
            .and_then(|r| r.get("role")).and_then(|r| r.get("display_name"))
            .and_then(|x| x.as_str()).unwrap_or("").to_string(),
        career_role,
        event_assigned: assigned,
        event_completed: completed,
        training_pct: if assigned > 0 { completed as f64 / assigned as f64 * 100.0 } else { 0.0 },
        cert_assigned,
        cert_completed,
        cert_pct: if cert_assigned > 0 { cert_completed as f64 / cert_assigned as f64 * 100.0 } else { 0.0 },
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct EsLearningTrack {
    pub id: i64,
    pub title: String,
    pub items_completed: i64,
    pub items_total: i64,
    pub percentage_complete: f64,
    pub status: String,
    pub due_date: Option<String>,
    pub days_remaining: Option<i64>,
    pub completed_date: Option<String>,
}

fn parse_learningtrack(v: &Value) -> EsLearningTrack {
    EsLearningTrack {
        id: v.get("id").and_then(|x| x.as_i64()).unwrap_or(0),
        title: v.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        items_completed: v.get("items_completed").and_then(|x| x.as_i64()).unwrap_or(0),
        items_total: v.get("items_total").and_then(|x| x.as_i64()).unwrap_or(0),
        percentage_complete: v.get("percentage_complete").and_then(|x| x.as_f64()).unwrap_or(0.0),
        status: v.get("status").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        due_date: v.get("due_date").and_then(|x| x.as_str()).map(String::from),
        days_remaining: v.get("days_remaining").and_then(|x| x.as_i64()),
        completed_date: v.get("completed_date").and_then(|x| x.as_str()).map(String::from),
    }
}

/// Walk every page of an app.expandshare paginated list, returning all `results`.
async fn app_get_paged(client: &Client, base: &str) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    let mut page = 1;
    loop {
        let sep = if base.contains('?') { '&' } else { '?' };
        let v = app_get(client, &format!("{base}{sep}page={page}")).await?;
        let results = v.get("results").and_then(|r| r.as_array()).cloned().unwrap_or_default();
        let empty = results.is_empty();
        out.extend(results);
        let has_next = v.get("next").map(|n| !n.is_null()).unwrap_or(false);
        if empty || !has_next || page >= 50 { break; }
        page += 1;
    }
    Ok(out)
}

/// Active members of a location, each with their overall training completion.
#[tauri::command]
pub async fn expandshare_location_members(
    location_id: i64,
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<Vec<EsMember>, String> {
    let rows = es_call(state.inner(), |client| async move {
        let base = format!("/api/v2/certs/locations/{location_id}/members/?include_child_locations=false&is_active=true");
        app_get_paged(&client, &base).await
    }).await?;
    let mut out: Vec<EsMember> = rows.iter().map(parse_member).collect();
    out.sort_by(|a, b| a.full_name.to_lowercase().cmp(&b.full_name.to_lowercase()));
    Ok(out)
}

/// One user's learning tracks — their training checklist (items done / in progress).
#[tauri::command]
pub async fn expandshare_user_learningtracks(
    user_id: i64,
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<Vec<EsLearningTrack>, String> {
    let rows = es_call(state.inner(), |client| async move {
        let base = format!("/api/v2/people/user/{user_id}/training/learningtracks/?page_size=50");
        app_get_paged(&client, &base).await
    }).await?;
    Ok(rows.iter().map(parse_learningtrack).collect())
}

// ── Commands: checklists ───────────────────────────────────────────────────────

/// `kind` ∈ {"operations", "periodic", "audits"} → checklist items for a location.
#[tauri::command]
pub async fn expandshare_checklist(
    location_id: i64,
    kind: String,
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<Vec<EsChecklistItem>, String> {
    let kind = match kind.as_str() {
        "operations" | "daily" => "operations",
        "periodic" => "periodic",
        "audits" | "audit" => "audits",
        other => return Err(format!("unknown checklist kind: {other}")),
    };
    let v = es_call(state.inner(), |client| async move {
        let path = format!("/api/v1/ops/routine_tasks/{kind}/?location={location_id}&page=1");
        olympus_get(&client, &path).await
    }).await?;
    let page: Paginated = serde_json::from_value(v).map_err(|e| format!("parse checklist: {e}"))?;
    Ok(page.results.iter().map(normalize_routine_task).collect())
}

/// Submission history for one periodic/irregular task at a location (newest first).
#[tauri::command]
pub async fn expandshare_task_history(
    task_id: i64,
    location_id: i64,
    state: tauri::State<'_, tokio::sync::Mutex<ExpandShareState>>,
) -> Result<Vec<EsHistoryItem>, String> {
    let v = es_call(state.inner(), |client| async move {
        let path = format!("/api/v1/ops/irregular_task_history/{task_id}/location/{location_id}/?fromDate=&toDate=&page=1");
        olympus_get(&client, &path).await
    }).await?;
    let page: Paginated = serde_json::from_value(v).map_err(|e| format!("parse history: {e}"))?;
    Ok(page.results.iter().map(normalize_history).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_operations_task() {
        let v = json!({
            "id": 2373, "label": "PEP Test", "frequency": "1", "checklist": 3105,
            "is_active": true, "is_archived": false, "time_due": "11:00:00", "due_every_in_days": 30,
            "daily_tasks": [
                {"id": 1, "completed_date": null, "completed_by": null},
                {"id": 2, "completed_date": "2026-06-11T10:00:00Z", "completed_by": {"id": 5, "fullname": "Jane"}}
            ],
            "irregular_tasks": []
        });
        let item = normalize_routine_task(&v);
        assert_eq!(item.label, "PEP Test");
        assert_eq!(item.total_count, 2);
        assert_eq!(item.completed_count, 1);
        assert!(!item.completed);
    }

    #[test]
    fn parses_periodic_task_last_submission() {
        let v = json!({
            "id": 5030, "label": "Dough Log", "frequency": "1", "checklist": 6606,
            "is_active": true, "is_archived": false, "time_due": "12:00:00",
            "daily_tasks": [],
            "irregular_tasks": [{
                "id": 31951, "days_remaining": -34, "due_date": "2026-05-08T14:23:19Z",
                "last_submission": {
                    "checklist_response": {
                        "form_data": {"submitted_date": "2026-04-10T16:52:23Z"},
                        "owner": {"id": 1001, "fullname": "Jane Doe"}
                    }
                }
            }]
        });
        let item = normalize_routine_task(&v);
        assert_eq!(item.days_remaining, Some(-34));
        assert!(item.overdue);
        assert_eq!(item.last_completed_by.as_deref(), Some("Jane Doe"));
        assert_eq!(item.last_completed_date.as_deref(), Some("2026-04-10T16:52:23Z"));
    }

    #[test]
    fn parses_history_item() {
        let v = json!({
            "id": 1256902, "completed_date": "2026-04-10T16:52:23Z",
            "created_date": "2026-04-10T16:50:06Z", "over_due_submission": true,
            "completed_by": {"id": 1001, "fullname": "Jane Doe"}
        });
        let h = normalize_history(&v);
        assert!(h.over_due_submission);
        assert_eq!(h.completed_by.as_deref(), Some("Jane Doe"));
    }

    #[test]
    fn parses_location_report() {
        let v = json!({
            "id": 1932,
            "location": {"id": 9194, "label": "Doug Prickett", "is_territory": true, "is_management_level": true},
            "location__display_name": "Doug Prickett",
            "todays_ops_percent_completed": "35", "audits_percent_completed": "87",
            "periodic_percent_completed": "41", "location_count": 8, "periodic_due": 157
        });
        let r: EsLocationReport = serde_json::from_value(v).unwrap();
        assert_eq!(r.location.id, 9194);
        assert_eq!(r.todays_ops_percent_completed, "35");
        assert_eq!(r.location_count, 8);
    }
}
