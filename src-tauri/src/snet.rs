// Snet PBXware integration — DID pause/resume via operation times date exceptions.

use keyring::Entry;
use regex::Regex;
use reqwest::{Client, redirect};
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Instant, Duration};
use tokio::sync::{Mutex as TokioMutex, Semaphore};
use futures::future::join_all;
use chrono::Local;

use crate::vnc_manager::SimpleResult;

const SERVICE_NAME:    &str = "AhiyakawoVNC";
const PBX_EMAIL_KEY:   &str = "pbx_email";
const PBX_PASSWORD_KEY: &str = "pbx_password";
const BASE_URL:        &str = "https://pbx.example.net/";
pub const DEFAULT_DENY_CODE: &str = "000000";

// ── Deny action codes ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DenyActionCode {
    pub code:        String,
    pub description: String,
    pub transcript:  String,
}

fn deny_action_codes() -> Vec<DenyActionCode> {
    vec![
        DenyActionCode {
            code:        "000000".into(),
            description: "Deny Access".into(),
            transcript:  "We're sorry, this location is temporarily unavailable. Please call back later.".into(),
        },
    ]
}

// ── DID / schedule types ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DidEntry {
    pub id:            String,      // internal PBX numeric id from edit link
    pub number:        String,      // 10-digit phone number
    pub name:          String,      // full label, e.g. "Example Store ORG-3974-2150"
    pub store_numbers: Vec<String>, // all 4-digit groups from ORG-XXXX[-YYYY]
    pub destination:   String,      // "Ring Group - 703974" | "Deny Access"
    pub status:        String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DateException {
    pub desc:      String,
    pub dest:      String,
    pub date_from: String, // YYYY-MM-DD
    pub date_to:   String,
    pub time_from: String, // HH:MM 24hr
    pub time_to:   String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenDaysRow {
    pub desc:      String,
    pub days:      Vec<String>, // "1"=Mon .. "7"=Sun
    pub time_from: String,
    pub time_to:   String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OperationTimesState {
    pub did_id:         String,
    pub aastatus:       String, // "1"=enabled "0"=disabled
    pub aaoperator:     String, // after-hours fallback destination id
    pub aa_ot_greeting: String,
    pub exceptions:     Vec<DateException>,
    pub open_days:      Vec<OpenDaysRow>,
}

// ── Session state ─────────────────────────────────────────────────────────────

pub struct SnetState {
    pub client: Option<Client>,
    // Fleet-wide DID list is large and rarely changes — cache the parsed rows so
    // per-store lookups don't re-download + re-parse the whole table each time.
    pub dids: Option<(Instant, Vec<DidEntry>)>,
    // IVR list (3 pages) is also fleet-wide + reused by the SNET tab and Pause view.
    pub ivrs: Option<(Instant, Vec<IvrEntry>)>,
}

impl SnetState {
    pub fn new() -> Self { Self { client: None, dids: None, ivrs: None } }
}

const DID_CACHE_TTL: Duration = Duration::from_secs(300); // 5 min

/// Parsed DID list, from cache when fresh, otherwise fetched (re-login-aware) + cached.
async fn cached_dids(state: &mut SnetState) -> Result<Vec<DidEntry>, String> {
    if let Some((t, d)) = &state.dids {
        if t.elapsed() < DID_CACHE_TTL { return Ok(d.clone()); }
    }
    let html = fetch_dids_authed(state).await?;
    let dids = parse_dids(&html);
    state.dids = Some((Instant::now(), dids.clone()));
    Ok(dids)
}

/// IVR list, from cache when fresh, otherwise fetched (3 pages, re-login-aware) + cached.
async fn cached_ivrs(state: &mut SnetState) -> Result<Vec<IvrEntry>, String> {
    if let Some((t, v)) = &state.ivrs {
        if t.elapsed() < DID_CACHE_TTL { return Ok(v.clone()); }
    }
    for attempt in 0..2 {
        ensure_logged_in(state).await?;
        let client = state.client.as_ref().unwrap();
        let (dropdown_res, list1_res, list2_res) = tokio::join!(
            fetch_ivr_dropdown_html(client),
            fetch_ivr_list_html(client, 1),
            fetch_ivr_list_html(client, 2),
        );
        let dropdown_html = match dropdown_res {
            Err(e) if attempt == 0 && e.contains("session expired") => { state.client = None; continue; }
            other => other?,
        };
        let mut id_map: HashMap<String, String> = HashMap::new();
        if let Ok(h) = list1_res { id_map.extend(parse_ivr_id_map(&h)); }
        if let Ok(h) = list2_res { id_map.extend(parse_ivr_id_map(&h)); }
        let ivrs = parse_ivr_list_with_ids(&dropdown_html, &id_map);
        if ivrs.is_empty() { return Err("Could not parse IVR list from PBX".to_string()); }
        state.ivrs = Some((Instant::now(), ivrs.clone()));
        return Ok(ivrs);
    }
    unreachable!()
}

/// Populate the DID + IVR caches in the background — only if credentials are
/// stored (so a cold app never triggers a login prompt). Best-effort.
#[tauri::command]
pub async fn snet_prewarm(
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<SimpleResult, String> {
    if kr_get(PBX_EMAIL_KEY).is_err() {
        return Ok(SimpleResult { success: false, message: "No SNET credentials — skipped".into() });
    }
    let mut guard = snet_state.lock().await;
    let d = cached_dids(&mut guard).await;
    let i = cached_ivrs(&mut guard).await;
    match (d, i) {
        (Ok(dd), Ok(ii)) => Ok(SimpleResult { success: true, message: format!("Prewarmed {} DIDs, {} IVRs", dd.len(), ii.len()) }),
        (Err(e), _) | (_, Err(e)) => Ok(SimpleResult { success: false, message: format!("Prewarm failed: {e}") }),
    }
}

/// Drop the cached DID + IVR lists so the next fetch pulls fresh data.
#[tauri::command]
pub async fn snet_refresh_cache(
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<SimpleResult, String> {
    let mut g = snet_state.lock().await;
    g.dids = None;
    g.ivrs = None;
    Ok(SimpleResult { success: true, message: "SNET cache cleared".into() })
}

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

// ── Session management ────────────────────────────────────────────────────────

fn build_pbx_client() -> Result<Client, String> {
    Client::builder()
        .cookie_store(true)
        .redirect(redirect::Policy::none())
        .build()
        .map_err(|e| format!("HTTP client build failed: {e}"))
}

async fn pbx_login(client: &Client) -> Result<(), String> {
    let email    = kr_get(PBX_EMAIL_KEY)?;
    let password = kr_get(PBX_PASSWORD_KEY)?;

    // Seed session cookie
    client.get(BASE_URL).send().await
        .map_err(|e| format!("PBX seed failed: {e}"))?;

    let res = client
        .post(BASE_URL)
        .form(&[
            ("email",        email.as_str()),
            ("password",     password.as_str()),
            ("sm_int_login", "Login"),
        ])
        .send().await
        .map_err(|e| format!("PBX login failed: {e}"))?;

    if res.status().is_redirection() {
        Ok(())
    } else {
        Err(format!("PBX login rejected — expected 302, got {}", res.status()))
    }
}

async fn ensure_logged_in(state: &mut SnetState) -> Result<(), String> {
    if state.client.is_none() {
        let client = build_pbx_client()?;
        pbx_login(&client).await?;
        state.client = Some(client);
    }
    Ok(())
}

/// PBXware serves the login form (HTTP 200) when the session cookie has expired,
/// so a "successful" fetch can actually be the login page. Detect it via the
/// login submit field so we surface an expired session instead of parsing the
/// login HTML as empty data (false "no DIDs" / false status).
fn is_login_page(html: &str) -> bool {
    html.contains("sm_int_login")
        || (html.contains("name=\"password\"") && html.contains("name=\"email\""))
}

/// Fetch the DID-list HTML with the session client, transparently re-logging-in
/// once if the session has expired (so the module self-heals without a restart).
async fn fetch_dids_authed(state: &mut SnetState) -> Result<String, String> {
    ensure_logged_in(state).await?;
    match fetch_dids_html(state.client.as_ref().unwrap()).await {
        Err(e) if e.contains("session expired") => {
            state.client = None; // force a fresh login
            ensure_logged_in(state).await?;
            fetch_dids_html(state.client.as_ref().unwrap()).await
        }
        other => other,
    }
}

/// Fetch a DID's operation-times HTML with re-login-on-expiry (see `fetch_dids_authed`).
async fn fetch_optimes_authed(state: &mut SnetState, did_id: &str) -> Result<String, String> {
    ensure_logged_in(state).await?;
    match fetch_operation_times_html(state.client.as_ref().unwrap(), did_id).await {
        Err(e) if e.contains("session expired") => {
            state.client = None;
            ensure_logged_in(state).await?;
            fetch_operation_times_html(state.client.as_ref().unwrap(), did_id).await
        }
        other => other,
    }
}

// ── Parsing ───────────────────────────────────────────────────────────────────

pub fn parse_dids(html: &str) -> Vec<DidEntry> {
    let document  = Html::parse_document(html);
    let row_sel   = Selector::parse("tr").unwrap();
    let cell_sel  = Selector::parse("td").unwrap();
    let link_sel  = Selector::parse("a.anchor_edit").unwrap();
    let id_re     = Regex::new(r"[?&]id=(\d+)").unwrap();
    let store_re  = Regex::new(r"ORG-(\d{4})(?:-(\d{4}))?").unwrap();

    let mut dids = Vec::new();

    for row in document.select(&row_sel) {
        let cells: Vec<_> = row.select(&cell_sel).collect();
        if cells.len() < 5 { continue; }

        // Internal id — from anchor_edit href in the first cell
        let link = cells[0].select(&link_sel).next();
        let id   = link
            .and_then(|a| a.value().attr("href"))
            .and_then(|h| id_re.captures(h))
            .map(|c| c[1].to_string())
            .unwrap_or_default();
        if id.is_empty() { continue; }

        let number = link
            .map(|a| a.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        if number.len() != 10 || !number.chars().all(|c| c.is_ascii_digit()) { continue; }

        let name         = cells.get(1).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();
        let destination  = cells.get(4).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();
        let status       = cells.get(5).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();
        let store_numbers = store_re.captures(&name).map(|c| {
            let mut v = vec![c[1].to_string()];
            if let Some(m) = c.get(2) { v.push(m.as_str().to_string()); }
            v
        }).unwrap_or_default();

        dids.push(DidEntry { id, number, name, store_numbers, destination, status });
    }

    dids
}

fn fmt_time(t: &str) -> String {
    let parts: Vec<_> = t.splitn(2, ':').collect();
    if parts.len() == 2 { format!("{:0>2}:{:0>2}", parts[0], parts[1]) }
    else { t.to_string() }
}

pub fn parse_operation_times(html: &str, did_id: &str) -> OperationTimesState {
    let exc_re = Regex::new(
        r#"odates_set_row_values\('',\s*row,\s*\d+,\s*'([^']*)',\s*'([^']*)',\s*'([^']*)',\s*'([^']*)'\)"#
    ).unwrap();
    let tf_re  = Regex::new(r#"date_time_from_\d+'\)\.flatpickr\(\{[^}]*defaultDate:\s*"([^"]+)""#).unwrap();
    let tt_re  = Regex::new(r#"date_time_to_\d+'\)\.flatpickr\(\{[^}]*defaultDate:\s*"([^"]+)""#).unwrap();

    let exc_data: Vec<_> = exc_re.captures_iter(html)
        .map(|c| (c[1].to_string(), c[2].to_string(), c[3].to_string(), c[4].to_string()))
        .collect();
    let tfs: Vec<_> = tf_re.captures_iter(html).map(|c| c[1].to_string()).collect();
    let tts: Vec<_> = tt_re.captures_iter(html).map(|c| c[1].to_string()).collect();

    let exceptions = exc_data.iter().enumerate().map(|(i, (desc, dest, from, to))| {
        DateException {
            desc:      desc.clone(),
            dest:      dest.clone(),
            date_from: from.clone(),
            date_to:   to.clone(),
            time_from: fmt_time(tfs.get(i).map(|s| s.as_str()).unwrap_or("00:00")),
            time_to:   fmt_time(tts.get(i).map(|s| s.as_str()).unwrap_or("23:59")),
        }
    }).collect();

    let od_re   = Regex::new(r#"otimes_set_row_values\(row,\s*\d+,\s*'([^']*)'\)"#).unwrap();
    let days_re = Regex::new(r#"var days = \[([^\]]*)\]"#).unwrap();
    let otf_re  = Regex::new(r#"ot_time_from_\d+'\)\.flatpickr\(\{[^}]*defaultDate:\s*"([^"]+)""#).unwrap();
    let ott_re  = Regex::new(r#"ot_time_to_\d+'\)\.flatpickr\(\{[^}]*defaultDate:\s*"([^"]+)""#).unwrap();

    let od_descs: Vec<_> = od_re.captures_iter(html).map(|c| c[1].to_string()).collect();
    let od_days: Vec<_>  = days_re.captures_iter(html).map(|c| {
        c[1].split(',').map(|s| s.trim().trim_matches('"').to_string())
            .filter(|s| !s.is_empty()).collect::<Vec<_>>()
    }).collect();
    let otfs: Vec<_> = otf_re.captures_iter(html).map(|c| c[1].to_string()).collect();
    let otts: Vec<_> = ott_re.captures_iter(html).map(|c| c[1].to_string()).collect();

    let open_days = od_descs.iter().enumerate().map(|(i, desc)| {
        OpenDaysRow {
            desc:      desc.clone(),
            days:      od_days.get(i).cloned().unwrap_or_default(),
            time_from: fmt_time(otfs.get(i).map(|s| s.as_str()).unwrap_or("00:00")),
            time_to:   fmt_time(otts.get(i).map(|s| s.as_str()).unwrap_or("23:59")),
        }
    }).collect();

    // Default Destination. The value attr is NOT adjacent to name — the tag is
    // `<input name="aaoperator" id="aaoperator" maxlength="6" value="613509">` —
    // so allow other attributes between name and value.
    let op_re      = Regex::new(r#"name="aaoperator"[^>]*?\svalue="([^"]*)""#).unwrap();
    let aaoperator = op_re.captures(html).map(|c| c[1].to_string()).unwrap_or_default();

    OperationTimesState {
        did_id:         did_id.to_string(),
        aastatus:       "1".to_string(),
        aaoperator,
        aa_ot_greeting: String::new(),
        exceptions,
        open_days,
    }
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

async fn fetch_dids_html(client: &Client) -> Result<String, String> {
    let html = client.get(BASE_URL)
        .query(&[("app", "pbxware"), ("t", "dids"), ("server", "1")])
        .send().await.map_err(|e| format!("DID list fetch: {e}"))?
        .text().await.map_err(|e| format!("DID list body: {e}"))?;
    if is_login_page(&html) { return Err("SNET session expired".into()); }
    Ok(html)
}

async fn fetch_operation_times_html(client: &Client, did_id: &str) -> Result<String, String> {
    let html = client.get(BASE_URL)
        .query(&[
            ("app",          "pbxware"),
            ("e",            ""),
            ("t",            "dids"),
            ("v",            "dids:opening_times"),
            ("aa",           did_id),
            ("noshowheader", "1"),
            ("noshowfooter", "1"),
            ("server",       "1"),
        ])
        .send().await.map_err(|e| format!("Operation times fetch: {e}"))?
        .text().await.map_err(|e| format!("Operation times body: {e}"))?;
    if is_login_page(&html) { return Err("SNET session expired".into()); }
    Ok(html)
}

fn format_date_display(iso: &str) -> String {
    let parts: Vec<_> = iso.splitn(3, '-').collect();
    if parts.len() != 3 { return iso.to_string(); }
    let months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    let m = parts[1].parse::<usize>().unwrap_or(1).saturating_sub(1).min(11);
    let d: u32 = parts[2].parse().unwrap_or(1);
    format!("{} {} {}", months[m], d, parts[0])
}

async fn post_operation_times(client: &Client, state: &OperationTimesState) -> Result<(), String> {
    // SAFETY: aaoperator is the DID's Default Destination. Saving it empty would
    // CLEAR it in PBXware. If we failed to read it, abort rather than wipe it.
    if state.aaoperator.trim().is_empty() {
        return Err(
            "Aborting save: could not read the DID's Default Destination (aaoperator); \
             saving would clear it. This is a parse issue — not modifying the DID."
                .into(),
        );
    }

    let ot_days_json = {
        let entries: Vec<String> = state.open_days.iter().enumerate().map(|(i, row)| {
            let vals = row.days.iter().map(|d| format!("\"{}\"", d)).collect::<Vec<_>>().join(",");
            format!("\"table_multi_row_{}\":[{}]", i + 1, vals)
        }).collect();
        format!("{{{}}}", entries.join(","))
    };

    let mut params: Vec<(&str, String)> = vec![
        ("e",              String::new()),
        ("app",            "pbxware".into()),
        ("p",              String::new()),
        ("v",              "dids:opening_times".into()),
        ("t",              "dids".into()),
        ("server",         "1".into()),
        ("aa",             state.did_id.clone()),
        ("odays",          String::new()),
        ("ot_days",        ot_days_json),
        ("noshowheader",   "1".into()),
        ("noshowfooter",   "1".into()),
        ("save",           "yes".into()),
        ("aastatus",       state.aastatus.clone()),
        ("aaoperator",     state.aaoperator.clone()),
        ("aa_ot_greeting", state.aa_ot_greeting.clone()),
    ];

    for exc in &state.exceptions {
        params.push(("date_desc_array[]",          exc.desc.clone()));
        params.push(("date_dest_array[]",          exc.dest.clone()));
        params.push(("date_array_from[]",          exc.date_from.clone()));
        params.push(("date_array_from_formated[]", format_date_display(&exc.date_from)));
        params.push(("date_array_to[]",            exc.date_to.clone()));
        params.push(("date_array_to_formated[]",   format_date_display(&exc.date_to)));
        params.push(("date_time_from[]",           exc.time_from.clone()));
        params.push(("date_time_to[]",             exc.time_to.clone()));
    }

    for row in &state.open_days {
        params.push(("desc_array[]",   row.desc.clone()));
        params.push(("ot_time_from[]", row.time_from.clone()));
        params.push(("ot_time_to[]",   row.time_to.clone()));
    }

    params.push(("save", "Save".into()));

    let res = client.post(BASE_URL).form(&params).send().await
        .map_err(|e| format!("Save operation times: {e}"))?;

    let status = res.status();
    if !status.is_success() {
        return Err(format!("Save operation times failed: {status}"));
    }
    // A 200 that's actually the login page means the session expired mid-write and
    // the change did NOT apply — report it rather than a false success.
    let body = res.text().await.unwrap_or_default();
    if is_login_page(&body) {
        return Err("Save operation times: SNET session expired (change not saved)".into());
    }
    Ok(())
}

// ── Tauri commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn snet_save_credentials(email: String, password: String) -> SimpleResult {
    match kr_set(PBX_EMAIL_KEY, &email).and_then(|_| kr_set(PBX_PASSWORD_KEY, &password)) {
        Ok(_)  => SimpleResult { success: true,  message: "PBX credentials saved.".into() },
        Err(e) => SimpleResult { success: false, message: e },
    }
}

#[tauri::command]
pub async fn snet_has_credentials() -> SimpleResult {
    match kr_get(PBX_EMAIL_KEY) {
        Ok(email) => SimpleResult { success: true,  message: email },
        Err(_)    => SimpleResult { success: false, message: String::new() },
    }
}

#[tauri::command]
pub async fn snet_clear_credentials(
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<SimpleResult, String> {
    { let mut g = snet_state.lock().await; g.client = None; g.dids = None; g.ivrs = None; }
    let r = match kr_del(PBX_EMAIL_KEY).and_then(|_| kr_del(PBX_PASSWORD_KEY)) {
        Ok(_)  => SimpleResult { success: true,  message: "PBX credentials cleared.".into() },
        Err(e) => SimpleResult { success: false, message: e },
    };
    Ok(r)
}

#[tauri::command]
pub fn snet_list_deny_actions() -> Vec<DenyActionCode> {
    deny_action_codes()
}

// ── IVR list ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IvrEntry {
    pub id:       String, // internal PBX id for edit URL (empty if not yet resolved)
    pub code:     String,
    pub name:     String,
    pub category: String, // "generic" | "afterhours" | "holiday" | "holiday2"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IvrCharSlot {
    pub index:     u8,
    pub dest_type: String, // "aa"|"rg"|"ex"|"qu"|"cf"|"vm"|"dy"|""
    pub value:     String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IvrConfig {
    pub id:         String,
    pub name:       String,
    pub number:     String,
    pub aasound:    String,
    pub aatype:     String,
    pub char_slots: Vec<IvrCharSlot>,
}

async fn fetch_ivr_dropdown_html(client: &Client) -> Result<String, String> {
    // id=19893 = "ANY SITE - equipment issue" — stable IVR that embeds SUI_DROPDOWN_DATA['aa']
    let url = format!("{}?app=pbxware&t=auto_attendants&v=auto_attendants:ext&id=19893&server=", BASE_URL);
    let html = client.get(&url).send().await
        .map_err(|e| format!("fetch IVR dropdown page: {e}"))?
        .text().await.map_err(|e| format!("IVR dropdown body: {e}"))?;
    if is_login_page(&html) { return Err("SNET session expired".into()); }
    Ok(html)
}

async fn fetch_ivr_list_html(client: &Client, page: u32) -> Result<String, String> {
    let html = client.get(BASE_URL)
        .query(&[
            ("app", "pbxware"),
            ("t", "auto_attendants"),
            ("v", "auto_attendants"),
            ("server", "1"),
            ("rpage", &page.to_string()),
        ])
        .send().await.map_err(|e| format!("IVR list page {page}: {e}"))?
        .text().await.map_err(|e| format!("IVR list body {page}: {e}"))?;
    if is_login_page(&html) { return Err("SNET session expired".into()); }
    Ok(html)
}

async fn fetch_ivr_edit_html(client: &Client, ivr_id: &str) -> Result<String, String> {
    let html = client.get(BASE_URL)
        .query(&[
            ("app", "pbxware"),
            ("t", "auto_attendants"),
            ("v", "auto_attendants:ext"),
            ("id", ivr_id),
            ("server", "1"),
        ])
        .send().await.map_err(|e| format!("fetch IVR edit: {e}"))?
        .text().await.map_err(|e| format!("IVR edit body: {e}"))?;
    if is_login_page(&html) { return Err("SNET session expired".into()); }
    Ok(html)
}

fn parse_ivr_id_map(html: &str) -> HashMap<String, String> {
    let document = Html::parse_document(html);
    let row_sel  = Selector::parse("tr").unwrap();
    let cell_sel = Selector::parse("td").unwrap();
    let link_sel = Selector::parse("a[href]").unwrap();
    let id_re    = Regex::new(r"[?&]id=(\d+)").unwrap();

    let mut map = HashMap::new();
    for row in document.select(&row_sel) {
        let cells: Vec<_> = row.select(&cell_sel).collect();
        if cells.len() < 2 { continue; }
        // cell[0]: plain <a title="Edit" href="...?id=NNN..."> — no anchor_edit class
        let id = cells[0].select(&link_sel)
            .filter_map(|a| a.value().attr("href"))
            .filter_map(|h| id_re.captures(h))
            .map(|c| c[1].to_string())
            .next()
            .unwrap_or_default();
        if id.is_empty() { continue; }
        let number = cells[1].text().collect::<String>()
            .replace('\u{00a0}', " ")
            .split_whitespace()
            .next().unwrap_or("").to_string();
        if !number.is_empty() { map.insert(number, id); }
    }
    map
}

fn parse_ivr_list_with_ids(html: &str, id_map: &HashMap<String, String>) -> Vec<IvrEntry> {
    let re = Regex::new(r#"(?s)SUI_DROPDOWN_DATA\['aa'\]\s*=\s*(\[.*?\]);"#).unwrap();
    let Some(cap) = re.captures(html) else { return Vec::new() };
    let Ok(data) = serde_json::from_str::<Vec<Vec<String>>>(&cap[1]) else { return Vec::new() };
    data.into_iter()
        .filter_map(|row| {
            if row.len() < 2 { return None; }
            let code = row[0].clone();
            let name = row[1].clone();
            let id   = id_map.get(&code).cloned().unwrap_or_default();
            let category = if code.starts_with("613")      { "afterhours" }
                           else if code.starts_with("623") { "holiday" }
                           else if code.starts_with("633") { "holiday2" }
                           else                            { "generic" };
            Some(IvrEntry { id, code, name, category: category.to_string() })
        })
        .collect()
}

fn parse_ivr_config(html: &str, id: &str) -> IvrConfig {
    let document   = Html::parse_document(html);
    let input_sel  = Selector::parse("input").unwrap();
    let select_sel = Selector::parse("select").unwrap();
    let option_sel = Selector::parse("option").unwrap();

    let mut name    = String::new();
    let mut number  = String::new();
    let mut aasound = String::new();
    let mut aatype  = String::new();
    let mut dest_types:  HashMap<u8, String> = HashMap::new();
    let mut dest_values: HashMap<u8, String> = HashMap::new();

    for el in document.select(&input_sel) {
        let el_name = el.value().attr("name").unwrap_or("");
        let el_type = el.value().attr("type").unwrap_or("text");
        let val     = el.value().attr("value").unwrap_or("").to_string();

        if el_type == "hidden" {
            if let Some(rest) = el_name.strip_prefix("_char_value[") {
                if let Some(idx_str) = rest.strip_suffix("]") {
                    if let Ok(idx) = idx_str.parse::<u8>() {
                        if el.value().attr("disabled").is_none() {
                            dest_values.insert(idx, val);
                        }
                    }
                }
            }
        } else if el_type != "submit" && el_type != "button" && el_type != "checkbox" && el_type != "radio" {
            match el_name {
                "name"   => name   = val,
                "number" => number = val,
                _ => {}
            }
        }
    }

    for el in document.select(&select_sel) {
        let el_name = el.value().attr("name").unwrap_or("");
        let selected_val = el.select(&option_sel)
            .find(|opt| opt.value().attr("selected").is_some())
            .and_then(|opt| opt.value().attr("value"))
            .unwrap_or("")
            .to_string();

        match el_name {
            "aasound" => aasound = selected_val,
            "aatype"  => aatype  = selected_val,
            _ => {
                if let Some(rest) = el_name.strip_prefix("_char_type[") {
                    if let Some(idx_str) = rest.strip_suffix("]") {
                        if let Ok(idx) = idx_str.parse::<u8>() {
                            dest_types.insert(idx, selected_val);
                        }
                    }
                }
            }
        }
    }

    let char_slots = (0..12u8).map(|i| IvrCharSlot {
        index:     i,
        dest_type: dest_types.get(&i).cloned().unwrap_or_default(),
        value:     dest_values.get(&i).cloned().unwrap_or_default(),
    }).collect();

    IvrConfig { id: id.to_string(), name, number, aasound, aatype, char_slots }
}

#[tauri::command]
pub async fn snet_list_ivrs(
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<Vec<IvrEntry>, String> {
    let mut guard = snet_state.lock().await;
    cached_ivrs(&mut guard).await
}

#[tauri::command]
pub async fn snet_get_ivr(
    ivr_id:     String,
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<IvrConfig, String> {
    let mut guard = snet_state.lock().await;
    ensure_logged_in(&mut guard).await?;
    let html = match fetch_ivr_edit_html(guard.client.as_ref().unwrap(), &ivr_id).await {
        Err(e) if e.contains("session expired") => {
            guard.client = None;
            ensure_logged_in(&mut guard).await?;
            fetch_ivr_edit_html(guard.client.as_ref().unwrap(), &ivr_id).await?
        }
        other => other?,
    };
    Ok(parse_ivr_config(&html, &ivr_id))
}

#[tauri::command]
pub async fn snet_save_ivr(
    ivr_id:     String,
    name:       String,
    number:     String,
    aasound:    String,
    aatype:     String,
    char_slots: Vec<IvrCharSlot>,
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<SimpleResult, String> {
    let mut guard = snet_state.lock().await;
    ensure_logged_in(&mut guard).await?;
    let client = guard.client.as_ref().unwrap();

    let mut form = reqwest::multipart::Form::new()
        .text("app",                    "pbxware")
        .text("v",                      "auto_attendants:ext")
        .text("t",                      "auto_attendants")
        .text("server",                 "1")
        .text("id",                     ivr_id.clone())
        .text("save",                   "yes")
        .text("savechanges",            "Save")
        .text("name",                   name)
        .text("number",                 number)
        .text("aasound",                aasound)
        .text("aatype",                 aatype)
        .text("status",                 "1")
        .text("aart",                   "1")
        .text("rtpdelay",               "1")
        .text("aadt",                   "1")
        .text("aarings",                "0")
        .text("skip_invalid_selection", "0")
        .text("aaloop",                 "1")
        .text("aaring",                 "ring")
        .text("operator",               "")
        .text("disable_callerid",       "");

    for slot in &char_slots {
        form = form
            .text(format!("_char_type[{}]",  slot.index), slot.dest_type.clone())
            .text(format!("_char_value[{}]", slot.index), slot.value.clone());
    }

    let res = client.post(BASE_URL).multipart(form).send().await
        .map_err(|e| format!("Save IVR: {e}"))?;

    let status = res.status();
    if status.is_redirection() {
        Ok(SimpleResult { success: true, message: format!("IVR {ivr_id} saved") })
    } else {
        Err(format!("Save IVR: unexpected status {status}"))
    }
}

#[tauri::command]
pub async fn snet_list_dids(
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<Vec<DidEntry>, String> {
    let mut guard = snet_state.lock().await;
    cached_dids(&mut guard).await
}

/// Returns all DIDs for a store. Accepts both new and old store numbers;
/// a DID matches if any of its ORG-extracted numbers appears in the provided list.
#[tauri::command]
pub async fn snet_get_dids_for_store(
    store_numbers: Vec<String>,
    snet_state:    tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<Vec<DidEntry>, String> {
    let mut guard = snet_state.lock().await;
    let all = cached_dids(&mut guard).await?;
    let total = all.len();
    let found: Vec<DidEntry> = all
        .into_iter()
        .filter(|d|
            // Primary: a number parsed from "ORG-XXXX[-YYYY]" matches the request.
            d.store_numbers.iter().any(|n| store_numbers.contains(n))
            // Fallback: the store number appears as a standalone token in the name
            // (catches DIDs not labeled with the exact ORG- prefix).
            || store_numbers.iter().any(|sn| name_contains_store(&d.name, sn)))
        .collect();
    if found.is_empty() {
        Err(format!("No DIDs found for store {:?} (scanned {total} DIDs)", store_numbers))
    } else {
        Ok(found)
    }
}

/// True if `store` appears as a standalone run of digits in `name`
/// (e.g. "3503" in "Example Store 3503 Gladstone"), not as part of a longer number.
fn name_contains_store(name: &str, store: &str) -> bool {
    if store.is_empty() { return false; }
    let mut run = String::new();
    for ch in name.chars() {
        if ch.is_ascii_digit() { run.push(ch); }
        else { if run == store { return true; } run.clear(); }
    }
    run == store
}

#[tauri::command]
pub async fn snet_get_did_status(
    did_id:     String,
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<OperationTimesState, String> {
    let mut guard = snet_state.lock().await;
    let html = fetch_optimes_authed(&mut guard, &did_id).await?;
    Ok(parse_operation_times(&html, &did_id))
}

/// Add a date exception to a DID's operation times, routing calls to dest_code (default 666666).
#[tauri::command]
pub async fn snet_pause_did(
    did_id:     String,
    desc:       String,
    date_from:  String,
    date_to:    String,
    time_from:  String,
    time_to:    String,
    dest_code:  Option<String>,
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<SimpleResult, String> {
    let dest = dest_code.unwrap_or_else(|| DEFAULT_DENY_CODE.to_string());

    let result: Result<(), String> = async {
        let mut guard = snet_state.lock().await;
        // Re-login-aware fetch: guarantees a REAL operation-times page (never the
        // login page), so we don't round-trip through an empty parsed state.
        let html = fetch_optimes_authed(&mut guard, &did_id).await?;
        let mut state = parse_operation_times(&html, &did_id);

        state.exceptions.push(DateException { desc, dest, date_from, date_to, time_from, time_to });

        post_operation_times(guard.client.as_ref().unwrap(), &state).await
    }.await;

    Ok(match result {
        Ok(_)  => SimpleResult { success: true,  message: "DID paused.".into() },
        Err(e) => SimpleResult { success: false, message: e },
    })
}

/// Remove all date exceptions matching desc from a DID's operation times.
#[tauri::command]
pub async fn snet_resume_did(
    did_id:     String,
    desc:       String,
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<SimpleResult, String> {
    let result: Result<(), String> = async {
        let mut guard = snet_state.lock().await;
        let html = fetch_optimes_authed(&mut guard, &did_id).await?;
        let mut state = parse_operation_times(&html, &did_id);

        let before = state.exceptions.len();
        state.exceptions.retain(|e| e.desc != desc);

        if state.exceptions.len() == before {
            return Err(format!("No exception '{desc}' found on DID {did_id}"));
        }

        post_operation_times(guard.client.as_ref().unwrap(), &state).await
    }.await;

    Ok(match result {
        Ok(_)  => SimpleResult { success: true,  message: "DID resumed.".into() },
        Err(e) => SimpleResult { success: false, message: e },
    })
}

// ── Bulk pause ──────────────────────────────────────────────────────────────────

/// One pause operation in a bulk request. The frontend resolves DIDs + the
/// destination per item, so a single bulk call can mix a uniform dest (power
/// outage) or per-store after-hours IVRs (holiday) — the backend just applies
/// each item.
#[derive(Debug, Clone, Deserialize)]
pub struct BulkPauseItem {
    pub did_id:    String,
    pub number:    String, // echoed back for reporting
    pub desc:      String,
    pub date_from: String,
    pub date_to:   String,
    pub time_from: String,
    pub time_to:   String,
    pub dest_code: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BulkPauseResult {
    pub did_id:  String,
    pub number:  String,
    pub success: bool,
    pub message: String,
}

/// Apply a pause (date exception) to many DIDs in one call. Processes items
/// sequentially over the shared logged-in session and returns a per-DID result
/// so the UI can show which stores succeeded or failed.
#[tauri::command]
pub async fn snet_bulk_pause(
    items:      Vec<BulkPauseItem>,
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<Vec<BulkPauseResult>, String> {
    let mut guard = snet_state.lock().await;
    // Validate + re-login if the session expired, so the whole batch runs on a
    // fresh session (per-item fetches error rather than round-trip empty state).
    fetch_dids_authed(&mut guard).await?;
    let client = guard.client.as_ref().unwrap().clone();
    drop(guard); // reqwest::Client is cheap to clone; release the lock during the loop

    let mut results = Vec::with_capacity(items.len());
    for item in items {
        let dest = item.dest_code.clone().unwrap_or_else(|| DEFAULT_DENY_CODE.to_string());

        let outcome: Result<(), String> = async {
            let html = fetch_operation_times_html(&client, &item.did_id).await?;
            let mut state = parse_operation_times(&html, &item.did_id);
            state.exceptions.push(DateException {
                desc:      item.desc.clone(),
                dest,
                date_from: item.date_from.clone(),
                date_to:   item.date_to.clone(),
                time_from: item.time_from.clone(),
                time_to:   item.time_to.clone(),
            });
            post_operation_times(&client, &state).await
        }.await;

        results.push(match outcome {
            Ok(_)  => BulkPauseResult { did_id: item.did_id, number: item.number, success: true,  message: "Paused".into() },
            Err(e) => BulkPauseResult { did_id: item.did_id, number: item.number, success: false, message: e },
        });
    }

    Ok(results)
}

// ── Extensions ──────────────────────────────────────────────────────────────────
//
// PBXware list: ?app=pbxware&t=users&v=users — extension numbers are 1[1-5] + the
// 4-digit store (e.g. 113504 = store 3504). Edit URL: t=users&v=users:ext&id=<id>.

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionEntry {
    pub id:           String, // internal PBX id from edit link
    pub number:       String, // e.g. "113504"
    pub store_number: String, // derived 4-digit store, "" if number isn't a store ext
    pub device:       String, // device model, e.g. "Yealink T43U"
    pub mac:          String,
    pub status:       String, // "Active" / ...
    pub protocol:     String, // "SIP" / ...
}

pub fn parse_extensions(html: &str) -> Vec<ExtensionEntry> {
    let document = Html::parse_document(html);
    let row_sel  = Selector::parse("tr").unwrap();
    let cell_sel = Selector::parse("td").unwrap();
    let link_sel = Selector::parse(r#"a[href*="v=users:ext"]"#).unwrap();
    let id_re    = Regex::new(r"[?&]id=(\d+)").unwrap();
    // Store extensions are 6-digit: a 1X prefix (10–15 observed) + the 4-digit store.
    let ext_re   = Regex::new(r"^1[0-5](\d{4})$").unwrap();

    let mut out = Vec::new();
    for row in document.select(&row_sel) {
        let cells: Vec<_> = row.select(&cell_sel).collect();
        if cells.len() < 6 { continue; }

        let link = cells[0].select(&link_sel).next();
        let id = link
            .and_then(|a| a.value().attr("href"))
            .and_then(|h| id_re.captures(h))
            .map(|c| c[1].to_string())
            .unwrap_or_default();
        if id.is_empty() { continue; }

        let number = link.map(|a| a.text().collect::<String>().trim().to_string()).unwrap_or_default();
        if number.is_empty() { continue; }

        let store_number = ext_re.captures(&number).map(|c| c[1].to_string()).unwrap_or_default();
        let device   = cells.get(2).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();
        let mac      = cells.get(3).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();
        let status   = cells.get(4).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();
        let protocol = cells.get(5).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();

        out.push(ExtensionEntry { id, number, store_number, device, mac, status, protocol });
    }
    out
}

async fn fetch_extensions_html(client: &Client, page: u32) -> Result<String, String> {
    let rpage = page.to_string();
    let html = client.get(BASE_URL)
        .query(&[
            ("app", "pbxware"), ("t", "users"), ("v", "users"),
            ("server", "1"), ("rpage", rpage.as_str()), ("query", ""),
        ])
        .send().await.map_err(|e| format!("Extension list fetch: {e}"))?
        .text().await.map_err(|e| format!("Extension list body: {e}"))?;
    if is_login_page(&html) { return Err("SNET session expired".into()); }
    Ok(html)
}

/// Max list pages to walk — a safety cap; the loop normally stops earlier when a
/// page yields no new rows.
const MAX_LIST_PAGES: u32 = 30;

#[tauri::command]
pub async fn snet_list_extensions(
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<Vec<ExtensionEntry>, String> {
    let mut guard = snet_state.lock().await;
    // The list is paginated and sorted by extension number, so a single store's
    // extensions are scattered across pages — walk them all and dedup by id.
    // Retry the whole walk once if the session expired on the first page.
    'outer: for attempt in 0..2 {
        ensure_logged_in(&mut guard).await?;
        let client = guard.client.as_ref().unwrap().clone();

        let mut all  = Vec::new();
        let mut seen = HashSet::new();
        for page in 1..=MAX_LIST_PAGES {
            let html = match fetch_extensions_html(&client, page).await {
                Err(e) if attempt == 0 && page == 1 && e.contains("session expired") => {
                    guard.client = None; continue 'outer;
                }
                other => other?,
            };
            let rows = parse_extensions(&html);
            if rows.is_empty() { break; }
            let before = all.len();
            for r in rows {
                if seen.insert(r.id.clone()) { all.push(r); }
            }
            if all.len() == before { break; } // page added nothing new → past the end
        }
        return Ok(all);
    }
    unreachable!()
}

// ── Ring groups ───────────────────────────────────────────────────────────────
//
// PBXware list: ?app=pbxware&t=enhanced_ring_groups&v=enhanced_ring_groups — the
// store 4-digit lives in the name (e.g. "ERG-3503-Gladstone") and in the number
// (703503). Edit URL: t=enhanced_ring_groups&v=enhanced_ring_groups:edit&id=<id>.

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RingGroupEntry {
    pub id:           String,
    pub name:         String, // e.g. "ERG-3503-Gladstone"
    pub number:       String, // e.g. "703503"
    pub store_number: String, // derived 4-digit
    pub strategy:     String, // e.g. "ringall"
    pub members:      String, // member count column
}

pub fn parse_ring_groups(html: &str) -> Vec<RingGroupEntry> {
    let document = Html::parse_document(html);
    let row_sel  = Selector::parse("tr").unwrap();
    let cell_sel = Selector::parse("td").unwrap();
    let link_sel = Selector::parse("a.anchor_edit").unwrap();
    let id_re    = Regex::new(r"[?&]id=(\d+)").unwrap();
    let name_re  = Regex::new(r"(\d{4})").unwrap();
    let num_re   = Regex::new(r"^70(\d{4})$").unwrap();

    let mut out = Vec::new();
    for row in document.select(&row_sel) {
        let cells: Vec<_> = row.select(&cell_sel).collect();
        if cells.len() < 4 { continue; }

        let link = cells[0].select(&link_sel).next();
        let id = link
            .and_then(|a| a.value().attr("href"))
            .and_then(|h| id_re.captures(h))
            .map(|c| c[1].to_string())
            .unwrap_or_default();
        if id.is_empty() { continue; }

        let name     = link.map(|a| a.text().collect::<String>().trim().to_string()).unwrap_or_default();
        let number   = cells.get(1).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();
        let strategy = cells.get(2).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();
        let members  = cells.get(3).map(|c| c.text().collect::<String>().trim().to_string()).unwrap_or_default();

        // Store number: prefer the 70XXXX number, fall back to the first 4-digit group in the name.
        let store_number = num_re.captures(&number).map(|c| c[1].to_string())
            .or_else(|| name_re.captures(&name).map(|c| c[1].to_string()))
            .unwrap_or_default();

        out.push(RingGroupEntry { id, name, number, store_number, strategy, members });
    }
    out
}

async fn fetch_ring_groups_html(client: &Client, page: u32) -> Result<String, String> {
    let rpage = page.to_string();
    let html = client.get(BASE_URL)
        .query(&[
            ("app", "pbxware"), ("t", "enhanced_ring_groups"), ("v", "enhanced_ring_groups"),
            ("server", "1"), ("rpage", rpage.as_str()),
        ])
        .send().await.map_err(|e| format!("Ring group list fetch: {e}"))?
        .text().await.map_err(|e| format!("Ring group list body: {e}"))?;
    if is_login_page(&html) { return Err("SNET session expired".into()); }
    Ok(html)
}

#[tauri::command]
pub async fn snet_list_ring_groups(
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<Vec<RingGroupEntry>, String> {
    let mut guard = snet_state.lock().await;
    'outer: for attempt in 0..2 {
        ensure_logged_in(&mut guard).await?;
        let client = guard.client.as_ref().unwrap().clone();

        let mut all  = Vec::new();
        let mut seen = HashSet::new();
        for page in 1..=MAX_LIST_PAGES {
            let html = match fetch_ring_groups_html(&client, page).await {
                Err(e) if attempt == 0 && page == 1 && e.contains("session expired") => {
                    guard.client = None; continue 'outer;
                }
                other => other?,
            };
            let rows = parse_ring_groups(&html);
            if rows.is_empty() { break; }
            let before = all.len();
            for r in rows {
                if seen.insert(r.id.clone()) { all.push(r); }
            }
            if all.len() == before { break; }
        }
        return Ok(all);
    }
    unreachable!()
}

// ── Fleet-wide active pauses ────────────────────────────────────────────────────
//
// "What's paused right now across all stores." PBXware has no fleet endpoint for
// date exceptions, so we fetch every DID's operation-times page and keep the
// exceptions whose date range covers the target date (default: today). Fetches
// run concurrently behind a semaphore to bound load on the PBX.

#[derive(Debug, Clone, Serialize)]
pub struct ActivePause {
    pub did_id:        String,
    pub number:        String,      // 10-digit DID
    pub name:          String,      // ORG label
    pub store_numbers: Vec<String>, // 4-digit store(s) for jumping to the store view
    pub desc:          String,
    pub date_from:     String,
    pub date_to:       String,
    pub time_from:     String,
    pub time_to:       String,
    pub dest:          String,
}

/// Max concurrent operation-times fetches.
const ACTIVE_PAUSE_CONCURRENCY: usize = 12;

/// Scan all DIDs for date exceptions active on `date` (YYYY-MM-DD; defaults to
/// today, server-local). Returns one entry per matching exception.
#[tauri::command]
pub async fn snet_active_pauses(
    date:       Option<String>,
    snet_state: tauri::State<'_, TokioMutex<SnetState>>,
) -> Result<Vec<ActivePause>, String> {
    let target = date
        .filter(|d| !d.trim().is_empty())
        .unwrap_or_else(|| Local::now().format("%Y-%m-%d").to_string());

    let mut guard = snet_state.lock().await;
    // Ensure a live session, then use the cached DID list; the per-DID fetches
    // below run on the cloned client.
    ensure_logged_in(&mut guard).await?;
    let dids = cached_dids(&mut guard).await?;
    let client = guard.client.as_ref().unwrap().clone();
    drop(guard);

    let sem  = Arc::new(Semaphore::new(ACTIVE_PAUSE_CONCURRENCY));

    let futs = dids.into_iter().map(|d| {
        let client = client.clone();
        let sem    = sem.clone();
        let target = target.clone();
        async move {
            let _permit = sem.acquire().await.ok()?;
            let html = fetch_operation_times_html(&client, &d.id).await.ok()?;
            let state = parse_operation_times(&html, &d.id);
            let hits: Vec<ActivePause> = state.exceptions.into_iter()
                // YYYY-MM-DD strings compare correctly lexicographically.
                .filter(|e| e.date_from.as_str() <= target.as_str() && target.as_str() <= e.date_to.as_str())
                .map(|e| ActivePause {
                    did_id:        d.id.clone(),
                    number:        d.number.clone(),
                    name:          d.name.clone(),
                    store_numbers: d.store_numbers.clone(),
                    desc:          e.desc,
                    date_from:     e.date_from,
                    date_to:       e.date_to,
                    time_from:     e.time_from,
                    time_to:       e.time_to,
                    dest:          e.dest,
                })
                .collect();
            Some(hits)
        }
    });

    let out: Vec<ActivePause> = join_all(futs).await
        .into_iter().flatten().flatten().collect();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Regression: the DID Default Destination (aaoperator) must be read even when
    // other attributes sit between name and value. A miss here parses it empty,
    // and a save would CLEAR it in PBXware. See parse_operation_times + the
    // post_operation_times guard.
    #[test]
    fn aaoperator_parsed_despite_attribute_order() {
        let html = r#"<input type="hidden" name="aaoperator" id="aaoperator" maxlength="6" value="613509">"#;
        let state = parse_operation_times(html, "8");
        assert_eq!(state.aaoperator, "613509");
    }

    // A date-exception (Custom Destination) parses its desc + dest code.
    #[test]
    fn date_exception_parsed() {
        let html = concat!(
            r#"<input name="aaoperator" id="aaoperator" maxlength="6" value="613509">"#,
            r#"<script>odates_set_row_values('', row, 0, 'XmasEve', '623509', '2023-12-24', '2023-12-24');</script>"#,
        );
        let state = parse_operation_times(html, "8");
        assert_eq!(state.aaoperator, "613509");
        assert_eq!(state.exceptions.len(), 1);
        assert_eq!(state.exceptions[0].desc, "XmasEve");
        assert_eq!(state.exceptions[0].dest, "623509");
    }
}
