use std::collections::HashMap;
use std::process::Command;
use std::sync::{Arc, OnceLock};
use std::time::{Instant, Duration};
use tokio::sync::Mutex as TokioMutex;
use tokio::sync::Semaphore;
use futures::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{command, AppHandle, Emitter, Manager};
use tokio::time::sleep;
use regex::Regex;
use headless_chrome::{Browser, LaunchOptionsBuilder};

use reqwest::Client;
use dotenv::dotenv;
use std::{env, fs};
use std::io::Write;
use std::net::{TcpStream, SocketAddr};
use keyring::Entry;
use chrono::{Local, NaiveDate, Duration as ChronoDuration, Datelike};

const SERVICE_NAME: &str = "AhiyakawoVNC";
const TOKEN_CACHE_FILE: &str = "ahiyakawo_cloud_token";

/// Return the temp-dir path for a POS session file.
/// `store_key = None` → generic fallback session.
fn pos_session_path(store_key: Option<&str>) -> std::path::PathBuf {
    let name = match store_key {
        Some(sk) => format!("ahiyakawo_pos_{}.json", sk),
        None     => "ahiyakawo_pos_session.json".to_string(),
    };
    std::env::temp_dir().join(name)
}

/// Save POS session cookies to keyring AND a temp-dir file.
fn persist_pos_session(store_key: Option<&str>, ejs: &str, lp: &str, eakj: &str) {
    let val = json!({ "ejs": ejs, "lp": lp, "eakj": eakj }).to_string();
    let keyring_key = match store_key {
        Some(sk) => format!("pos_session_{}", sk),
        None     => "pos_session".to_string(),
    };
    if let Ok(e) = Entry::new(SERVICE_NAME, &keyring_key) { let _ = e.set_password(&val); }
    let _ = fs::write(pos_session_path(store_key), &val);
}

/// Persist the Cloud API bearer token to env, keyring, AND a temp-dir file.
/// The file is the reliable fallback on systems where the keyring daemon isn't
/// running (e.g. WSL2 without gnome-keyring).
fn persist_cloud_token(token: &str) {
    env::set_var("CLOUD_API_TOKEN", token);
    if let Ok(e) = Entry::new(SERVICE_NAME, "cloud_api_token") {
        let _ = e.set_password(token);
    }
    let _ = fs::write(std::env::temp_dir().join(TOKEN_CACHE_FILE), token);
}

// ── File Logger ───────────────────────────────────────────────────────────────

const LOG_FILE_NAME:     &str = "ahiyakawo_vnc.log";
const LOG_FILE_OLD_NAME: &str = "ahiyakawo_vnc.log.old";
/// Rotate when the log file exceeds this many bytes (1 MiB).
const LOG_ROTATE_BYTES:  u64  = 1 * 1024 * 1024;

/// Append one line to `<temp_dir>/ahiyakawo_vnc.log`.
/// If the file exceeds `LOG_ROTATE_BYTES` it is renamed to `.log.old` first.
/// Errors are silently swallowed so logging never panics the app.
pub fn log_to_file(level: &str, msg: &str) {
    let log_path = std::env::temp_dir().join(LOG_FILE_NAME);
    let old_path = std::env::temp_dir().join(LOG_FILE_OLD_NAME);

    // Rotate if needed
    if let Ok(meta) = fs::metadata(&log_path) {
        if meta.len() >= LOG_ROTATE_BYTES {
            let _ = fs::rename(&log_path, &old_path);
        }
    }

    let ts = Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
    let line = format!("[{}] [{:>7}] {}\n", ts, level.to_uppercase(), msg);

    if let Ok(mut file) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
    {
        let _ = file.write_all(line.as_bytes());
    }
}

/// Tauri command — called by the frontend to mirror every `addLog` entry to disk.
#[tauri::command]
pub fn write_app_log(msg: String, level: String) {
    log_to_file(&level, &msg);
}

/// Write to disk log AND push to the frontend activity log via the `app-log` event.
/// Use this from Rust commands that have an AppHandle and need UI visibility.
pub fn emit_log(app: &AppHandle, level: &str, msg: &str) {
    log_to_file(level, msg);
    let _ = app.emit("app-log", serde_json::json!({ "msg": msg, "level": level }));
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct StoreData {
    pub name: String,
    pub store_ip: String,
    pub secure_ip: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PingResult {
    pub success: bool,
    pub time: Option<String>,
    pub error: Option<String>,
}

#[derive(Serialize, Debug)]
struct PostData {
    version: String,
    date_updated: String,
    note: String,
    match_version: String,
}

#[derive(Serialize)]
struct WebhookRequest {
    #[serde(rename = "Ahiyakawo_key")]
    ahiyakawo_key: String,
    #[serde(rename = "User")]
    user: String,
}

#[derive(Deserialize)]
struct ConfigValues {
    meraki_api_key: String,
    /// Secondary Meraki API key — optional. When present, store fetches are
    /// split evenly across both keys, doubling effective throughput.
    alt_meraki_api_key: Option<String>,
    moms_url_prod: String,
    moms_url_beta: String,
    /// BackOffice CID URL — navigating to this sets _ejs and _LP on pos.example-oms.com.
    /// Optional so existing webhook payloads without this field still work.
    moms_backoffice_url_prod: Option<String>,
    power_url: String,
    org_id: String,
    coda_doc_id: String,
    coda_table_id: String,
    coda_api_token: String,
    // UWU store list table — separate Coda doc with StoreName + City columns.
    coda_uwu_doc_id:   Option<String>,
    coda_uwu_table_id: Option<String>,
    coda_uwu_api_token: Option<String>,
    // Meraki uplink status table — separate Coda doc with per-store WAN/Cell status.
    meraki_doc_id:        Option<String>,
    meraki_table_id:      Option<String>,
    meraki_coda_api_token: Option<String>,
    github_token: Option<String>,
    // Microsoft Graph (Outlook module) — Azure app registration, app-only creds.
    // Webhook returns these as EMAIL_* keys; mapped to GRAPH_* env vars below.
    #[serde(rename = "email_graph_tenant_id", alias = "EMAIL_GRAPH_TENANT_ID")]
    graph_tenant_id: Option<String>,
    #[serde(rename = "email_client_id", alias = "EMAIL_CLIENT_ID")]
    graph_client_id: Option<String>,
    #[serde(rename = "email_client_secret", alias = "EMAIL_CLIENT_SECRET")]
    graph_client_secret: Option<String>,
}

#[derive(Deserialize)]
struct WebhookResponse {
    values: ConfigValues,
}

#[allow(dead_code)]
#[derive(Debug, Clone, serde::Serialize)]
struct DeviceDashboardInfo {
    dashboard_url: String,
    online: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct CodaStoreLink {
    pub store: String,
    pub front_office: Option<String>,
    pub back_office: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CodaRowsResponse {
    items: Vec<CodaRow>,
    #[serde(rename = "nextPageToken")]
    next_page_token: Option<String>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize)]
struct CodaRow {
    id: String,
    name: Option<String>,
    values: HashMap<String, Value>,
}


#[derive(Serialize)]
pub struct SimpleResult {
    pub success: bool,
    pub message: String,
}

fn save_key_to_keyring(username: &str, key: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, username)
        .map_err(|e| format!("Failed to create keyring entry: {e}"))?;
    entry
        .set_password(key)
        .map_err(|e| format!("Failed to save key: {e}"))
}

fn get_key_from_keyring(username: &str) -> Result<String, String> {
    let entry = Entry::new(SERVICE_NAME, username)
        .map_err(|e| format!("Failed to create keyring entry: {e}"))?;
    entry
        .get_password()
        .map_err(|e| format!("Failed to read key: {e}"))
}

fn delete_key_from_keyring(username: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, username)
        .map_err(|e| format!("Failed to create keyring entry: {e}"))?;
    entry
        .delete_credential()
        .map_err(|e| format!("Failed to delete key: {e}"))
}

#[tauri::command]
pub async fn save_ahiyakawo_key(username: String, key: String) -> SimpleResult {
    match save_key_to_keyring(&username, &key) {
        Ok(_) => SimpleResult {
            success: true,
            message: "Key saved securely".into(),
        },
        Err(e) => SimpleResult {
            success: false,
            message: e,
        },
    }
}

#[tauri::command]
pub async fn has_ahiyakawo_key(username: String) -> SimpleResult {
    match get_key_from_keyring(&username) {
        Ok(_) => SimpleResult {
            success: true,
            message: "Key exists".into(),
        },
        Err(e) => SimpleResult {
            success: false,
            message: e,
        },
    }
}

#[tauri::command]
pub async fn clear_ahiyakawo_key(username: String) -> SimpleResult {
    match delete_key_from_keyring(&username) {
        Ok(_) => SimpleResult {
            success: true,
            message: "Key cleared".into(),
        },
        Err(e) => SimpleResult {
            success: false,
            message: e,
        },
    }
}

// ── GitHub feedback ───────────────────────────────────────────────────────────

const GITHUB_FEEDBACK_REPO: &str = "Gicotto/Ahiyakawo";

#[derive(Serialize)]
pub struct FeedbackResult {
    pub success: bool,
    pub message: String,
    pub issue_url: Option<String>,
    pub issue_number: Option<u64>,
}

#[tauri::command]
pub async fn submit_github_issue(
    client: tauri::State<'_, reqwest::Client>,
    title: String,
    body: String,
    label: String,
) -> Result<FeedbackResult, String> {
    let token = match env::var("GITHUB_TOKEN") {
        Ok(t) if !t.trim().is_empty() => t,
        _ => return Ok(FeedbackResult {
            success: false,
            message: "GitHub token not loaded — reload config from webhook first.".into(),
            issue_url: None,
            issue_number: None,
        }),
    };

    let label_name = match label.as_str() {
        "feature" => "enhancement",
        "other"   => "question",
        _         => "bug",
    };

    let resp = client
        .post(format!("https://api.github.com/repos/{}/issues", GITHUB_FEEDBACK_REPO))
        .header("Authorization",       format!("Bearer {}", token))
        .header("Accept",              "application/vnd.github+json")
        .header("X-GitHub-Api-Version","2022-11-28")
        .header("User-Agent",          "AhiyakawoVNC")
        .json(&json!({ "title": title, "body": body, "labels": [label_name] }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if resp.status().is_success() {
        let data: Value = resp.json().await.map_err(|e| e.to_string())?;
        Ok(FeedbackResult {
            success: true,
            message: format!("Issue #{} created.", data["number"].as_u64().unwrap_or(0)),
            issue_url: data["html_url"].as_str().map(String::from),
            issue_number: data["number"].as_u64(),
        })
    } else {
        let status = resp.status().as_u16();
        let text   = resp.text().await.unwrap_or_default();
        Ok(FeedbackResult {
            success: false,
            message: format!("GitHub API error {}: {}", status, text),
            issue_url: None,
            issue_number: None,
        })
    }
}

// ── Cloud Oms (MOMS) credential storage ────────────────────────────────────

const MOMS_USER_KEY: &str = "moms_credentials_user";
const MOMS_PASS_KEY: &str = "moms_credentials_pass";


/// Save Cloud Oms login credentials securely to the OS keyring.
#[tauri::command]
pub async fn pos_save_moms_credentials(username: String, password: String) -> SimpleResult {
    let save_user = Entry::new(SERVICE_NAME, MOMS_USER_KEY)
        .map_err(|e| format!("{e}"))
        .and_then(|e| e.set_password(&username).map_err(|e| format!("{e}")));
    if let Err(e) = save_user {
        return SimpleResult { success: false, message: format!("Failed to save username: {e}") };
    }
    let save_pass = Entry::new(SERVICE_NAME, MOMS_PASS_KEY)
        .map_err(|e| format!("{e}"))
        .and_then(|e| e.set_password(&password).map_err(|e| format!("{e}")));
    if let Err(e) = save_pass {
        return SimpleResult { success: false, message: format!("Failed to save password: {e}") };
    }
    SimpleResult { success: true, message: "Cloud Oms credentials saved securely".into() }
}

#[derive(Serialize)]
pub struct MomsCredsStatus {
    pub has_credentials: bool,
    pub username: Option<String>,
}

/// Check whether Cloud Oms credentials are stored in the OS keyring.
/// Returns the saved username for display but never the password.
#[tauri::command]
pub async fn pos_has_moms_credentials() -> MomsCredsStatus {
    let username = Entry::new(SERVICE_NAME, MOMS_USER_KEY)
        .ok()
        .and_then(|e| e.get_password().ok())
        .filter(|s| !s.trim().is_empty());
    let has_pass = Entry::new(SERVICE_NAME, MOMS_PASS_KEY)
        .ok()
        .and_then(|e| e.get_password().ok())
        .filter(|s| !s.trim().is_empty())
        .is_some();
    MomsCredsStatus {
        has_credentials: username.is_some() && has_pass,
        username,
    }
}

/// Remove Cloud Oms credentials from the OS keyring.
#[tauri::command]
pub async fn pos_clear_moms_credentials() -> SimpleResult {
    let _ = Entry::new(SERVICE_NAME, MOMS_USER_KEY).ok().map(|e| e.delete_credential());
    let _ = Entry::new(SERVICE_NAME, MOMS_PASS_KEY).ok().map(|e| e.delete_credential());
    SimpleResult { success: true, message: "Cloud Oms credentials cleared".into() }
}

#[tauri::command]
pub fn get_default_shell() -> String {
    #[cfg(target_os = "windows")]
    {
        std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
    }
}

// Load stores from bundled JSON file
fn load_stores_from_file(app_handle: &AppHandle) -> Result<HashMap<String, StoreData>, Box<dyn std::error::Error>> {
    use std::fs;

    // Try the new Tauri 2.0 API first
    let resource_path = match app_handle.path().resource_dir() {
        Ok(dir) => {
            println!(" Using resource_dir: {}", dir.display());
            dir.join("stores.json")
        }
        Err(e) => {
            println!(" Failed to get resource_dir: {}", e);
            // Fallback: try relative to executable
            let exe_dir = std::env::current_exe()
                .map_err(|e| format!("Failed to get current exe path: {}", e))?
                .parent()
                .ok_or("Failed to get exe parent directory")?
                .to_path_buf();

            println!(" Fallback: trying relative to exe at {}", exe_dir.display());
            exe_dir.join("stores.json")
        }
    };

    println!(" Attempting to load stores from: {}", resource_path.display());

    // Check if the file exists
    if !resource_path.exists() {
        println!(" File does not exist at: {}", resource_path.display());

        // List what files ARE in the resource directory
        if let Some(resource_dir) = resource_path.parent() {
            println!(" Contents of directory {}:", resource_dir.display());
            match fs::read_dir(resource_dir) {
                Ok(entries) => {
                    for entry in entries {
                        if let Ok(entry) = entry {
                            println!("  - {}", entry.file_name().to_string_lossy());
                        }
                    }
                }
                Err(e) => println!("Could not read directory: {}", e),
            }
        }

        // Also try some alternative locations
        let alternative_paths = vec![
            std::env::current_dir().unwrap_or_default().join("stores.json"),
            app_handle.path().app_data_dir().unwrap_or_default().join("stores.json"),
            app_handle.path().app_config_dir().unwrap_or_default().join("stores.json"),
        ];

        println!(" Trying alternative locations:");
        for alt_path in &alternative_paths {
            println!("  Checking: {}", alt_path.display());
            if alt_path.exists() {
                println!("   Found at: {}", alt_path.display());
                let contents = fs::read_to_string(alt_path)?;
                let stores: HashMap<String, StoreData> = serde_json::from_str(&contents)?;
                println!(" Successfully loaded {} stores from alternative location", stores.len());
                return Ok(stores);
            }
        }

        return Err("stores.json not found in any expected location".into());
    }

    let contents = fs::read_to_string(&resource_path)?;
    println!(" File contents length: {} bytes", contents.len());

    let stores: HashMap<String, StoreData> = serde_json::from_str(&contents)?;
    println!(" Successfully parsed {} stores from JSON", stores.len());

    Ok(stores)
}

// Alternative: Use embedded JSON as fallback
fn load_stores_embedded() -> Result<HashMap<String, StoreData>, Box<dyn std::error::Error>> {
    // Include the JSON file at compile time as a fallback
    // This requires stores.json to be in the src-tauri/ directory
    const EMBEDDED_STORES: &str = include_str!("../stores.json");

    println!(" Loading stores from embedded JSON");
    let stores: HashMap<String, StoreData> = serde_json::from_str(EMBEDDED_STORES)?;
    println!(" Successfully parsed {} stores from embedded JSON", stores.len());

    Ok(stores)
}

// Fallback: Create default stores if file doesn't exist
fn create_default_stores() -> HashMap<String, StoreData> {
    println!(" Using fallback default stores");
    HashMap::from([
        ("001".to_string(), StoreData {
            name: "Downtown Store".to_string(),
            store_ip: "192.168.1.0/24".to_string(),
            secure_ip: "10.0.1.0/24".to_string(),
        }),
        ("002".to_string(), StoreData {
            name: "Mall Location".to_string(),
            store_ip: "192.168.2.0/24".to_string(),
            secure_ip: "10.0.2.0/24".to_string(),
        }),
        ("003".to_string(), StoreData {
            name: "Suburban Branch".to_string(),
            store_ip: "192.168.3.0/24".to_string(),
            secure_ip: "10.0.3.0/24".to_string(),
        }),
        ("004".to_string(), StoreData {
            name: "Airport Store".to_string(),
            store_ip: "192.168.4.0/24".to_string(),
            secure_ip: "10.0.4.0/24".to_string(),
        }),
    ])
}

#[command]
pub async fn get_stores_data(app_handle: AppHandle) -> Result<HashMap<String, StoreData>, String> {
    // Try loading strategies in order of preference:
    // 1. From bundled resource file
    // 2. From embedded JSON (if stores.json is in src-tauri/)
    // 3. Default hardcoded stores

    // Strategy 1: Try bundled resource
    match load_stores_from_file(&app_handle) {
        Ok(stores) => {
            println!("Loaded {} stores from bundled stores.json", stores.len());
            return Ok(stores);
        }
        Err(e) => {
            println!("Failed to load bundled stores.json: {}", e);
        }
    }

    // Strategy 2: Try embedded JSON
    match load_stores_embedded() {
        Ok(stores) => {
            println!(" Loaded {} stores from embedded JSON", stores.len());
            return Ok(stores);
        }
        Err(e) => {
            println!(" Failed to load embedded stores.json: {}", e);
        }
    }

    // Strategy 3: Use default stores
    println!(" Using default stores as final fallback");
    Ok(create_default_stores())
}


// Modified 11/13/2025
#[command]
pub async fn launch_vnc_client(
    ip_address: String,
    port: u16,
    password: Option<String>,
) -> Result<String, String> {
    println!("Launching VNC client for {}:{}", ip_address, port);

    // Validate IP address format
    if !is_valid_ip(&ip_address) {
        return Err("Invalid IP address format".to_string());
    }

    let vnc_target = format!("{}:{}", ip_address, port);

    // Try different VNC clients based on platform
    let result = if cfg!(target_os = "windows") {
        launch_windows_vnc_client(&vnc_target, password.as_deref())
    } else if cfg!(target_os = "macos") {
        launch_macos_vnc_client(&vnc_target, password.as_deref())
    } else {
        launch_linux_vnc_client(&vnc_target, password.as_deref())
    };

    match result {
        Ok(client_name) => {
            let message = format!("Successfully launched {} for {}", client_name, vnc_target);
            println!("{}", message);
            Ok(message)
        }
        Err(e) => {
            let error_msg = format!("Failed to launch VNC client: {}", e);
            eprintln!("{}", error_msg);
            Err(error_msg)
        }
    }
}

fn is_valid_ip(ip: &str) -> bool {
    use std::net::Ipv4Addr;
    ip.parse::<Ipv4Addr>().is_ok()
}

fn launch_windows_vnc_client(target: &str, password: Option<&str>) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        use std::path::Path;

        println!(" Attempting to launch Windows VNC client for target: {}", target);

        // Common installation paths for TightVNC and other VNC clients
        let common_paths = vec![
            r"C:\Program Files\TightVNC\tvnviewer.exe",
            r"C:\Program Files (x86)\TightVNC\tvnviewer.exe",
            r"C:\TightVNC\tvnviewer.exe",
            r"C:\Program Files\RealVNC\VNC Viewer\vncviewer.exe",
            r"C:\Program Files (x86)\RealVNC\VNC Viewer\vncviewer.exe",
            r"C:\Program Files\uvnc bvba\UltraVNC\vncviewer.exe",
            r"C:\Program Files (x86)\uvnc bvba\UltraVNC\vncviewer.exe",
            r"C:\Program Files\UltraVNC\vncviewer.exe",
            r"C:\Program Files (x86)\UltraVNC\vncviewer.exe",
            r"C:\Program Files\VNC\vncviewer.exe",
            r"C:\Program Files (x86)\VNC\vncviewer.exe",
        ];

        // First, try to find VNC clients in common installation paths
        for path in &common_paths {
            if Path::new(path).exists() {
                println!("Found VNC client at: {}", path);

                let mut cmd = Command::new(path);

                if path.contains("tvnviewer.exe") {
                    // TightVNC specific format: use -host= and -password= with equals signs
                    // Extract host and port from target (format: "host:port")
                    if let Some((host, port)) = target.split_once(':') {
                        cmd.arg(format!("-host={}", host));
                        cmd.arg(format!("-port={}", port));
                    } else {
                        // Fallback: assume it's just a host
                        cmd.arg(format!("-host={}", target));
                    }

                    // Add password if provided
                    if let Some(pwd) = password {
                        cmd.arg(format!("-password={}", pwd));
                    }
                } else {
                    // Standard format for other VNC clients
                    cmd.arg(target);

                    // Add password if provided and this is RealVNC
                    if let Some(pwd) = password {
                        if path.contains("vncviewer.exe") && path.contains("RealVNC") {
                            cmd.args(&["-password", pwd]);
                        }
                    }
                }

                match cmd.spawn() {
                    Ok(_) => {
                        let client_name = Path::new(path)
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_string();
                        println!("Successfully launched: {}", client_name);
                        return Ok(format!("{} from {}", client_name, path));
                    }
                    Err(e) => {
                        println!("Failed to launch {}: {}", path, e);
                        continue;
                    }
                }
            } else {
                println!("VNC client not found at: {}", path);
            }
        }

        // Second, try launching from PATH with correct TightVNC format
        println!("Trying VNC clients from system PATH...");

        // Try TightVNC from PATH with correct format
        if let Some((host, port)) = target.split_once(':') {
            let mut tightvnc_cmd = Command::new("tvnviewer.exe");
            tightvnc_cmd.arg(format!("-host={}", host));
            tightvnc_cmd.arg(format!("-port={}", port));

            if let Some(pwd) = password {
                tightvnc_cmd.arg(format!("-password={}", pwd));
            }

            match tightvnc_cmd.spawn() {
                Ok(_) => {
                    println!("Successfully launched: tvnviewer.exe from PATH");
                    return Ok("tvnviewer.exe from PATH".to_string());
                }
                Err(e) => {
                    println!("Failed to launch tvnviewer.exe from PATH: {}", e);
                }
            }
        }

        // Try other VNC clients from PATH
        let other_clients: Vec<(&str, Vec<&str>)> = vec![
            ("vncviewer.exe", vec![target]),
            ("realvnc-vncviewer.exe", vec![target]),
            ("ultravnc-vncviewer.exe", vec![target]),
        ];

        for (client, mut args) in other_clients {
            if let Some(pwd) = password {
                if client == "vncviewer.exe" {
                    args.insert(0, "-password");
                    args.insert(1, pwd);
                }
            }

            match Command::new(client).args(&args).spawn() {
                Ok(_) => {
                    println!("Successfully launched: {}", client);
                    return Ok(format!("{} from PATH", client));
                }
                Err(e) => {
                    println!("Failed to launch {} from PATH: {}", client, e);
                    continue;
                }
            }
        }

        // Third, try to launch using Windows registry to find installed VNC clients
        println!(" Searching Windows registry for VNC applications...");
        if let Ok(vnc_from_registry) = find_vnc_from_registry(target, password) {
            return Ok(vnc_from_registry);
        }

        // Fourth, try the file association approach
        println!("Trying file association method...");
        match Command::new("cmd")
            .args(&["/C", "start", &format!("vnc://{}", target)])
            .spawn()
        {
            Ok(_) => {
                println!(" Launched using Windows file association");
                Ok("Windows VNC file association".to_string())
            }
            Err(e) => {
                println!("File association method failed: {}", e);

                Err(format!(
                    "No VNC client found. Please ensure TightVNC is installed at one of these locations:\n\
                    - C:\\Program Files\\TightVNC\\tvnviewer.exe\n\
                    - C:\\Program Files (x86)\\TightVNC\\tvnviewer.exe\n\
                    \nOr install TightVNC from: https://www.tightvnc.com/download.php\n\
                    \nOriginal error: {}", e
                ))
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = target;
        let _ = password;
        Err("Windows VNC client called on non-Windows platform".to_string())
    }
}



// Also fix the find_vnc_from_registry function parameters
#[cfg(target_os = "windows")]
fn find_vnc_from_registry(_target: &str, _password: Option<&str>) -> Result<String, String> {
    use std::process::Command;

    // Try to query the Windows registry for installed applications
    let registry_queries = vec![
        // Query for TightVNC
        r#"reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" /s /f "TightVNC" 2>nul"#,
        // Query for RealVNC
        r#"reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" /s /f "RealVNC" 2>nul"#,
        // Query for UltraVNC
        r#"reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" /s /f "UltraVNC" 2>nul"#,
    ];

    for query in registry_queries {
        if let Ok(output) = Command::new("cmd").args(&["/C", query]).output() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if stdout.contains("DisplayName") && stdout.contains("InstallLocation") {
                println!("Found VNC application in registry: {}", stdout);
                // Could parse the InstallLocation and try to launch from there
                // This is more complex to implement fully, but provides a path for future enhancement
            }
        }
    }

    Err("No VNC clients found in registry".to_string())
}

fn launch_macos_vnc_client(_target: &str, _password: Option<&str>) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        use std::path::Path;

        println!(" Attempting to launch macOS VNC client for target: {}", _target);

        // For programmatic password passing, try VNC clients with true command-line password support
        if let Some(pwd) = _password {
            println!(" Password provided - trying VNC clients with automated password input");
            println!(" Skipping TigerVNC - prioritizing macOS Screen Sharing for better high-DPI scaling");

            // PRIORITY: Try AppleScript method for Screen Sharing with enhanced scaling
            println!(" Trying macOS Screen Sharing with AppleScript (PRIORITY for high-DPI scaling)");
            match launch_screen_sharing_applescript(_target, pwd) {
                Ok(result) => return Ok(result),
                Err(e) => println!(" AppleScript Screen Sharing failed: {}", e),
            }
        } // Close the if let Some(pwd) = _password block

        // RealVNC Viewer installation paths (good UI but limited password support)
        let realvnc_paths = vec![
            "/Applications/VNC Viewer.app/Contents/MacOS/vncviewer",
            "/Applications/RealVNC/VNC Viewer.app/Contents/MacOS/vncviewer",
        ];

        // Try RealVNC Viewer (will prompt for password)
        for realvnc_path in &realvnc_paths {
            if Path::new(realvnc_path).exists() {
                println!("Found RealVNC Viewer at: {}", realvnc_path);

                let mut cmd = Command::new(realvnc_path);

                // RealVNC Viewer command line arguments
                cmd.arg(_target);

                // RealVNC Viewer doesn't support direct password parameter
                // It will prompt for password interactively or use stored credentials
                // We can try to set a username if provided, but password must be entered manually
                if let Some(_pwd) = _password {
                    println!(" RealVNC Viewer doesn't support command-line password. Will prompt for password.");
                    // Note: RealVNC Viewer will show password dialog
                }

                match cmd.spawn() {
                    Ok(_) => {
                        println!("Successfully launched RealVNC Viewer");
                        return Ok("RealVNC Viewer".to_string());
                    }
                    Err(e) => {
                        println!("Failed to launch RealVNC Viewer at {}: {}", realvnc_path, e);
                        continue;
                    }
                }
            } else {
                println!("RealVNC Viewer not found at: {}", realvnc_path);
            }
        }

        // Fallback: Try TightVNC if RealVNC not available
        println!("RealVNC Viewer not found, trying TightVNC...");
        let tightvnc_paths = vec![
            "/Applications/TightVNC/TightVNC Viewer.app/Contents/MacOS/TightVNC Viewer",
            "/Applications/TightVNC Viewer.app/Contents/MacOS/TightVNC Viewer",
        ];

        for tightvnc_path in &tightvnc_paths {
            if Path::new(tightvnc_path).exists() {
                println!("Found TightVNC at: {}", tightvnc_path);

                let mut cmd = Command::new(tightvnc_path);

                // TightVNC command line arguments
                if let Some((host, port)) = _target.split_once(':') {
                    cmd.arg(format!("{}::{}", host, port)); // TightVNC format: host::port
                } else {
                    cmd.arg(format!("{}::5900", _target)); // Default VNC port
                }

                // Add password if provided
                if let Some(pwd) = _password {
                    cmd.args(&["-password", pwd]);
                }

                match cmd.spawn() {
                    Ok(_) => {
                        println!("Successfully launched TightVNC");
                        return Ok("TightVNC".to_string());
                    }
                    Err(e) => {
                        println!("Failed to launch TightVNC at {}: {}", tightvnc_path, e);
                        continue;
                    }
                }
            } else {
                println!("TightVNC not found at: {}", tightvnc_path);
            }
        }

        // Final fallback to system VNC clients and Screen Sharing
        println!("Dedicated VNC clients not found, trying system fallbacks...");

        // Create VNC URL with optional password embedded for Screen Sharing
        let vnc_url = if let Some(pwd) = _password {
            // Format: vnc://password@host:port
            format!("vnc://{}@{}", pwd, _target)
        } else {
            format!("vnc://{}", _target)
        };

        let fallback_clients = vec![
            // Generic vncviewer from Homebrew (try both password formats)
            ("vncviewer", vec![_target]),
            // Built-in Screen Sharing with password support
            ("open", vec![&vnc_url]),
        ];

        for (client, mut args) in fallback_clients {
            // Add password for compatible clients
            if let Some(pwd) = _password {
                if client.contains("vncviewer") {
                    // Try TigerVNC format first (-passwd)
                    args.extend_from_slice(&["-passwd", pwd]);
                }
                // For Screen Sharing via 'open', password is already embedded in URL
            }

            match Command::new(client)
                .args(&args)
                .spawn()
            {
                Ok(_) => {
                    let client_name = if client == "open" {
                        "macOS Screen Sharing"
                    } else {
                        client
                    };
                    println!("Successfully launched fallback client: {}", client_name);
                    return Ok(client_name.to_string());
                }
                Err(e) => {
                    println!("Failed to launch {}: {}", client, e);
                    continue;
                }
            }
        }

        // AppleScript method already tried as priority method above

        Err(format!(
            "No VNC client found on macOS. For best command-line password support, please install TigerVNC:\n\
            - Install via Homebrew: brew install tiger-vnc\n\
            \nFor GUI-based connections, install RealVNC Viewer (will prompt for password):\n\
            - Download from: https://www.realvnc.com/en/connect/download/viewer/\n\
            - Or install via Homebrew: brew install --cask vnc-viewer\n\
            \nAlternatively, install TightVNC:\n\
            - Download from: https://www.tightvnc.com/download.php\n\
            \nSearched locations:\n{}\n{}",
            realvnc_paths.join("\n"),
            if _password.is_some() {
                format!("\nTigerVNC locations searched:\n{}",
                    vec!["/usr/local/bin/vncviewer", "/opt/homebrew/bin/vncviewer", "/Applications/TigerVNC Viewer.app/Contents/MacOS/vncviewer"].join("\n"))
            } else {
                String::new()
            }
        ))
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("macOS VNC client called on non-macOS platform".to_string())
    }
}

#[cfg(target_os = "macos")]
fn launch_screen_sharing_applescript(target: &str, password: &str) -> Result<String, String> {
    use std::process::Command;

    println!(" Attempting AppleScript Screen Sharing launch for: {}", target);

    // Simple AppleScript to launch Screen Sharing with VNC URL
    let applescript = format!(r#"
        tell application "Screen Sharing"
            activate
            delay 2

            -- Try to open VNC URL directly
            open location "vnc://{}"
            delay 3

            -- Handle password dialog if it appears
            tell application "System Events"
                tell process "Screen Sharing"
                    repeat with i from 1 to 15
                        if exists window "Authentication Required" then
                            keystroke "{}"
                            delay 0.2
                            keystroke return
                            exit repeat
                        else if exists window "Password Required" then
                            keystroke "{}"
                            delay 0.2
                            keystroke return
                            exit repeat
                        else if exists text field 1 of window 1 then
                            keystroke "{}"
                            delay 0.2
                            keystroke return
                            exit repeat
                        end if
                        delay 0.3
                    end repeat
                end tell
            end tell
        end tell
    "#, target, password, password, password);

    match Command::new("osascript")
        .args(&["-e", &applescript])
        .spawn()
    {
        Ok(_) => {
            println!("AppleScript Screen Sharing launched successfully");
            Ok("macOS Screen Sharing (AppleScript)".to_string())
        }
        Err(e) => {
            println!("AppleScript Screen Sharing failed: {}", e);
            Err(format!("AppleScript method failed: {}", e))
        }
    }
}
fn launch_linux_vnc_client(_target: &str, _password: Option<&str>) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        // Pre-format the VNC URLs to avoid borrowing issues
        let vnc_url = format!("vnc://{}", _target);

        // Try common Linux VNC clients
        let clients = vec![
            ("vncviewer", vec![_target]),
            ("xvncviewer", vec![_target]),
            ("tigervnc", vec![_target]),
            ("realvnc-vncviewer", vec![_target]),
            ("remmina", vec![vnc_url.as_str()]),
            ("vinagre", vec![vnc_url.as_str()]),
        ];

        for (client, mut args) in clients {
            // Add password parameter if provided and supported
            if let Some(pwd) = _password {
                if client == "vncviewer" || client == "xvncviewer" {
                    args.extend_from_slice(&["-passwd", pwd]);
                }
            }

            match Command::new(client)
                .args(&args)
                .spawn()
            {
                Ok(_) => return Ok(client.to_string()),
                Err(e) => {
                    println!("Failed to launch {}: {}", client, e);
                    continue;
                }
            }
        }

        Err("No VNC client found on Linux".to_string())
    }

    #[cfg(not(target_os = "linux"))]
    {
        Err("Linux VNC client called on non-Linux platform".to_string())
    }
}

// Optional: Function to check if VNC clients are available
#[command]
pub async fn check_vnc_clients() -> Result<Vec<String>, String> {
    let mut available_clients = Vec::new();

    let clients = if cfg!(target_os = "windows") {
        vec!["vncviewer.exe", "tvnviewer.exe", "realvnc-vncviewer.exe"]
    } else if cfg!(target_os = "macos") {
        vec!["vncviewer", "open"]
    } else {
        vec!["vncviewer", "xvncviewer", "tigervnc", "remmina", "vinagre"]
    };

    for client in clients {
        match Command::new(client)
            .arg("--version")
            .output()
        {
            Ok(_) => available_clients.push(client.to_string()),
            Err(_) => continue,
        }
    }

    if available_clients.is_empty() {
        Err("No VNC clients found on system".to_string())
    } else {
        Ok(available_clients)
    }
}


// ── UltraVNC ──────────────────────────────────────────────────────────────────
//
// UltraVNC is Windows-only. macOS and Linux return a descriptive error.
//
// Key behavioural differences from TightVNC:
//   • Binary is `vncviewer.exe` (generic name) — must use full path from known dirs.
//   • Port syntax: `host::port` (double colon = TCP port; single colon = display num).
//   • Password flag: `/password <pwd>` (space, no equals) rather than `-password=`.
//   • DSM encryption plugins (`.dsm` files) live next to the viewer binary; the server
//     and viewer must use the same plugin — mismatch silently fails to connect.
//   • Registry key is `HKLM\SOFTWARE\uvnc bvba\UltraVNC`, not the standard Uninstall
//     tree, so the generic find_vnc_from_registry helper won't locate it.

/// Ordered list of candidate UltraVNC viewer paths on Windows.
#[cfg(target_os = "windows")]
const UVNC_PATHS: &[&str] = &[
    r"C:\Program Files\uvnc bvba\UltraVNC\vncviewer.exe",
    r"C:\Program Files (x86)\uvnc bvba\UltraVNC\vncviewer.exe",
    r"C:\Program Files\UltraVNC\vncviewer.exe",
    r"C:\Program Files (x86)\UltraVNC\vncviewer.exe",
    r"C:\UltraVNC\vncviewer.exe",
];

/// Registry value that holds the UltraVNC install directory.
/// Key: `HKLM\SOFTWARE\uvnc bvba\UltraVNC`  Value: `(Default)` or `path`
#[cfg(target_os = "windows")]
const UVNC_REG_KEY: &str = r"HKLM\SOFTWARE\uvnc bvba\UltraVNC";

/// Probe the Windows registry for the UltraVNC install path and return the
/// full viewer binary path if found.
#[cfg(target_os = "windows")]
fn find_ultravnc_path_from_registry() -> Option<String> {
    use std::path::Path;

    let query = format!(r#"reg query "{}" /ve 2>nul"#, UVNC_REG_KEY);
    let output = Command::new("cmd").args(&["/C", &query]).output().ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);

    // The default value typically contains the install dir (no trailing slash).
    for line in stdout.lines() {
        let line = line.trim();
        // reg.exe emits lines like:  `    (Default)    REG_SZ    C:\Program Files\UltraVNC`
        if line.contains("REG_SZ") {
            let parts: Vec<&str> = line.splitn(3, "REG_SZ").collect();
            if let Some(dir) = parts.get(1) {
                let dir = dir.trim();
                let candidate = format!(r"{}\vncviewer.exe", dir);
                if Path::new(&candidate).exists() {
                    println!("find_ultravnc_path_from_registry: found at {}", candidate);
                    return Some(candidate);
                }
            }
        }
    }
    None
}

/// Locate the UltraVNC viewer binary. Checks known install paths first, then
/// falls back to the registry. Returns `None` if not found.
#[cfg(target_os = "windows")]
fn find_ultravnc_viewer() -> Option<String> {
    use std::path::Path;

    for &p in UVNC_PATHS {
        if Path::new(p).exists() {
            println!("find_ultravnc_viewer: found at {}", p);
            return Some(p.to_string());
        }
    }

    // Registry fallback
    find_ultravnc_path_from_registry()
}

/// Windows-only inner launcher. Called by `launch_ultravnc_client`.
///
/// `dsm_plugin` — optional path to a `.dsm` encryption plugin file.
/// The plugin must match what the server is configured to use; a mismatch
/// will cause a silent connection failure at the UltraVNC level.
#[cfg(target_os = "windows")]
fn launch_windows_ultravnc(
    target: &str,
    password: Option<&str>,
    dsm_plugin: Option<&str>,
) -> Result<String, String> {
    use std::path::Path;

    println!("launch_windows_ultravnc: target={}", target);

    let viewer_path = find_ultravnc_viewer().ok_or_else(|| {
        format!(
            "UltraVNC viewer not found. Checked paths:\n{}\n\
             Registry key: {}\n\
             Download from: https://uvnc.com/downloads/ultravnc.html",
            UVNC_PATHS.join("\n"),
            UVNC_REG_KEY,
        )
    })?;

    let mut cmd = Command::new(&viewer_path);

    // UltraVNC connection string: host::port (double colon = actual TCP port).
    // Single colon means display number (0 = 5900, 1 = 5901, …).
    let conn_str = match target.split_once(':') {
        Some((host, port)) => format!("{}::{}", host, port),
        None => target.to_string(), // bare host, server default port
    };
    cmd.arg(&conn_str);

    // Password via command line — appears in process list.
    // Prefer /passwordfile if a pre-created binary password file is available,
    // but that requires out-of-band setup so we fall back to plaintext here.
    if let Some(pwd) = password {
        cmd.arg("/password");
        cmd.arg(pwd);
    }

    // DSM encryption plugin. The .dsm file must exist next to vncviewer.exe
    // on the viewer side AND match the plugin configured on the server side.
    if let Some(plugin) = dsm_plugin {
        let plugin_path = Path::new(plugin);
        if !plugin_path.exists() {
            println!(
                "launch_windows_ultravnc: WARNING — DSM plugin not found at {:?}",
                plugin_path
            );
        }
        cmd.arg("/dsmplugin");
        cmd.arg(plugin);
    }

    cmd.spawn()
        .map(|_| {
            println!("launch_windows_ultravnc: spawned successfully from {}", viewer_path);
            format!("UltraVNC from {}", viewer_path)
        })
        .map_err(|e| format!("Failed to spawn UltraVNC viewer at {}: {}", viewer_path, e))
}

/// Tauri command — launch UltraVNC Viewer.
///
/// Parameters:
///   `ip_address`  — IPv4 address of the VNC server.
///   `port`        — TCP port (e.g. 5900). Passed as `host::port` to the viewer.
///   `password`    — Optional plaintext password (visible in process list on Windows).
///   `dsm_plugin`  — Optional path to a `.dsm` encryption plugin file.
///                   Must match the plugin the server is using; mismatch = silent failure.
#[tauri::command]
pub async fn launch_ultravnc_client(
    ip_address: String,
    port: u16,
    password: Option<String>,
    dsm_plugin: Option<String>,
) -> Result<String, String> {
    println!("launch_ultravnc_client: {}:{}", ip_address, port);

    if !is_valid_ip(&ip_address) {
        return Err("Invalid IP address format".to_string());
    }

    let target = format!("{}:{}", ip_address, port);

    #[cfg(target_os = "windows")]
    {
        launch_windows_ultravnc(&target, password.as_deref(), dsm_plugin.as_deref())
            .map(|name| format!("Successfully launched {} for {}", name, target))
            .map_err(|e| format!("UltraVNC launch failed: {}", e))
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (target, password, dsm_plugin);
        Err(
            "UltraVNC Viewer is Windows-only. \
             On macOS use Screen Sharing or TightVNC; on Linux use tigervnc or remmina."
                .to_string(),
        )
    }
}

/// Tauri command — detect whether UltraVNC Viewer is installed and return its path.
/// Returns `Ok(path)` if found, `Err` with checked locations if not.
#[tauri::command]
pub async fn check_ultravnc_available() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        find_ultravnc_viewer()
            .ok_or_else(|| {
                format!(
                    "UltraVNC not found. Checked:\n{}\nRegistry: {}",
                    UVNC_PATHS.join("\n"),
                    UVNC_REG_KEY,
                )
            })
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("UltraVNC is Windows-only; not applicable on this platform.".to_string())
    }
}

// ── End UltraVNC ──────────────────────────────────────────────────────────────

// Platform-specific ping implementation
#[cfg(target_os = "windows")]
fn ping_command(ip: &str) -> std::io::Result<std::process::Output> {
    use std::os::windows::process::CommandExt;

    Command::new("ping")
        .args(&["-n", "1", "-w", "3000", ip])
        .creation_flags(0x08000000) // CREATE_NO_WINDOW flag
        .output()
}

#[cfg(not(target_os = "windows"))]
fn ping_command(ip: &str) -> std::io::Result<std::process::Output> {
    // Unix-like: ping -c 1 -W 3 <ip>
    Command::new("ping")
        .args(&["-c", "1", "-W", "3", ip])
        .output()
}

// Ping function to check if an IP address is reachable (single ping)
#[command]
pub async fn ping_ip(ip_address: String) -> Result<PingResult, String> {
    println!("Pinging IP address: {}", ip_address);

    // Validate IP address format
    if !is_valid_ip(&ip_address) {
        return Ok(PingResult {
            success: false,
            time: None,
            error: Some("Invalid IP address format".to_string()),
        });
    }

    let start_time = Instant::now();

    // Use platform-specific ping implementation
    let result = ping_command(&ip_address);

    match result {
        Ok(output) => {
            let elapsed = start_time.elapsed();
            let elapsed_ms = elapsed.as_millis();

            if output.status.success() {
                Ok(PingResult {
                    success: true,
                    time: Some(format!("{}ms", elapsed_ms)),
                    error: None,
                })
            } else {
                let stderr = String::from_utf8_lossy(&output.stderr);
                Ok(PingResult {
                    success: false,
                    time: None,
                    error: Some(format!("Ping failed: {}", stderr.trim())),
                })
            }
        }
        Err(e) => Ok(PingResult {
            success: false,
            time: None,
            error: Some(format!("Failed to execute ping command: {}", e)),
        }),
    }
}

#[tauri::command]
pub async fn get_coda_store_links() -> Result<Vec<CodaStoreLink>, String> {
    dotenv().ok();

    let api_token = env::var("CODA_API_TOKEN")
        .map_err(|_| "CODA_API_TOKEN env var not set".to_string())?;

    let doc_id = env::var("CODA_DOC_ID")
        .map_err(|_| "CODA_DOC_ID env var not set".to_string())?;

    // SneekyDirectory view/table from your URL
    let table_id = env::var("CODA_TABLE_ID")
        .map_err(|_| "CODA_TABLE_ID env var not set".to_string())?;

    let client = reqwest::Client::new();
    let mut results: Vec<CodaStoreLink> = Vec::new();
    let mut page_token: Option<String> = None;

    loop {
        let mut req = client
            .get(format!(
                "https://coda.io/apis/v1/docs/{}/tables/{}/rows",
                doc_id, table_id
            ))
            .bearer_auth(&api_token)
            // useColumnNames=true makes `values` keyed by column *names*
            .query(&[("useColumnNames", "true"), ("limit", "500")]);

        if let Some(ref token) = page_token {
            req = req.query(&[("pageToken", token.as_str())]);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("Failed to call Coda API: {}", e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("Coda returned {}: {}", status, body));
        }

        let parsed: CodaRowsResponse = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse Coda response: {}", e))?;

        for row in parsed.items {
            // See exactly what columns Coda is giving us
            // println!(
            //     "Row keys: {:?}",
            //     row.values.keys().collect::<Vec<_>>()
            // );

            // 1) Grab StoreName (this matches your JSON)
            let store_val = match row.values.get("StoreName") {
                Some(v) => v,
                None => {
                    println!("Skipping row: no StoreName column");
                    continue;
                }
            };

            let store_str = value_to_string(store_val);
            if store_str.trim().is_empty() {
                // println!("Skipping row: empty StoreName");
                continue;
            }

            // 2) Log the raw values before converting
            let _raw_front = row.values.get("FrontOfficeLinks");
            let _raw_back  = row.values.get("BackOfficeLinks");

            // println!(
            //     "Store {} raw front_office={:?} raw_back_office={:?}",
            //     store_str, raw_front, raw_back
            // );

            // 3) Convert to Option<String>, treating empty strings as None
            let front_office = row
                .values
                .get("FrontOfficeLinks")
                .and_then(|v| {
                    let s = value_to_string(v);
                    if s.trim().is_empty() { None } else { Some(s) }
                });

            let back_office = row
                .values
                .get("BackOfficeLinks")
                .and_then(|v| {
                    let s = value_to_string(v);
                    if s.trim().is_empty() { None } else { Some(s) }
                });

            // println!(
            //     "Pushing link row: store={} front_office={:?} back_office={:?}",
            //     store_str, front_office, back_office
            // );

            results.push(CodaStoreLink {
                store: store_str,
                front_office,
                back_office,
            });
        }

        page_token = parsed.next_page_token;
        if page_token.is_none() {
            break;
        }
    }

    // println!("Did things");
    Ok(results)
}

// ── Meraki Uplink (Coda) ─────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct MerakiUplinkRow {
    pub store:       String,
    pub city:        String,
    pub wan1_status: String,
    pub wan2_status: String,
    pub cell_status: String,
    pub last_update: String,
    pub cell:        String,
    pub wan1:        String,
    pub wan2:        String,
    pub data_loss:   String,
    pub unplugged:   String,
    pub url:         String,
}

/// Fetch Meraki appliance uplink status LIVE from the Meraki API (replaces the
/// old Coda-table read). Covers EVERY appliance network in the org — no
/// Oms/Intune name filtering. Returns only stores with WAN 1 or Cellular
/// actually down, so the status board / uplink view show real outages —
/// including the WAN1-down-but-failed-over-to-cell case the Coda table missed
/// (a failed-over WAN reports "failed"/"not connected", never "offline").
///
/// A WAN is UP when its live status is "active" or "ready"; anything else that
/// is present ("failed", "not connected", "connecting") is DOWN. Missing
/// interfaces are treated as up (not flagged). Output keeps the old
/// "offline"/"online" strings so the existing frontend works unchanged.
#[tauri::command]
pub async fn get_meraki_uplinks() -> Result<Vec<MerakiUplinkRow>, String> {
    dotenv().ok();

    let api_key = env::var("MERAKI_API_KEY")
        .map_err(|_| "MERAKI_API_KEY not set — reload config from webhook.".to_string())?;

    let client = Client::new();

    // Resolve org id: explicit ORG_ID env, else first org for this key.
    let org_id = match env::var("ORG_ID") {
        Ok(o) if !o.trim().is_empty() => o,
        _ => {
            let resp = meraki_get_with_retry(
                &client, &api_key,
                "https://api.meraki.com/api/v1/organizations", 4,
            ).await?;
            let orgs: Value = resp.json().await.map_err(|e| e.to_string())?;
            orgs.as_array().and_then(|a| a.first())
                .and_then(|o| o["id"].as_str()).map(String::from)
                .ok_or("No organizations found for this API key")?
        }
    };

    // 1. Networks → map network_id -> (display name, dashboard url).
    let networks = meraki_get_all_pages(
        &client, &api_key,
        &format!("https://api.meraki.com/api/v1/organizations/{org_id}/networks?perPage=1000"),
    ).await?;

    let store_re = Regex::new(r"(\d{3,4})").unwrap();
    let mut net_meta: HashMap<String, (String, String)> = HashMap::new();
    for n in &networks {
        if let Some(id) = n["id"].as_str() {
            let name = n["name"].as_str().unwrap_or("").trim().to_string();
            let url  = n["url"].as_str().unwrap_or("").to_string();
            net_meta.insert(id.to_string(), (name, url));
        }
    }

    // 2. Live appliance uplink statuses for the whole org.
    let statuses = meraki_get_all_pages(
        &client, &api_key,
        &format!("https://api.meraki.com/api/v1/organizations/{org_id}/appliance/uplink/statuses?perPage=1000"),
    ).await?;

    let is_up = |s: &str| {
        let s = s.trim().to_lowercase();
        s == "active" || s == "ready"
    };

    // A network may report MULTIPLE appliances (HA pair, or a spare MX). Group
    // status entries by network and treat an interface as UP if ANY appliance
    // has it up — so a powered-down spare (e.g. 3638) isn't falsely flagged.
    let mut by_net: HashMap<String, Vec<&Value>> = HashMap::new();
    for ns in &statuses {
        let nid = ns["networkId"].as_str().unwrap_or("").to_string();
        if nid.is_empty() { continue; }
        by_net.entry(nid).or_default().push(ns);
    }

    // Pull (wan1, wan1_ip, wan2, wan2_ip, cell, cell_ip, last_reported) from one appliance.
    let extract = |ns: &Value| -> (String, String, String, String, String, String, String) {
        let mut wan1_raw = String::new();
        let mut wan1_ip  = String::new();
        let mut wan2_raw = String::new();
        let mut wan2_ip  = String::new();
        let mut cell_raw = String::new();
        let mut cell_ip  = String::new();
        let mut last = ns["lastReportedAt"].as_str().unwrap_or("").to_string();
        if let Some(arr) = ns["uplinks"].as_array() {
            for u in arr {
                let iface = u["interface"].as_str().unwrap_or("").to_lowercase();
                let st = u["status"].as_str().unwrap_or("").to_string();
                let ip = u["ip"].as_str().unwrap_or("").to_string();
                if last.is_empty() {
                    if let Some(lr) = u["lastReportedAt"].as_str() { last = lr.to_string(); }
                }
                match iface.as_str() {
                    "wan1"     => { wan1_raw = st; wan1_ip = ip; }
                    "wan2"     => { wan2_raw = st; wan2_ip = ip; }
                    "cellular" => { cell_raw = st; cell_ip = ip; }
                    _ => {}
                }
            }
        }
        (wan1_raw, wan1_ip, wan2_raw, wan2_ip, cell_raw, cell_ip, last)
    };

    let mut results: Vec<MerakiUplinkRow> = Vec::new();

    for (network_id, entries) in by_net {
        let parsed: Vec<(String, String, String, String, String, String, String)> =
            entries.iter().map(|ns| extract(ns)).collect();

        // .0 wan1, .2 wan2, .4 cell. An interface is up if up on ANY appliance.
        let wan1_present = parsed.iter().any(|p| !p.0.is_empty());
        let wan2_present = parsed.iter().any(|p| !p.2.is_empty());
        let cell_present = parsed.iter().any(|p| !p.4.is_empty());
        let wan1_up = parsed.iter().any(|p| is_up(&p.0));
        let wan2_up = parsed.iter().any(|p| is_up(&p.2));

        // WAN1 + WAN2 are a SINGLE wired-uplink verdict: online if EITHER WAN is
        // up; down only when both are present and both are down. The primary WAN
        // (WAN1) carries the reported status — WAN2 isn't flagged on its own.
        let wired_present = wan1_present || wan2_present;
        let wired_down = wired_present && !wan1_up && !wan2_up;
        let cell_down = cell_present && !parsed.iter().any(|p| is_up(&p.4));
        if !wired_down && !cell_down { continue; }

        // Display details from the most-online appliance (wan1 > wan2 > cell up > first).
        let (wan1_ip, wan2_ip, cell_ip, last_update) = parsed.iter()
            .find(|p| is_up(&p.0))
            .or_else(|| parsed.iter().find(|p| is_up(&p.2)))
            .or_else(|| parsed.iter().find(|p| is_up(&p.4)))
            .or_else(|| parsed.first())
            .map(|p| (p.1.clone(), p.3.clone(), p.5.clone(), p.6.clone()))
            .unwrap_or_default();

        let (name, url) = net_meta.get(&network_id).cloned().unwrap_or_default();
        let store = store_re.find(&name).map(|m| m.as_str().to_string())
            .unwrap_or_else(|| name.clone());
        // City = anything after the first hyphen in the network name.
        let city = name.split_once('-').map(|(_, c)| c.trim().to_string())
            .unwrap_or_default();

        results.push(MerakiUplinkRow {
            store,
            city,
            // Primary WAN carries the combined wired verdict (WAN1 OR WAN2 up = online).
            wan1_status: if wired_down { "offline".into() } else { "online".into() },
            // WAN2 is folded into the WAN1 verdict above; not reported separately.
            wan2_status: String::new(),
            cell_status: if cell_down { "offline".into() } else { "online".into() },
            last_update,
            cell:        cell_ip,
            wan1:        wan1_ip,
            wan2:        wan2_ip,
            data_loss:   String::new(),
            unplugged:   String::new(),
            url,
        });
    }

    Ok(results)
}

/// Helper: turn a Coda cell value into a reasonable string
fn value_to_string(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        return s.to_string();
    }
    if let Some(n) = v.as_i64() {
        return n.to_string();
    }
    if let Some(n) = v.as_f64() {
        return n.to_string();
    }
    v.to_string()
}

// Debug command specifically for macOS VNC client detection
#[command]
pub async fn debug_vnc_macos() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        use std::path::Path;

        let mut debug_info = Vec::new();

        debug_info.push("macOS VNC Client Detection Debug:".to_string());
        debug_info.push("".to_string());

        // Check TightVNC installation paths
        let tightvnc_paths = vec![
            "/Applications/TightVNC/TightVNC Viewer.app/Contents/MacOS/TightVNC Viewer",
            "/Applications/TightVNC Viewer.app/Contents/MacOS/TightVNC Viewer",
            "/usr/local/bin/vncviewer",
            "/opt/homebrew/bin/vncviewer",
        ];

        debug_info.push("Checking TightVNC installation paths:".to_string());
        for path in &tightvnc_paths {
            if Path::new(path).exists() {
                debug_info.push(format!("  FOUND: {}", path));
            } else {
                debug_info.push(format!("  Not found: {}", path));
            }
        }

        debug_info.push("".to_string());
        debug_info.push("TightVNC Installation Options:".to_string());
        debug_info.push("  1. Download from: https://www.tightvnc.com/download.php".to_string());
        debug_info.push("  2. Install via Homebrew: brew install tiger-vnc".to_string());
        debug_info.push("  3. Install RealVNC as alternative: brew install --cask vnc-viewer".to_string());

        Ok(debug_info.join("\n"))
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok("This debug command is only available on macOS".to_string())
    }
}

#[tauri::command] // or #[command] depending on your import
pub async fn send_test_page(printer_ip: String) -> Result<String, String> {
    let printer_port = 9100;

    let addr: SocketAddr = format!("{}:{}", printer_ip, printer_port)
        .parse()
        .map_err(|e| format!("Invalid printer address: {}", e))?;

    // Run blocking socket work in a blocking task
    let result = tokio::task::spawn_blocking(move || {
        let timeout = Duration::from_secs(3);

        // Connect with timeout
        let mut stream =
            TcpStream::connect_timeout(&addr, timeout)
                .map_err(|e| format!("Failed to connect to printer: {}", e))?;

        // Optional: set write timeout so writes don't hang forever
        stream
            .set_write_timeout(Some(timeout))
            .map_err(|e| format!("Failed to set write timeout: {}", e))?;

        let test_page: [u8; 28] = [
            0x1B, 0x40, // Initialize printer
            b'T', b'e', b's', b't', b' ', b'P', b'a', b'g', b'e', b'\n',
            b'T', b'e', b's', b't', b' ', b'P', b'r', b'i', b'n', b't', b'!', b'\n',
            0x1D, 0x56, 0x41, 0x10, // Partial cut
        ];

        stream
            .write_all(&test_page)
            .map_err(|e| format!("Failed to send data to printer: {}", e))?;

        Ok::<_, String>("Test page sent successfully".to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))??;

    Ok(result)
}

#[derive(serde::Serialize)]
pub struct ConfigLoadResult {
    pub success: bool,
    pub message: String,
}

#[tauri::command]
pub async fn load_config_from_webhook(
    ahiyakawo_key: String,
    user: String,
) -> ConfigLoadResult {
    // Resolve the key: prefer explicit key, fall back to keyring
    let resolved_key = if !ahiyakawo_key.trim().is_empty() {
        ahiyakawo_key
    } else {
        match get_key_from_keyring(&user) {
            Ok(k) => k,
            Err(e) => {
                return ConfigLoadResult {
                    success: false,
                    message: format!("No key provided and no stored key found: {e}"),
                };
            }
        }
    };
    // Configure with your own automation/webhook endpoint (e.g. via the
    // AHIYAKAWO_WEBHOOK_URL environment variable). Left blank by default.
    let webhook_url = option_env!("AHIYAKAWO_WEBHOOK_URL").unwrap_or("");

    let request_body = WebhookRequest {
        ahiyakawo_key: resolved_key,
        user: user.clone(),
    };

    let client = reqwest::Client::new();

    let response = match client
        .post(webhook_url)
        .json(&request_body)
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(e) => {
            return ConfigLoadResult {
                success: false,
                message: format!("Webhook request failed: {}", e),
            }
        }
    };

    if !response.status().is_success() {
        return ConfigLoadResult {
            success: false,
            message: format!("Webhook returned HTTP {}", response.status()),
        };
    }

    let webhook_response: WebhookResponse = match response.json().await {
        Ok(json) => json,
        Err(e) => {
            return ConfigLoadResult {
                success: false,
                message: format!("Failed to parse webhook JSON: {}", e),
            }
        }
    };

    // Set environment variables
    env::set_var("MERAKI_API_KEY", webhook_response.values.meraki_api_key);
    // Store the alt key if the webhook provided one; clear any stale value otherwise.
    match webhook_response.values.alt_meraki_api_key {
        Some(ref k) if !k.trim().is_empty() => {
            env::set_var("MERAKI_API_KEY_ALT", k);
            println!("Alt Meraki API key loaded — dual-key fetch enabled.");
        }
        _ => {
            env::remove_var("MERAKI_API_KEY_ALT");
        }
    }
    env::set_var("MOMS_URL_PROD", webhook_response.values.moms_url_prod);
    env::set_var("MOMS_URL_BETA", webhook_response.values.moms_url_beta);
    if let Some(ref bo_url) = webhook_response.values.moms_backoffice_url_prod {
        if !bo_url.trim().is_empty() {
            env::set_var("MOMS_BACKOFFICE_URL_PROD", bo_url);
            println!("MOMS_BACKOFFICE_URL_PROD loaded from webhook.");
        }
    }
    env::set_var("POWER_URL", webhook_response.values.power_url);
    env::set_var("ORG_ID", webhook_response.values.org_id);
    env::set_var("CODA_DOC_ID", webhook_response.values.coda_doc_id);
    env::set_var("CODA_TABLE_ID", webhook_response.values.coda_table_id);
    env::set_var("CODA_API_TOKEN", webhook_response.values.coda_api_token);
    // UWU store list Coda table (optional — new keys).
    if let Some(ref v) = webhook_response.values.coda_uwu_doc_id {
        if !v.trim().is_empty() { env::set_var("CODA_UWU_DOC_ID", v); }
    }
    if let Some(ref v) = webhook_response.values.coda_uwu_table_id {
        if !v.trim().is_empty() { env::set_var("CODA_UWU_TABLE_ID", v); }
    }
    if let Some(ref v) = webhook_response.values.coda_uwu_api_token {
        if !v.trim().is_empty() { env::set_var("CODA_UWU_API_TOKEN", v); }
    }
    if let Some(ref v) = webhook_response.values.meraki_doc_id {
        if !v.trim().is_empty() { env::set_var("MERAKI_DOC_ID", v); }
    }
    if let Some(ref v) = webhook_response.values.meraki_table_id {
        if !v.trim().is_empty() { env::set_var("MERAKI_TABLE_ID", v); }
    }
    if let Some(ref v) = webhook_response.values.meraki_coda_api_token {
        if !v.trim().is_empty() { env::set_var("MERAKI_CODA_API_TOKEN", v); }
    }
    if let Some(ref token) = webhook_response.values.github_token {
        if !token.trim().is_empty() {
            env::set_var("GITHUB_TOKEN", token);
            println!("GITHUB_TOKEN loaded from webhook.");
        }
    }
    // Microsoft Graph creds for the Outlook module (optional).
    if let Some(ref v) = webhook_response.values.graph_tenant_id {
        if !v.trim().is_empty() { env::set_var("GRAPH_TENANT_ID", v); }
    }
    if let Some(ref v) = webhook_response.values.graph_client_id {
        if !v.trim().is_empty() { env::set_var("GRAPH_CLIENT_ID", v); }
    }
    if let Some(ref v) = webhook_response.values.graph_client_secret {
        if !v.trim().is_empty() { env::set_var("GRAPH_CLIENT_SECRET", v); }
    }

    println!("Configuration loaded successfully from webhook");

    ConfigLoadResult {
        success: true,
        message: "Configuration loaded successfully".into(),
    }
}

#[tauri::command]
pub async fn find_moms_version() -> Result<String, String> {
    dotenv().ok();

    let url = env::var("MOMS_URL_PROD")
        .map_err(|_| "MOMS_URL_PROD not set — reload config first.".to_string())?;
    let power_url = env::var("POWER_URL")
        .map_err(|_| "POWER_URL not set — reload config first.".to_string())?;

    println!("Fetching PROD MOMS version from: {}", url);

    let browser = Browser::new(
        LaunchOptionsBuilder::default()
            .headless(true)
            .sandbox(false)  // Required for WSL2 (kernel namespace restrictions)
            .build()
            .map_err(|e| format!("Failed to build Chrome launch options: {e}"))?,
    ).map_err(|e| format!("Failed to launch headless Chrome: {e}"))?;

    let tab = browser.new_tab().map_err(|e| format!("Failed to open Chrome tab: {e}"))?;
    tab.navigate_to(&url).map_err(|e| format!("Failed to navigate to MOMS prod URL: {e}"))?;
    tab.wait_until_navigated().map_err(|e| format!("MOMS prod page did not finish loading: {e}"))?;

    let html = tab.get_content().map_err(|e| format!("Failed to get MOMS prod page content: {e}"))?;
    println!("MOMS prod HTML length: {} bytes", html.len());

    let re_version = Regex::new(r"[?&]v=(\d+\.\d+\.\d+\.\d+)").unwrap();

    if let Some(caps) = re_version.captures(&html) {
        let moms_version = caps[1].to_string();
        println!("PROD MOMS version found: {}", moms_version);

        let client = Client::new();
        let data_to_send = PostData {
            version: moms_version.clone(),
            date_updated: "1".to_string(),
            note: "".to_string(),
            match_version: "prod".to_string(),
        };
        let _ = client.post(&power_url).json(&data_to_send).send().await;

        return Ok(moms_version);
    }

    println!("PROD MOMS version regex did not match — check URL or version format");
    Ok("UNKNOWN".to_string())
}

#[tauri::command]
pub async fn find_moms_beta_version() -> Result<String, String> {
    dotenv().ok();

    let url = env::var("MOMS_URL_BETA")
        .map_err(|_| "MOMS_URL_BETA not set — reload config first.".to_string())?;
    let power_url = env::var("POWER_URL")
        .map_err(|_| "POWER_URL not set — reload config first.".to_string())?;

    println!("Fetching BETA MOMS version from: {}", url);

    let browser = Browser::new(
        LaunchOptionsBuilder::default()
            .headless(true)
            .sandbox(false)  // Required for WSL2 (kernel namespace restrictions)
            .build()
            .map_err(|e| format!("Failed to build Chrome launch options: {e}"))?,
    ).map_err(|e| format!("Failed to launch headless Chrome: {e}"))?;

    let tab = browser.new_tab().map_err(|e| format!("Failed to open Chrome tab: {e}"))?;
    tab.navigate_to(&url).map_err(|e| format!("Failed to navigate to MOMS beta URL: {e}"))?;
    tab.wait_until_navigated().map_err(|e| format!("MOMS beta page did not finish loading: {e}"))?;

    let html = tab.get_content().map_err(|e| format!("Failed to get MOMS beta page content: {e}"))?;
    println!("MOMS beta HTML length: {} bytes", html.len());

    let re_version = Regex::new(r"[?&]v=(\d+\.\d+\.\d+\.\d+)").unwrap();

    if let Some(caps) = re_version.captures(&html) {
        let beta_version = caps[1].to_string();
        println!("BETA MOMS version found: {}", beta_version);

        let client = Client::new();
        let data_to_send = PostData {
            version: beta_version.clone(),
            date_updated: "1".to_string(),
            note: "".to_string(),
            match_version: "beta".to_string(),
        };
        let _ = client.post(&power_url).json(&data_to_send).send().await;

        return Ok(beta_version);
    }

    println!("BETA MOMS version regex did not match — check URL or version format");
    Ok("UNKNOWN".to_string())
}


#[tauri::command]
pub async fn get_networks() -> Result<Value, String> {

    dotenv().ok();

    let api_key = env::var("MERAKI_API_KEY")
        .map_err(|_| "MERAKI_API_KEY not found in environment".to_string())?;
    let client = Client::new();

    // 1. Get list of organizations
    let orgs_url = "https://api.meraki.com/api/v1/organizations";

    let orgs_res = client
        .get(orgs_url)
        .header("X-Cisco-Meraki-API-Key", &*api_key)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let orgs_json: Value = orgs_res.json().await.map_err(|e| e.to_string())?;

    // Pick the first org (or handle multiple)
    let org_id = orgs_json[0]["id"]
        .as_str()
        .ok_or("No organization ID found")?;

    // 2. Request all networks for that org
    let networks_url = format!("https://api.meraki.com/api/v1/organizations/{}/networks", org_id);

    let nets_res = client
        .get(&networks_url)
        .header("X-Cisco-Meraki-API-Key", &*api_key)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let networks_json: Value = nets_res.json().await.map_err(|e| e.to_string())?;
    // println!("Made it here");

    Ok(networks_json)
}

// ── New data structures for parallel fetching ────────────────────────────────

/// One Oms-matching network with all fields extracted from the regex.
#[derive(Clone)]
struct OmsNet {
    name: String,
    network_id: String,
    current_store: String,
    old_store: Option<String>,
    store_name: String,
    dashboard_url: String,
}

/// A device returned by the org-level `/organizations/{org}/devices` endpoint.
#[derive(Clone)]
struct OrgDevice {
    model: String,
    mac: String,
    serial: String,
    network_id: String,
    online: Option<bool>, // filled in from the statuses endpoint
}

/// Fixed-IP device entry extracted from VLAN fixedIpAssignments.
#[derive(Clone)]
struct FixedDevice {
    mac: String,
    name: String,
    ip: String,
}

/// All VLAN data we care about for a single network (owned, move-safe).
struct VlanData {
    vlan30_subnet: String,
    vlan50_subnet: String,
    vlan30_devices: Vec<FixedDevice>,
    vlan50_devices: Vec<FixedDevice>,
}

/// One Intune-matching network.
#[derive(Clone)]
struct IntuneNet {
    name: String,
    network_id: String,
    network_number: String,
    location: String,
    dashboard_url: String,
}

// ─────────────────────────────────────────────────────────────────────────────

// ── Org-level bulk helpers (Option 3) ────────────────────────────────────────

/// Fetch all networks for the org in one call.
async fn fetch_networks_raw(
    client: &Client,
    api_key: &str,
    org_id: &str,
) -> Result<Value, String> {
    let url = format!(
        "https://api.meraki.com/api/v1/organizations/{}/networks",
        org_id
    );
    client
        .get(&url)
        .header("X-Cisco-Meraki-API-Key", api_key)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())
}

/// Fetch every device in the org in one call.
async fn fetch_org_devices(
    client: &Client,
    api_key: &str,
    org_id: &str,
) -> Result<Vec<OrgDevice>, String> {
    let url = format!(
        "https://api.meraki.com/api/v1/organizations/{}/devices",
        org_id
    );
    let json: Value = client
        .get(&url)
        .header("X-Cisco-Meraki-API-Key", api_key)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let mut devices = Vec::new();
    if let Some(arr) = json.as_array() {
        for dev in arr {
            let mac        = dev["mac"].as_str().unwrap_or("").to_string();
            let network_id = dev["networkId"].as_str().unwrap_or("").to_string();
            if mac.is_empty() || network_id.is_empty() { continue; }
            devices.push(OrgDevice {
                model:      dev["model"].as_str().unwrap_or("").to_string(),
                mac,
                serial:     dev["serial"].as_str().unwrap_or("").to_string(),
                network_id,
                online:     None,
            });
        }
    }
    Ok(devices)
}

/// Fetch online/offline status for every device in the org.
/// Returns `serial → is_online`.
async fn fetch_org_device_statuses(
    client: &Client,
    api_key: &str,
    org_id: &str,
) -> Result<HashMap<String, bool>, String> {
    let url = format!(
        "https://api.meraki.com/api/v1/organizations/{}/devices/statuses",
        org_id
    );
    let json: Value = client
        .get(&url)
        .header("X-Cisco-Meraki-API-Key", api_key)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let mut map = HashMap::new();
    if let Some(arr) = json.as_array() {
        for dev in arr {
            if let (Some(serial), Some(status)) =
                (dev["serial"].as_str(), dev["status"].as_str())
            {
                map.insert(serial.to_string(), status.eq_ignore_ascii_case("online"));
            }
        }
    }
    Ok(map)
}

/// Merge device list with status map and group by network_id.
fn build_device_map(
    mut devices: Vec<OrgDevice>,
    status_map: &HashMap<String, bool>,
) -> HashMap<String, Vec<OrgDevice>> {
    for dev in &mut devices {
        dev.online = status_map.get(&dev.serial).copied();
    }
    let mut map: HashMap<String, Vec<OrgDevice>> = HashMap::new();
    for dev in devices {
        map.entry(dev.network_id.clone()).or_default().push(dev);
    }
    map
}

// ─────────────────────────────────────────────────────────────────────────────

fn build_network_base_url(api_url: &str) -> Option<String> {
    // Example:
    // api_url:
    //   https://n253.dashboard.meraki.com/Oms3975_8254-/n/vhH-rb9d/manage/clients
    // output:
    //   https://n253.dashboard.meraki.com/Oms3975_8254-/n/vhH-rb9d

    let manage_split: Vec<&str> = api_url.split("/manage/").collect();
    if manage_split.is_empty() {
        return None;
    }

    let base = manage_split[0].trim_end_matches('/'); // strip trailing slash just in case
    Some(base.to_string())
}

/// Make a Meraki API GET with automatic retry on HTTP 429 (rate limit).
/// Respects the `Retry-After` response header when present; otherwise uses
/// exponential backoff: 1 s, 2 s, 4 s, 8 s …  Up to `max_retries` attempts.
async fn meraki_get_with_retry(
    client: &Client,
    api_key: &str,
    url: &str,
    max_retries: u32,
) -> Result<reqwest::Response, String> {
    let mut attempt = 0u32;
    loop {
        let resp = client
            .get(url)
            .header("X-Cisco-Meraki-API-Key", api_key)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        let code = resp.status().as_u16();
        let is_5xx = (500..=599).contains(&code);
        if code != 429 && !is_5xx {
            return Ok(resp);
        }

        if attempt >= max_retries {
            if code == 429 {
                return Err(format!(
                    "Meraki rate limit (429) after {} retries for {}. Try again later.",
                    max_retries, url
                ));
            }
            // Let the caller surface the 5xx (it may choose to tolerate it).
            return Ok(resp);
        }

        // 429: honour Retry-After. 5xx: exponential back-off.
        let wait_secs = if code == 429 {
            resp.headers()
                .get("Retry-After")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or_else(|| 1u64 << attempt)
        } else {
            1u64 << attempt // 1 s, 2 s, 4 s …
        };

        println!(
            "Meraki {} — waiting {}s before retry {}/{} for {} …",
            code, wait_secs, attempt + 1, max_retries, url
        );
        sleep(Duration::from_secs(wait_secs)).await;
        attempt += 1;
    }
}

/// GET a paginated Meraki org endpoint, following `Link: <...>; rel=next`
/// headers, concatenating every page's JSON array into one Vec. 429-aware via
/// `meraki_get_with_retry`.
async fn meraki_get_all_pages(
    client: &Client,
    api_key: &str,
    first_url: &str,
) -> Result<Vec<Value>, String> {
    let mut out: Vec<Value> = Vec::new();
    let mut next: Option<String> = Some(first_url.to_string());
    let mut guard = 0u32;

    while let Some(url) = next.take() {
        guard += 1;
        if guard > 50 { break; } // safety cap

        let resp = meraki_get_with_retry(client, api_key, &url, 4).await?;
        if !resp.status().is_success() {
            let code = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("Meraki HTTP {code}: {body}"));
        }

        // Read the next-page link before consuming the body.
        next = resp.headers().get("Link")
            .and_then(|v| v.to_str().ok())
            .and_then(parse_link_next);

        let page: Value = resp.json().await.map_err(|e| e.to_string())?;
        if let Some(arr) = page.as_array() {
            out.extend(arr.iter().cloned());
        }
    }

    Ok(out)
}

/// Extract the URL whose rel is "next" from an HTTP `Link` header.
fn parse_link_next(header: &str) -> Option<String> {
    for part in header.split(',') {
        if part.contains("rel=next") || part.contains("rel=\"next\"") {
            if let (Some(a), Some(b)) = (part.find('<'), part.find('>')) {
                if b > a { return Some(part[a + 1..b].to_string()); }
            }
        }
    }
    None
}

async fn get_clients_by_mac(
    client: &Client,
    api_key: &str,
    network_id: &str,
) -> Result<HashMap<String, String>, String> {
    let url = format!(
        "https://api.meraki.com/api/v1/networks/{}/clients?timespan=2592000&perPage=5000",
        network_id
    );

    let resp = meraki_get_with_retry(client, api_key, &url, 4).await?;
    if !resp.status().is_success() {
        return Ok(HashMap::new());
    }

    let clients: Value = resp.json().await.map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    if let Some(arr) = clients.as_array() {
        for c in arr.iter() {
            if let (Some(mac), Some(id)) = (c["mac"].as_str(), c["id"].as_str()) {
                map.insert(mac.to_lowercase(), id.to_string());
            }
        }
    }
    Ok(map)
}

// ── Duplicate device detection ────────────────────────────────────────────────

/// Scan a built `devices_array` for entries sharing the same `device_name`.
/// Returns a Vec of groups; each group has a `name` and a `candidates` array
/// so the frontend can present a reconciliation modal.
fn detect_duplicate_devices(devices: &[Value]) -> Vec<Value> {
    let mut name_to_indices: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, dev) in devices.iter().enumerate() {
        if let Some(name) = dev["device_name"].as_str() {
            name_to_indices.entry(name.to_string()).or_default().push(i);
        }
    }
    let mut groups: Vec<Value> = name_to_indices
        .into_iter()
        .filter(|(_, idxs)| idxs.len() > 1)
        .map(|(name, idxs)| {
            let candidates: Vec<Value> = idxs.iter().map(|&i| json!({
                "client_ip": devices[i]["client_ip"],
                "mac":       devices[i]["mac"],
                "vlan":      devices[i]["vlan"],
                "client_id": devices[i]["client_id"],
            })).collect();
            json!({ "name": name, "candidates": candidates })
        })
        .collect();
    // Stable order: sort by device name
    groups.sort_by(|a, b| {
        a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or(""))
    });
    groups
}

// ── VLAN helper (Option 2) ────────────────────────────────────────────────────

/// Fetch appliance VLANs for a network and return fully-owned data.
/// Returns an empty `VlanData` on any non-2xx or parse error so callers
/// can continue without unwrapping.
async fn fetch_vlans_for_network(
    client: &Client,
    api_key: &str,
    network_id: &str,
) -> Result<VlanData, String> {
    let url = format!(
        "https://api.meraki.com/api/v1/networks/{}/appliance/vlans",
        network_id
    );

    // Use retry helper — 429s will be retried with back-off; other non-2xx are
    // handled below so networks without an appliance feature stay silent.
    let resp = meraki_get_with_retry(client, api_key, &url, 4).await?;

    let mut vlan_data = VlanData {
        vlan30_subnet: String::new(),
        vlan50_subnet: String::new(),
        vlan30_devices: Vec::new(),
        vlan50_devices: Vec::new(),
    };

    let status = resp.status();
    if !status.is_success() {
        // Non-2xx other than 429 (e.g. 400 — no appliance feature): return empty silently.
        println!(
            "VLAN API returned {} for network {} — no appliance or VLAN feature enabled",
            status.as_u16(), network_id
        );
        return Ok(vlan_data);
    }

    let json: Value = resp.json().await.map_err(|e| e.to_string())?;

    if let Some(arr) = json.as_array() {
        for v in arr {
            let vlan_id = v["id"].as_i64().unwrap_or(-1);
            let subnet = v["vpnNatSubnet"]
                .as_str()
                .unwrap_or("")
                .split('/')
                .next()
                .unwrap_or("")
                .to_string();

            let target_devices = match vlan_id {
                30 => {
                    vlan_data.vlan30_subnet = subnet;
                    &mut vlan_data.vlan30_devices
                }
                50 => {
                    vlan_data.vlan50_subnet = subnet;
                    &mut vlan_data.vlan50_devices
                }
                _ => continue,
            };

            if let Some(fixed_map) = v["fixedIpAssignments"].as_object() {
                for (mac, device) in fixed_map {
                    target_devices.push(FixedDevice {
                        mac:  mac.to_ascii_lowercase(),
                        name: device["name"].as_str().unwrap_or("").to_string(),
                        ip:   device["ip"].as_str().unwrap_or("").to_string(),
                    });
                }
            }
        }
    }

    Ok(vlan_data)
}

// ─────────────────────────────────────────────────────────────────────────────

/// Fetch all clients for an Intune network and return only Windows devices
/// (filtered by `os` field containing "windows", case-insensitive).
/// Returns `[{ description, ip, mac }, ...]` sorted by description.
async fn fetch_windows_clients_for_network(
    client: &Client,
    api_key: &str,
    network_id: &str,
) -> Result<Vec<Value>, String> {
    let url = format!(
        "https://api.meraki.com/api/v1/networks/{}/clients?timespan=2592000&perPage=5000",
        network_id
    );
    let resp = meraki_get_with_retry(client, api_key, &url, 4).await?;
    if !resp.status().is_success() {
        return Ok(Vec::new());
    }
    let json: Value = resp.json().await.map_err(|e| e.to_string())?;
    let mut result: Vec<Value> = Vec::new();
    if let Some(arr) = json.as_array() {
        for c in arr {
            let os = c["os"].as_str().unwrap_or("").to_lowercase();
            if !os.contains("windows") { continue; }
            let ip = c["ip"].as_str().unwrap_or("").to_string();
            if ip.is_empty() { continue; }
            result.push(json!({
                "description": c["description"].as_str().unwrap_or(""),
                "ip":          ip,
                "mac":         c["mac"].as_str().unwrap_or(""),
                "client_id":   c["id"].as_str().unwrap_or(""),
            }));
        }
    }
    result.sort_by(|a, b| {
        a["description"].as_str().unwrap_or("").cmp(b["description"].as_str().unwrap_or(""))
    });
    Ok(result)
}

// ── Corporate office networks (Ultimate VNC → Corporate tab) ──────────────────
// Matched by EXACT Meraki network name (case-insensitive). Update to the real
// names/IDs from the org.
const CORPORATE_NETWORKS: &[&str] = &[
    "Brentwood Office",
    "Glenview Office",
    "Springfield Office",
];
// Fallback match by Meraki network id (survives a dashboard rename).
const CORPORATE_NETWORK_IDS: &[&str] = &[
    "4Jh1eb9d", // Springfield Office
    "DD6Xdc9d", // Brentwood Office
    "OXpPZa9d", // Glenview Office
];

/// Best-effort OS/type classification from a Meraki client record. The raw `os`
/// field is null for most clients, so we also lean on `deviceTypePrediction`
/// and `manufacturer`. Returns (os_tag, is_computer) where os_tag is
/// "windows" | "mac" | "other".
fn classify_client(c: &Value) -> (&'static str, bool) {
    let os   = c["os"].as_str().unwrap_or("").to_lowercase();
    let pred = c["deviceTypePrediction"].as_str().unwrap_or("").to_lowercase();
    let mfg  = c["manufacturer"].as_str().unwrap_or("").to_lowercase();
    let hay  = format!("{os} {pred}");

    if hay.contains("windows") { return ("windows", true); }
    if hay.contains("mac") || hay.contains("os x") || hay.contains("macbook") || hay.contains("imac") {
        return ("mac", true);
    }
    // Handheld Apple gear is not a VNC target.
    let is_handheld = pred.contains("iphone") || pred.contains("ipad")
        || pred.contains("phone") || pred.contains("tablet") || pred.contains("watch");
    if mfg.contains("apple") && !is_handheld { return ("mac", true); }

    // deviceTypePrediction of a computer without an OS string.
    if (pred.contains("computer") || pred.contains("desktop") || pred.contains("laptop") || pred.contains("pc"))
        && !is_handheld {
        return ("windows", true);
    }
    // Common PC OEMs — assume Windows workstation.
    let pc_makers = ["dell", "hewlett", "lenovo", "microsoft", "asus", "acer", "msi", "gigabyte", "razer"];
    if pc_makers.iter().any(|m| mfg.contains(m)) { return ("windows", true); }

    ("other", false)
}

/// Turn a raw Meraki client record into a UI device object (classified + named).
fn client_to_device(c: &Value) -> Value {
    let (os_tag, is_computer) = classify_client(c);
    let mac = c["mac"].as_str().unwrap_or("").to_string();
    // The list endpoint often has a blank description; fall back to the
    // hostname fields before giving up to the raw MAC.
    let name = ["description", "dhcpHostname", "mdnsName"].iter()
        .filter_map(|k| c[*k].as_str().map(str::trim).filter(|s| !s.is_empty()))
        .next()
        .map(String::from)
        .unwrap_or_else(|| mac.clone());
    let status = c["status"].as_str().unwrap_or("");
    json!({
        "description":  name,
        "ip":           c["ip"].as_str().unwrap_or(""),
        "mac":          mac,
        "os":           os_tag,
        "is_computer":  is_computer,
        "manufacturer": c["manufacturer"].as_str().unwrap_or(""),
        "conn":         c["recentDeviceConnection"].as_str().unwrap_or(""),
        "online":       status.eq_ignore_ascii_case("online"),
        "last_seen":    c["lastSeen"].as_str().unwrap_or(""),
        "client_id":    c["id"].as_str().unwrap_or(""),
    })
}

/// Paginate one network's clients, emitting a `corp-devices` event for every
/// page as it arrives so the UI populates live instead of waiting for the whole
/// fetch. Returns the total raw client count.
async fn stream_corp_network(
    app: &AppHandle,
    client: &Client,
    api_key: &str,
    name: &str,
    network_id: &str,
    timespan: u64,
) -> Result<usize, String> {
    // Small pages keep each request fast and dodge Meraki's 504 on big networks.
    let mut next = Some(format!(
        "https://api.meraki.com/api/v1/networks/{}/clients?timespan={}&perPage=100",
        network_id, timespan
    ));
    let mut raw = 0usize;
    let mut guard = 0u32;

    while let Some(url) = next.take() {
        guard += 1;
        if guard > 500 { break; }

        let resp = meraki_get_with_retry(client, api_key, &url, 4).await?;
        if !resp.status().is_success() {
            let code = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("Meraki HTTP {code}: {}", body.chars().take(120).collect::<String>()));
        }

        next = resp.headers().get("Link")
            .and_then(|v| v.to_str().ok())
            .and_then(parse_link_next);

        let page: Value = resp.json().await.map_err(|e| e.to_string())?;
        if let Some(arr) = page.as_array() {
            raw += arr.len();
            let devices: Vec<Value> = arr.iter().map(client_to_device).collect();
            let _ = app.emit("corp-devices", json!({
                "network": name, "network_id": network_id, "devices": devices,
            }));
        }
    }
    Ok(raw)
}

/// Stream corporate-office clients into the UI via `corp-devices` /
/// `corp-network-done` events. Networks are fetched concurrently; each page is
/// emitted as it lands. `only` narrows to specific networks; `timespan` (secs,
/// default 1 day) trades history depth for speed.
#[tauri::command]
pub async fn get_corporate_clients(
    app: AppHandle,
    only: Option<Vec<String>>,
    timespan: Option<u64>,
) -> Result<Value, String> {
    dotenv().ok();
    let api_key = env::var("MERAKI_API_KEY")
        .map_err(|_| "MERAKI_API_KEY not set — reload config from webhook.".to_string())?;
    let client = Client::new();
    let timespan = timespan.unwrap_or(86_400); // 1 day

    let org_id = match env::var("ORG_ID") {
        Ok(o) if !o.trim().is_empty() => o,
        _ => {
            let resp = meraki_get_with_retry(&client, &api_key,
                "https://api.meraki.com/api/v1/organizations", 4).await?;
            let orgs: Value = resp.json().await.map_err(|e| e.to_string())?;
            orgs.as_array().and_then(|a| a.first())
                .and_then(|o| o["id"].as_str()).map(String::from)
                .ok_or("No organizations found for this API key")?
        }
    };

    let networks = meraki_get_all_pages(&client, &api_key,
        &format!("https://api.meraki.com/api/v1/organizations/{org_id}/networks?perPage=1000")).await?;

    let mut targets: Vec<(String, String)> = networks.iter().filter_map(|n| {
        let name = n["name"].as_str()?.to_string();
        let id = n["id"].as_str()?.to_string();
        let by_name = CORPORATE_NETWORKS.iter().any(|c| c.eq_ignore_ascii_case(name.trim()));
        let by_id = CORPORATE_NETWORK_IDS.iter().any(|c| id.ends_with(*c) || id == *c);
        if by_name || by_id { Some((name, id)) } else { None }
    }).collect();

    // Optional narrowing to specific networks (by name or id) for on-demand loads.
    if let Some(only) = &only {
        targets.retain(|(name, id)|
            only.iter().any(|o| o.eq_ignore_ascii_case(name.trim()) || id.ends_with(o.as_str()) || id == o));
    }

    // Stream every requested network concurrently.
    let mut handles = Vec::new();
    for (name, id) in targets {
        let app = app.clone();
        let client = client.clone();
        let api_key = api_key.clone();
        handles.push(tokio::spawn(async move {
            let done = match stream_corp_network(&app, &client, &api_key, &name, &id, timespan).await {
                Ok(raw) => {
                    println!("[corp] {name} ({id}) — {raw} clients");
                    json!({ "network": name, "network_id": id, "raw": raw, "error": Value::Null })
                }
                Err(e) => {
                    println!("[corp] {name} ({id}) — ERROR: {e}");
                    json!({ "network": name, "network_id": id, "raw": 0, "error": e })
                }
            };
            let _ = app.emit("corp-network-done", done);
        }));
    }
    for h in handles { let _ = h.await; }

    Ok(json!({ "ok": true }))
}

// ─────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_oms_clients(
    app_handle: AppHandle,
    http_client: tauri::State<'_, reqwest::Client>,
) -> Result<Value, String> {
    dotenv().ok();

    let api_key = Arc::new({
        let v = env::var("MERAKI_API_KEY").unwrap_or_default();
        if v.trim().is_empty() {
            return Err(
                "Configuration not loaded — enter your Ahiyakawo API key and click \
                 'Load Config' before fetching stores.".to_string()
            );
        }
        v
    });
    // Optional second key — splits load evenly when present.
    let alt_api_key: Option<Arc<String>> = env::var("MERAKI_API_KEY_ALT")
        .ok()
        .filter(|k| !k.trim().is_empty())
        .map(Arc::new);

    if alt_api_key.is_some() {
        println!("Dual-key mode: store tasks split across primary and alt Meraki API keys.");
    }

    let org_id = Arc::new({
        let v = env::var("ORG_ID").unwrap_or_default();
        if v.trim().is_empty() {
            return Err(
                "ORG_ID is missing — the webhook response did not include an org ID. \
                 Try reloading your configuration.".to_string()
            );
        }
        v
    });
    let client = Arc::new(http_client.inner().clone());

    // ── Step 1: Fetch networks, org devices, and statuses concurrently (Opt 3) ──
    let (networks_json, org_devices, status_map) = tokio::try_join!(
        fetch_networks_raw(&client, &api_key, &org_id),
        fetch_org_devices(&client, &api_key, &org_id),
        fetch_org_device_statuses(&client, &api_key, &org_id),
    )?;
    let device_map = Arc::new(build_device_map(org_devices, &status_map));

    // ── Step 2: Filter networks for Oms AND Intune (one pass each, shared array) ──
    let oms_re = Regex::new(
        r"(?i)^oms\s*(?P<current>\d{3,5})\s*(?:_\s*(?P<old>\d{3,5}))?\s*(?:-\s*)?(?P<store>.+)$"
    ).unwrap();
    let intune_re = Regex::new(
        r"(?i)intune\s*(?P<number>\d{4})\s*-\s*(?P<location>.+)$"
    ).unwrap();

    let networks_array: Vec<Value> = networks_json.as_array().cloned().unwrap_or_default();

    let oms_networks: Vec<OmsNet> = networks_array
        .iter()
        .filter_map(|net| {
            let name = net["name"].as_str().unwrap_or("").to_string();
            let name_clone = name.clone();
            let caps = oms_re.captures(&name_clone)?;
            Some(OmsNet {
                name,
                network_id:    net["id"].as_str().unwrap_or("").to_string(),
                current_store: caps.name("current").unwrap().as_str().to_string(),
                old_store:     caps.name("old").map(|m| m.as_str().to_string()),
                store_name:    caps.name("store").unwrap().as_str().to_string(),
                dashboard_url: net["url"].as_str().unwrap_or("").to_string(),
            })
        })
        .collect();

    let intune_networks: Vec<IntuneNet> = networks_array
        .iter()
        .filter_map(|net| {
            let name = net["name"].as_str().unwrap_or("").to_string();
            let name_clone = name.clone();
            let caps = intune_re.captures(&name_clone)?;
            Some(IntuneNet {
                name,
                network_id:     net["id"].as_str().unwrap_or("").to_string(),
                network_number: caps.name("number").unwrap().as_str().to_string(),
                location:       caps.name("location").unwrap().as_str().trim().to_string(),
                dashboard_url:  net["url"].as_str().unwrap_or("").to_string(),
            })
        })
        .collect();

    println!(
        "Meraki filter: {} Oms network(s), {} Intune network(s)",
        oms_networks.len(), intune_networks.len()
    );

    // ── Step 3: Spawn per-network tasks for Oms and Intune concurrently ──────
    // Oms tasks: each acquires a permit, fetches VLANs + clients (2 calls).
    // Intune tasks: each acquires a permit, fetches clients filtered to Windows (1 call).
    // Both task sets run at the same time via tokio::join!, sharing the 3 org-level
    // calls already done above. Each task set has independent semaphores so their
    // rate buckets stay separate.
    let sem_a = Arc::new(Semaphore::new(2));  // Oms primary key
    let sem_b = Arc::new(Semaphore::new(2));  // Oms alt key (only used when present)
    let intune_sem_a = Arc::new(Semaphore::new(2)); // Intune primary key
    let intune_sem_b = Arc::new(Semaphore::new(2)); // Intune alt key

    let has_alt = alt_api_key.is_some();

    let oms_tasks: Vec<_> = oms_networks
        .into_iter()
        .enumerate()
        .map(|(idx, oms_net)| {
            let client     = client.clone();
            let app_handle = app_handle.clone();
            let device_map = device_map.clone();

            // Alternate between primary and alt key by task index.
            let (task_key, task_sem) = if has_alt && idx % 2 == 1 {
                (alt_api_key.as_ref().unwrap().clone(), sem_b.clone())
            } else {
                (api_key.clone(), sem_a.clone())
            };

            tokio::spawn(async move {
                let _permit = task_sem.acquire().await.map_err(|e| e.to_string())?;

                // Small stagger to smooth out bursts when permits free up together.
                sleep(Duration::from_millis(150)).await;

                // Sequential calls per task — vlans first, clients second.
                let vlan_data = fetch_vlans_for_network(&client, &task_key, &oms_net.network_id).await?;
                sleep(Duration::from_millis(200)).await;
                let clients_by_mac = get_clients_by_mac(&client, &task_key, &oms_net.network_id).await?;

                let build_vpn_ip = |subnet: &str, ip: &str| -> String {
                    if subnet.is_empty() || ip.is_empty() { return ip.to_string(); }
                    let sp:  Vec<&str> = subnet.split('.').collect();
                    let ipv: Vec<&str> = ip.split('.').collect();
                    if sp.len() == 4 && ipv.len() == 4 {
                        format!("{}.{}.{}.{}", sp[0], sp[1], sp[2], ipv[3])
                    } else { ip.to_string() }
                };

                let dev_num_re = Regex::new(r"(\d+)").unwrap();
                let mut devices_array: Vec<Value> = Vec::new();

                for fd in &vlan_data.vlan30_devices {
                    let lc = fd.name.to_lowercase();
                    if !lc.contains("station") && !lc.contains("pos") { continue; }
                    let num = dev_num_re.captures(&fd.name)
                        .and_then(|c| c.get(1)).map(|m| m.as_str()).unwrap_or("0");
                    devices_array.push(json!({
                        "device_name": format!("Station {}", num),
                        "vlan": 30,
                        "client_ip": build_vpn_ip(&vlan_data.vlan30_subnet, &fd.ip),
                        "mac": fd.mac,
                        "client_id": clients_by_mac.get(&fd.mac).cloned()
                    }));
                }

                for fd in &vlan_data.vlan50_devices {
                    devices_array.push(json!({
                        "device_name": "Admin",
                        "vlan": 50,
                        "client_ip": build_vpn_ip(&vlan_data.vlan50_subnet, &fd.ip),
                        "mac": fd.mac,
                        "client_id": clients_by_mac.get(&fd.mac).cloned()
                    }));
                }

                let empty = Vec::new();
                let net_devs = device_map.get(&oms_net.network_id).unwrap_or(&empty);
                let mut fw_url: Option<String> = None;
                let mut fw_on:  Option<bool>   = None;
                let mut sw_url: Option<String> = None;
                let mut sw_on:  Option<bool>   = None;

                for d in net_devs {
                    if fw_url.is_none() && (d.model.starts_with("MX") || d.model.starts_with("Z")) {
                        fw_url = Some(format!("https://api.meraki.com/manage/dashboard/show?mac={}", d.mac));
                        fw_on  = d.online;
                    }
                    if sw_url.is_none() && d.model.starts_with("MS") {
                        sw_url = Some(format!("https://api.meraki.com/manage/dashboard/show?mac={}", d.mac));
                        sw_on  = d.online;
                    }
                    if fw_url.is_some() && sw_url.is_some() { break; }
                }

                let device_count = devices_array.len();
                let duplicate_devices = detect_duplicate_devices(&devices_array);
                if !duplicate_devices.is_empty() {
                    println!(
                        "Store {} — {} duplicate device group(s) detected",
                        oms_net.current_store, duplicate_devices.len()
                    );
                }
                let entry = json!({
                    "network_id":             oms_net.network_id,
                    "network_name":           oms_net.name,
                    "store_number":           oms_net.current_store,
                    "old_store_number":       oms_net.old_store,
                    "store_name":             oms_net.store_name,
                    "network_base_url":       build_network_base_url(&oms_net.dashboard_url),
                    "firewall_dashboard_url": fw_url,
                    "firewall_online":        fw_on,
                    "switch_dashboard_url":   sw_url,
                    "switch_online":          sw_on,
                    "devices":                devices_array,
                    "duplicate_devices":      duplicate_devices,
                });

                println!(
                    "Store {} ({}) — {} device(s) found",
                    oms_net.current_store, oms_net.store_name, device_count
                );

                let _ = app_handle.emit("oms-network-ready", entry.clone());
                Ok::<Value, String>(entry)
            })
        })
        .collect();

    let intune_tasks: Vec<_> = intune_networks
        .into_iter()
        .enumerate()
        .map(|(idx, intune_net)| {
            let client     = client.clone();
            let app_handle = app_handle.clone();
            let device_map = device_map.clone();

            let (task_key, task_sem) = if has_alt && idx % 2 == 1 {
                (alt_api_key.as_ref().unwrap().clone(), intune_sem_b.clone())
            } else {
                (api_key.clone(), intune_sem_a.clone())
            };

            tokio::spawn(async move {
                let _permit = task_sem.acquire().await.map_err(|e| e.to_string())?;
                sleep(Duration::from_millis(150)).await;

                let devices = fetch_windows_clients_for_network(
                    &client, &task_key, &intune_net.network_id,
                ).await?;
                let device_count = devices.len();

                // Firewall / switch from org device map (same as Oms side).
                let empty = Vec::new();
                let net_devs = device_map.get(&intune_net.network_id).unwrap_or(&empty);
                let mut fw_url: Option<String> = None;
                let mut fw_on:  Option<bool>   = None;
                let mut sw_url: Option<String> = None;
                let mut sw_on:  Option<bool>   = None;
                for d in net_devs {
                    if fw_url.is_none() && (d.model.starts_with("MX") || d.model.starts_with("Z")) {
                        fw_url = Some(format!("https://api.meraki.com/manage/dashboard/show?mac={}", d.mac));
                        fw_on  = d.online;
                    }
                    if sw_url.is_none() && d.model.starts_with("MS") {
                        sw_url = Some(format!("https://api.meraki.com/manage/dashboard/show?mac={}", d.mac));
                        sw_on  = d.online;
                    }
                    if fw_url.is_some() && sw_url.is_some() { break; }
                }

                let entry = json!({
                    "network_id":             intune_net.network_id,
                    "network_name":           intune_net.name,
                    "network_number":         intune_net.network_number,
                    "location":               intune_net.location,
                    "network_base_url":       build_network_base_url(&intune_net.dashboard_url),
                    "firewall_dashboard_url": fw_url,
                    "firewall_online":        fw_on,
                    "switch_dashboard_url":   sw_url,
                    "switch_online":          sw_on,
                    "devices":                devices,
                });

                println!(
                    "Intune {} ({}) — {} Windows device(s) found",
                    intune_net.network_number, intune_net.location, device_count
                );

                let _ = app_handle.emit("intune-network-ready", entry.clone());
                Ok::<Value, String>(entry)
            })
        })
        .collect();

    // ── Step 4: Run Oms and Intune tasks concurrently ─────────────────────
    // Each async block emits its own "complete" event as soon as its task set
    // finishes, so the respective UI loading indicators clear independently.
    let app_handle_intune = app_handle.clone();
    let (oms_raw, intune_raw) = tokio::join!(
        async {
            let res = join_all(oms_tasks).await;
            let newly = res.iter().filter(|r| matches!(r, Ok(Ok(_)))).count();
            let _ = app_handle.emit("oms-fetch-complete", json!({ "newly_fetched": newly }));
            res
        },
        async {
            let res = join_all(intune_tasks).await;
            let newly = res.iter().filter(|r| matches!(r, Ok(Ok(_)))).count();
            let _ = app_handle_intune.emit("intune-fetch-complete", json!({ "newly_fetched": newly }));
            res
        }
    );

    let results: Vec<Value> = oms_raw
        .into_iter()
        .filter_map(|res| match res {
            Ok(Ok(v))  => Some(v),
            Ok(Err(e)) => { println!("Oms task error: {}", e); None }
            Err(e)     => { println!("Oms join error: {}",  e); None }
        })
        .collect();

    let intune_results: Vec<Value> = intune_raw
        .into_iter()
        .filter_map(|res| match res {
            Ok(Ok(v))  => Some(v),
            Ok(Err(e)) => { println!("Intune task error: {}", e); None }
            Err(e)     => { println!("Intune join error: {}",  e); None }
        })
        .collect();

    // ── Step 5: Merge with existing caches and persist ───────────────────────
    let app_dir = app_handle.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {e}"))?;
    fs::create_dir_all(&app_dir)
        .map_err(|e| format!("Failed to create app data dir: {e}"))?;

    // ── Oms cache ──────────────────────────────────────────────────────────
    let oms_frontend_path = app_dir.join("oms_clients_frontend.json");
    let oms_live_path     = app_dir.join("oms_clients_live.json");

    let mut merged_map: HashMap<String, Value> = fs::read_to_string(&oms_frontend_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<Value>>(&s).ok())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| {
            let key = v["store_number"].as_str()?.to_string();
            Some((key, v))
        })
        .collect();

    for r in &results {
        if let Some(sn) = r["store_number"].as_str() {
            merged_map.insert(sn.to_string(), r.clone());
        }
    }

    let merged: Vec<Value> = merged_map.into_values().collect();
    let json_results = json!(merged);
    let json_str = serde_json::to_string_pretty(&json_results)
        .map_err(|e| format!("Failed to serialize oms_clients JSON: {e}"))?;

    fs::write(&oms_live_path, &json_str)
        .map_err(|e| format!("Failed to write oms_clients_live.json: {e}"))?;
    fs::write(&oms_frontend_path, &json_str)
        .map_err(|e| format!("Failed to write oms_clients_frontend.json: {e}"))?;

    println!(
        "Oms cache: {} store(s) total ({} newly fetched).",
        merged.len(), results.len()
    );

    // ── Intune cache ──────────────────────────────────────────────────────────
    let intune_frontend_path = app_dir.join("intune_clients_frontend.json");
    let intune_live_path     = app_dir.join("intune_clients_live.json");

    let mut intune_map: HashMap<String, Value> = fs::read_to_string(&intune_frontend_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<Value>>(&s).ok())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| {
            let key = v["network_number"].as_str()?.to_string();
            Some((key, v))
        })
        .collect();

    for r in &intune_results {
        if let Some(nn) = r["network_number"].as_str() {
            intune_map.insert(nn.to_string(), r.clone());
        }
    }

    let intune_merged: Vec<Value> = intune_map.into_values().collect();
    let intune_json_str = serde_json::to_string_pretty(&json!(intune_merged))
        .map_err(|e| format!("Failed to serialize intune_clients JSON: {e}"))?;

    fs::write(&intune_live_path, &intune_json_str)
        .map_err(|e| format!("Failed to write intune_clients_live.json: {e}"))?;
    fs::write(&intune_frontend_path, &intune_json_str)
        .map_err(|e| format!("Failed to write intune_clients_frontend.json: {e}"))?;

    println!(
        "Intune cache: {} network(s) total ({} newly fetched).",
        intune_merged.len(), intune_results.len()
    );

    Ok(json_results)
}

#[tauri::command]
pub async fn get_oms_clients_cache(app_handle: AppHandle) -> Result<Value, String> {
    let app_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {e}"))?;

    let frontend_path = app_dir.join("oms_clients_frontend.json");

    let contents = fs::read_to_string(&frontend_path)
        .map_err(|e| format!("Failed to read cache file: {e}"))?;

    let value: Value = serde_json::from_str(&contents)
        .map_err(|e| format!("Failed to parse cache JSON: {e}"))?;

    Ok(value)
}

#[tauri::command]
pub async fn get_intune_clients_cache(app_handle: AppHandle) -> Result<Value, String> {
    let app_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {e}"))?;

    let frontend_path = app_dir.join("intune_clients_frontend.json");

    let contents = fs::read_to_string(&frontend_path)
        .map_err(|e| format!("Failed to read Intune cache file: {e}"))?;

    let value: Value = serde_json::from_str(&contents)
        .map_err(|e| format!("Failed to parse Intune cache JSON: {e}"))?;

    Ok(value)
}

/// Refresh a single Intune network by its network_number.
/// Reads the existing cache for the network_id, re-fetches Windows clients,
/// patches the cache, and emits `intune-network-ready`.
#[tauri::command]
pub async fn refresh_single_intune_network(
    network_number: String,
    app_handle: AppHandle,
    http_client: tauri::State<'_, reqwest::Client>,
) -> Result<Value, String> {
    dotenv().ok();

    let api_key = {
        let v = env::var("MERAKI_API_KEY").unwrap_or_default();
        if v.trim().is_empty() {
            return Err("Configuration not loaded — load config first.".to_string());
        }
        v
    };
    let client = http_client.inner().clone();

    let app_dir = app_handle.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {e}"))?;
    let cache_path = app_dir.join("intune_clients_frontend.json");

    let mut cache: Vec<Value> = fs::read_to_string(&cache_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    let existing_idx = cache
        .iter()
        .position(|e| e["network_number"].as_str() == Some(&network_number))
        .ok_or_else(|| format!(
            "Intune network {} not found in cache — run a full refresh first.",
            network_number
        ))?;

    let existing = cache[existing_idx].clone();
    let network_id = existing["network_id"].as_str()
        .ok_or_else(|| format!(
            "Intune network {} has no network_id in cache.",
            network_number
        ))?
        .to_string();

    println!("Refreshing Intune network {} (network {})", network_number, network_id);

    let devices = fetch_windows_clients_for_network(&client, &api_key, &network_id).await?;
    let device_count = devices.len();

    let updated_entry = json!({
        "network_id":       network_id,
        "network_name":     existing["network_name"],
        "network_number":   existing["network_number"],
        "location":         existing["location"],
        "network_base_url": existing["network_base_url"],
        "devices":          devices,
    });

    println!(
        "Intune network {} refreshed — {} Windows device(s)",
        network_number, device_count
    );

    cache[existing_idx] = updated_entry.clone();
    let json_str = serde_json::to_string_pretty(&json!(cache))
        .map_err(|e| format!("Failed to serialize Intune cache: {e}"))?;

    fs::create_dir_all(&app_dir)
        .map_err(|e| format!("Failed to create app data dir: {e}"))?;
    fs::write(&cache_path, &json_str)
        .map_err(|e| format!("Failed to write Intune cache: {e}"))?;
    let live_path = app_dir.join("intune_clients_live.json");
    fs::write(&live_path, &json_str)
        .map_err(|e| format!("Failed to write Intune live cache: {e}"))?;

    let _ = app_handle.emit("intune-network-ready", updated_entry.clone());

    Ok(updated_entry)
}

/// Refresh a single store by its store_number.
/// Reads the existing cache for metadata (network_id, FW/SW info), re-fetches
/// only the VLAN and clients data for that network, patches the cache, and
/// emits `oms-network-ready` so the frontend updates immediately.
#[tauri::command]
pub async fn refresh_single_store(
    store_number: String,
    app_handle: AppHandle,
    http_client: tauri::State<'_, reqwest::Client>,
) -> Result<Value, String> {
    dotenv().ok();

    let api_key = {
        let v = env::var("MERAKI_API_KEY").unwrap_or_default();
        if v.trim().is_empty() {
            return Err("Configuration not loaded — load config first.".to_string());
        }
        v
    };
    let client = http_client.inner().clone();

    // ── Load cache to get network_id and existing metadata ──────────────────
    let app_dir = app_handle.path().app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {e}"))?;
    let cache_path = app_dir.join("oms_clients_frontend.json");

    let mut cache: Vec<Value> = fs::read_to_string(&cache_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    let existing_idx = cache.iter().position(|e| e["store_number"].as_str() == Some(&store_number))
        .ok_or_else(|| format!("Store {} not found in cache — run a full refresh first.", store_number))?;

    let existing = cache[existing_idx].clone();
    let network_id = existing["network_id"].as_str()
        .ok_or_else(|| format!("Store {} has no network_id in cache — run a full refresh first.", store_number))?
        .to_string();

    println!("Refreshing single store {} (network {})", store_number, network_id);

    // ── Re-fetch VLAN data then clients (sequential + retry) ────────────────
    let vlan_data = fetch_vlans_for_network(&client, &api_key, &network_id).await?;
    sleep(Duration::from_millis(300)).await;
    let clients_by_mac = get_clients_by_mac(&client, &api_key, &network_id).await?;

    // ── Rebuild devices array ────────────────────────────────────────────────
    let build_vpn_ip = |subnet: &str, ip: &str| -> String {
        if subnet.is_empty() || ip.is_empty() { return ip.to_string(); }
        let sp:  Vec<&str> = subnet.split('.').collect();
        let ipv: Vec<&str> = ip.split('.').collect();
        if sp.len() == 4 && ipv.len() == 4 {
            format!("{}.{}.{}.{}", sp[0], sp[1], sp[2], ipv[3])
        } else { ip.to_string() }
    };

    let dev_num_re = Regex::new(r"(\d+)").unwrap();
    let mut devices_array: Vec<Value> = Vec::new();

    for fd in &vlan_data.vlan30_devices {
        let lc = fd.name.to_lowercase();
        if !lc.contains("station") && !lc.contains("pos") { continue; }
        let num = dev_num_re.captures(&fd.name)
            .and_then(|c| c.get(1)).map(|m| m.as_str()).unwrap_or("0");
        devices_array.push(json!({
            "device_name": format!("Station {}", num),
            "vlan": 30,
            "client_ip": build_vpn_ip(&vlan_data.vlan30_subnet, &fd.ip),
            "mac": fd.mac,
            "client_id": clients_by_mac.get(&fd.mac).cloned()
        }));
    }

    for fd in &vlan_data.vlan50_devices {
        devices_array.push(json!({
            "device_name": "Admin",
            "vlan": 50,
            "client_ip": build_vpn_ip(&vlan_data.vlan50_subnet, &fd.ip),
            "mac": fd.mac,
            "client_id": clients_by_mac.get(&fd.mac).cloned()
        }));
    }

    let device_count = devices_array.len();
    let duplicate_devices = detect_duplicate_devices(&devices_array);
    if !duplicate_devices.is_empty() {
        println!(
            "Store {} — {} duplicate device group(s) detected after refresh",
            store_number, duplicate_devices.len()
        );
    }

    // Build updated entry — preserve all metadata from the cached entry.
    let updated_entry = json!({
        "network_id":             network_id,
        "network_name":           existing["network_name"],
        "store_number":           existing["store_number"],
        "old_store_number":       existing["old_store_number"],
        "store_name":             existing["store_name"],
        "network_base_url":       existing["network_base_url"],
        "firewall_dashboard_url": existing["firewall_dashboard_url"],
        "firewall_online":        existing["firewall_online"],
        "switch_dashboard_url":   existing["switch_dashboard_url"],
        "switch_online":          existing["switch_online"],
        "devices":                devices_array,
        "duplicate_devices":      duplicate_devices,
    });

    println!("Store {} refreshed — {} device(s) found", store_number, device_count);

    // ── Patch the cache file ─────────────────────────────────────────────────
    cache[existing_idx] = updated_entry.clone();
    let json_str = serde_json::to_string_pretty(&json!(cache))
        .map_err(|e| format!("Failed to serialize cache: {e}"))?;

    fs::create_dir_all(&app_dir)
        .map_err(|e| format!("Failed to create app data dir: {e}"))?;
    fs::write(&cache_path, &json_str)
        .map_err(|e| format!("Failed to write cache: {e}"))?;
    let live_path = app_dir.join("oms_clients_live.json");
    fs::write(&live_path, &json_str)
        .map_err(|e| format!("Failed to write live cache: {e}"))?;

    // ── Emit so the frontend updates immediately ─────────────────────────────
    let _ = app_handle.emit("oms-network-ready", updated_entry.clone());

    Ok(updated_entry)
}

#[tauri::command]
pub async fn clear_disk_cache(app_handle: AppHandle) -> SimpleResult {
    let app_dir = match app_handle.path().app_data_dir() {
        Ok(dir) => dir,
        Err(e) => return SimpleResult {
            success: false,
            message: format!("Failed to get app data dir: {e}"),
        },
    };

    let live_path          = app_dir.join("oms_clients_live.json");
    let frontend_path      = app_dir.join("oms_clients_frontend.json");
    let intune_live_path   = app_dir.join("intune_clients_live.json");
    let intune_front_path  = app_dir.join("intune_clients_frontend.json");

    let mut deleted = vec![];
    let mut errors = vec![];

    for path in &[&live_path, &frontend_path, &intune_live_path, &intune_front_path] {
        if path.exists() {
            match fs::remove_file(path) {
                Ok(_) => deleted.push(path.file_name().unwrap_or_default().to_string_lossy().to_string()),
                Err(e) => errors.push(format!("{}: {e}", path.display())),
            }
        }
    }

    if !errors.is_empty() {
        return SimpleResult {
            success: false,
            message: format!("Errors deleting cache files: {}", errors.join(", ")),
        };
    }

    if deleted.is_empty() {
        SimpleResult {
            success: true,
            message: "No disk cache files found (already clear).".into(),
        }
    } else {
        SimpleResult {
            success: true,
            message: format!("Deleted: {}", deleted.join(", ")),
        }
    }
}

/// Resolve duplicate devices for a store.
///
/// `resolutions` is an array of objects `{ device_name, kept_mac }`.
/// For each resolution the device whose MAC matches `kept_mac` is kept;
/// all other devices with that name are removed, logged to `old_devices.json`,
/// and the `duplicate_devices` entry is cleared.
#[tauri::command]
pub async fn resolve_duplicate_devices(
    store_number: String,
    resolutions: Vec<Value>,
    app_handle: AppHandle,
) -> Result<SimpleResult, String> {
    let app_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {e}"))?;

    let cache_path       = app_dir.join("oms_clients_frontend.json");
    let live_path        = app_dir.join("oms_clients_live.json");
    let old_devices_path = app_dir.join("old_devices.json");

    // ── Load cache ───────────────────────────────────────────────────────────
    let mut cache: Vec<Value> = fs::read_to_string(&cache_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    let store_idx = cache
        .iter()
        .position(|e| e["store_number"].as_str() == Some(&store_number))
        .ok_or_else(|| format!("Store {} not found in cache.", store_number))?;

    // ── Build kept-MAC map: device_name → kept_mac ───────────────────────────
    let mut kept_macs: HashMap<String, String> = HashMap::new();
    for res in &resolutions {
        if let (Some(name), Some(mac)) = (
            res["device_name"].as_str(),
            res["kept_mac"].as_str(),
        ) {
            kept_macs.insert(name.to_string(), mac.to_string());
        }
    }

    // ── Partition devices into kept / removed ─────────────────────────────────
    let devices = cache[store_idx]["devices"]
        .as_array()
        .cloned()
        .unwrap_or_default();

    let timestamp = Local::now().to_rfc3339();
    let mut kept: Vec<Value> = Vec::new();
    let mut removed_log: Vec<Value> = Vec::new();

    for dev in devices {
        let name = dev["device_name"].as_str().unwrap_or("").to_string();
        if let Some(km) = kept_macs.get(&name) {
            if dev["mac"].as_str() == Some(km.as_str()) {
                kept.push(dev);
            } else {
                // Duplicate that was NOT selected — log it
                let mut logged = dev.clone();
                if let Some(obj) = logged.as_object_mut() {
                    obj.insert("store_number".into(), json!(store_number));
                    obj.insert("removed_at".into(),   json!(&timestamp));
                }
                removed_log.push(logged);
            }
        } else {
            // Device name not involved in any resolution — keep as-is
            kept.push(dev);
        }
    }

    // ── Update store entry in cache ───────────────────────────────────────────
    cache[store_idx]["devices"]           = json!(kept);
    cache[store_idx]["duplicate_devices"] = json!([]);

    // ── Persist updated cache ─────────────────────────────────────────────────
    let cache_str = serde_json::to_string_pretty(&json!(cache))
        .map_err(|e| format!("Failed to serialize cache: {e}"))?;
    fs::write(&cache_path, &cache_str)
        .map_err(|e| format!("Failed to write cache: {e}"))?;
    fs::write(&live_path, &cache_str)
        .map_err(|e| format!("Failed to write live cache: {e}"))?;

    // ── Append removed devices to old_devices.json ───────────────────────────
    if !removed_log.is_empty() {
        let mut old_devices: Vec<Value> = fs::read_to_string(&old_devices_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        old_devices.extend(removed_log.iter().cloned());
        let old_str = serde_json::to_string_pretty(&json!(old_devices))
            .map_err(|e| format!("Failed to serialize old_devices: {e}"))?;
        fs::write(&old_devices_path, old_str)
            .map_err(|e| format!("Failed to write old_devices.json: {e}"))?;
    }

    println!(
        "resolve_duplicate_devices: store {} — {} device(s) kept, {} retired to old_devices.json",
        store_number, kept.len(), removed_log.len()
    );

    Ok(SimpleResult {
        success: true,
        message: format!(
            "Resolved {} duplicate group(s) for store {}; {} device(s) logged to old_devices.json.",
            resolutions.len(), store_number, removed_log.len()
        ),
    })
}

// ── POS Store Manager ─────────────────────────────────────────────────────────

const POS_BASE: &str = "https://pos.example-oms.com";
const CLOUD_BASE: &str = "https://cloudapi.example-oms.com";
const SENTINEL: &str = "2020-01-01T00:00:00";

/// Build the Cookie header value for POS API requests.
fn pos_cookie_header(ejs: &str, lp: &str, eakj: &str) -> String {
    format!("_ejs={}; _LP={}; _eakj={}", ejs, lp, eakj)
}

/// Retrieve three POS session cookies from the keyring.
/// If store_key is provided, tries pos_session_{storeKey} first (prefetched cache),
/// then falls back to the legacy "pos_session" entry.
fn get_pos_session() -> Result<(String, String, String), String> {
    get_pos_session_for_mode(None, false)
}

/// For store-scoped operations: requires a per-store session, never falls back to generic.
/// Returns an auth-style error so the frontend retry path triggers a headless fetch.
fn get_pos_session_for(store_key: Option<&str>) -> Result<(String, String, String), String> {
    get_pos_session_for_mode(store_key, store_key.is_some())
}

fn get_pos_session_for_mode(store_key: Option<&str>, strict: bool) -> Result<(String, String, String), String> {
    let parse_raw = |raw: String| -> Result<(String, String, String), String> {
        let val: Value = serde_json::from_str(&raw)
            .map_err(|e| format!("Failed to parse stored cookies: {e}"))?;
        let ejs  = val["ejs"].as_str().unwrap_or("").to_string();
        let lp   = val["lp"].as_str().unwrap_or("").to_string();
        let eakj = val["eakj"].as_str().unwrap_or("").to_string();
        if ejs.is_empty() || lp.is_empty() || eakj.is_empty() {
            return Err("POS session cookies are incomplete.".to_string());
        }
        Ok((ejs, lp, eakj))
    };

    // Helper: try keyring then file for a given logical key.
    let load = |sk: Option<&str>| -> Option<(String, String, String)> {
        let keyring_key = match sk {
            Some(k) => format!("pos_session_{}", k),
            None    => "pos_session".to_string(),
        };
        let raw = Entry::new(SERVICE_NAME, &keyring_key).ok()
            .and_then(|e| e.get_password().ok())
            .or_else(|| fs::read_to_string(pos_session_path(sk)).ok());
        raw.and_then(|r| parse_raw(r).ok())
    };

    // Per-store prefetched entry first.
    if let Some(sk) = store_key {
        if let Some(result) = load(Some(sk)) {
            println!("get_pos_session_for: ✓ using per-store session for {sk}");
            return Ok(result);
        }
        if strict {
            // Never silently save to the wrong store — return an auth error so the
            // frontend retry path triggers a headless fetch for this specific store.
            return Err(format!("No cached session for store {sk} — session expired, re-fetch required"));
        }
        println!("get_pos_session_for: no per-store session for {sk} — falling back to generic");
    }
    load(None).ok_or_else(|| "POS session not configured. Open Store Manager and fetch cookies first.".to_string())
}

/// Add the standard POS headers to a reqwest RequestBuilder.
fn add_pos_headers(
    builder: reqwest::RequestBuilder,
    cookie: &str,
) -> reqwest::RequestBuilder {
    builder
        .header("Cookie", cookie)
        .header("accept", "application/json, text/javascript, */*; q=0.01")
        .header("accept-language", "en-US,en;q=0.9")
        .header("content-type", "application/x-www-form-urlencoded; charset=UTF-8")
        .header("referer", "https://pos.example-oms.com/BackOffice")
        .header("x-requested-with", "XMLHttpRequest")
        .header("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
}

/// Save POS session cookies to keyring + file.
#[tauri::command]
pub async fn pos_save_cookies(ejs: String, lp: String, eakj: String) -> SimpleResult {
    persist_pos_session(None, &ejs, &lp, &eakj);
    SimpleResult { success: true, message: "POS session saved".into() }
}

/// Check whether POS session cookies have been configured.
#[tauri::command]
pub async fn pos_has_cookies() -> SimpleResult {
    match get_pos_session() {
        Ok(_)  => SimpleResult { success: true,  message: "Cookies configured".into() },
        Err(e) => SimpleResult { success: false, message: e },
    }
}

/// Validate that the cached POS session is still live by probing a cheap
/// endpoint.  Returns success:true when the session is usable, false when
/// the cookies have expired or are missing so the caller can trigger a
/// fresh auto-fetch.
#[tauri::command]
pub async fn pos_validate_session() -> SimpleResult {
    let (ejs, lp, eakj) = match get_pos_session() {
        Ok(v)  => v,
        Err(e) => return SimpleResult { success: false, message: format!("No session cached: {e}") },
    };
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();

    let resp = match add_pos_headers(
        client.get(format!("{}/Adora/GetDateTime", POS_BASE)), &cookie
    ).send().await {
        Ok(r)  => r,
        Err(e) => return SimpleResult { success: false, message: format!("Session probe network error: {e}") },
    };

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return SimpleResult { success: false, message: format!("Session expired (HTTP {status})") };
    }

    let raw = match resp.text().await {
        Ok(t)  => t,
        Err(e) => return SimpleResult { success: false, message: format!("Session probe read error: {e}") },
    };

    // If the server returns HTML (login redirect) instead of JSON, the session is gone.
    if raw.trim_start().starts_with('<') {
        return SimpleResult { success: false, message: "Session expired (login redirect)".into() };
    }

    match serde_json::from_str::<Value>(&raw) {
        Ok(json) if json["Success"].as_bool().unwrap_or(false) => {
            SimpleResult { success: true, message: "Session valid".into() }
        }
        Ok(json) => SimpleResult {
            success: false,
            message: format!("Session probe returned failure: {json}"),
        },
        Err(_) => SimpleResult {
            success: false,
            message: format!("Session probe returned unexpected body: {raw}"),
        },
    }
}

/// Fully-automated headless login to cloud.example-oms.com.
///
/// Flow:
///   1. Fill #Input_Username / #Input_Password from MOMS_USER / MOMS_PASS env vars.
///   2. Submit the login form.
///   3. Wait for the cloud dashboard, open the sidebar, click "Store List".
///   4. Bearer token is intercepted from the XHR Authorization header.
///   5. Click the first store icon (span.icon-computer) → final cookies are set.
///   6. Poll GetAllCookies until all three appear, then save everything to keyring.
#[tauri::command]
pub async fn pos_auto_fetch_cookies(store_number: Option<String>, store_key: Option<String>) -> SimpleResult {
    let bearer = match get_cloud_bearer().await {
        Ok(b) => b,
        Err(e) => {
            log_to_file("error", &format!("pos_auto_fetch_cookies: no Bearer token — {e}"));
            return SimpleResult { success: false, message: e };
        }
    };

    let sk = match store_key.as_deref().filter(|s| !s.is_empty()) {
        Some(k) => k.to_string(),
        None    => {
            log_to_file("error", "pos_auto_fetch_cookies: called without store_key");
            return SimpleResult { success: false, message: "store_key required".into() };
        }
    };

    let label = store_number.as_deref().unwrap_or(&sk).to_string();
    log_to_file("info", &format!("pos_auto_fetch_cookies: fetching cookies for store {label} ({sk})"));

    let mut effective_bearer = bearer;
    match fetch_store_cookies_via_rs(&effective_bearer, &sk).await {
        Ok((ejs, lp, eakj)) => {
            persist_pos_session(None,       &ejs, &lp, &eakj);
            persist_pos_session(Some(&sk),  &ejs, &lp, &eakj);
            log_to_file("info", &format!("pos_auto_fetch_cookies: ✓ cookies saved for store {label}"));
            SimpleResult { success: true, message: format!("POS cookies saved for store {label}") }
        }
        Err(e) if e.contains("Bearer token may be expired") => {
            log_to_file("warn", &format!("pos_auto_fetch_cookies: token expired for {label} — refreshing via ROPC…"));
            match refresh_bearer_token_via_ropc().await {
                Ok(new_bearer) => {
                    effective_bearer = new_bearer;
                    match fetch_store_cookies_via_rs(&effective_bearer, &sk).await {
                        Ok((ejs, lp, eakj)) => {
                            persist_pos_session(None,       &ejs, &lp, &eakj);
                            persist_pos_session(Some(&sk),  &ejs, &lp, &eakj);
                            log_to_file("info", &format!("pos_auto_fetch_cookies: ✓ cookies saved for store {label} after token refresh"));
                            SimpleResult { success: true, message: format!("POS cookies saved for store {label}") }
                        }
                        Err(e2) => {
                            log_to_file("error", &format!("pos_auto_fetch_cookies: ✗ store {label} after token refresh — {e2}"));
                            SimpleResult { success: false, message: e2 }
                        }
                    }
                }
                Err(re) => {
                    log_to_file("error", &format!("pos_auto_fetch_cookies: Bearer refresh failed for {label} — {re}"));
                    SimpleResult { success: false, message: format!("Bearer token refresh failed: {re}") }
                }
            }
        }
        Err(e) => {
            log_to_file("error", &format!("pos_auto_fetch_cookies: ✗ store {label} — {e}"));
            SimpleResult { success: false, message: e }
        }
    }
}

/// Fetch POS session cookies for one store via the Cloud API remote-session endpoint.
/// Two HTTP requests replace the entire headless Chrome login + click + poll flow:
///   1. GET /api/v1.0/store/{storeKey}/rs  → returns a signed CID URL
///   2. GET {cid_url} (no redirect)        → 302 Set-Cookie: _ejs, _LP, _eakj
async fn fetch_store_cookies_via_rs(bearer: &str, store_key: &str) -> Result<(String, String, String), String> {
    let client = reqwest::ClientBuilder::new()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("HTTP client: {e}"))?;

    // Step 1: get signed CID URL from Cloud API.
    log_to_file("info", &format!("fetch_store_cookies_via_rs: GET /rs for {store_key}"));
    let rs_resp = client
        .get(format!("{}/api/v1.0/store/{}/rs", CLOUD_BASE, store_key))
        .header("Authorization",  bearer)
        .header("Accept",         "application/json")
        .header("Origin",         "https://cloud.example-oms.com")
        .header("Referer",        "https://cloud.example-oms.com/")
        .header("User-Agent",     "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36")
        .header("sec-fetch-dest", "empty")
        .header("sec-fetch-mode", "cors")
        .header("sec-fetch-site", "same-site")
        .header("DNT",            "1")
        .send().await
        .map_err(|e| format!("/rs request failed: {e}"))?;

    let rs_status = rs_resp.status();
    if !rs_status.is_success() {
        let msg = format!("/rs HTTP {rs_status} — Bearer token may be expired");
        log_to_file("error", &format!("fetch_store_cookies_via_rs: {store_key} — {msg}"));
        return Err(msg);
    }

    let body: Value = rs_resp.json().await
        .map_err(|e| format!("/rs JSON parse: {e}"))?;
    let cid_url = body["url"].as_str()
        .ok_or_else(|| "No 'url' field in /rs response".to_string())?
        .to_string();
    log_to_file("info", &format!("fetch_store_cookies_via_rs: {store_key} — got CID URL, fetching cookies"));

    // Step 2: GET the CID URL without following the redirect — all three cookies
    // arrive in Set-Cookie headers on the 302 response itself.
    let cid_resp = client.get(&cid_url).send().await
        .map_err(|e| format!("CID request failed: {e}"))?;

    let cid_status = cid_resp.status();
    log_to_file("info", &format!("fetch_store_cookies_via_rs: {store_key} — CID response HTTP {cid_status}"));

    let mut ejs  = String::new();
    let mut lp   = String::new();
    let mut eakj = String::new();

    for hval in cid_resp.headers().get_all("set-cookie") {
        let s = hval.to_str().unwrap_or("");
        if let Some((name, val)) = s.split(';').next().and_then(|nv| nv.split_once('=')) {
            match name.trim() {
                "_ejs"  => ejs  = val.to_string(),
                "_LP"   => lp   = val.to_string(),
                "_eakj" => eakj = val.to_string(),
                _       => {}
            }
        }
    }

    if ejs.is_empty() || lp.is_empty() || eakj.is_empty() {
        let msg = format!(
            "Incomplete cookies — _ejs:{} _LP:{} _eakj:{}",
            !ejs.is_empty(), !lp.is_empty(), !eakj.is_empty()
        );
        log_to_file("error", &format!("fetch_store_cookies_via_rs: {store_key} — {msg}"));
        return Err(msg);
    }

    log_to_file("info", &format!("fetch_store_cookies_via_rs: {store_key} — ✓ all three cookies captured"));
    Ok((ejs, lp, eakj))
}

/// Return the Cloud API Bearer token string (with "Bearer " prefix).
/// Resolution order: env var → keyring → temp-dir file → fresh ROPC fetch using MOMS creds.
async fn get_cloud_bearer() -> Result<String, String> {
    let cached = env::var("CLOUD_API_TOKEN").ok().filter(|s| !s.trim().is_empty())
        .or_else(|| Entry::new(SERVICE_NAME, "cloud_api_token").ok()
            .and_then(|e| e.get_password().ok())
            .filter(|s| !s.trim().is_empty()))
        .or_else(|| fs::read_to_string(std::env::temp_dir().join(TOKEN_CACHE_FILE)).ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()));

    if let Some(raw) = cached {
        return Ok(if raw.starts_with("Bearer ") { raw } else { format!("Bearer {}", raw) });
    }

    refresh_bearer_token_via_ropc().await
}

/// Use ROPC OAuth2 grant to get a fresh Bearer token from identity.example-oms.com.
/// Uses MOMS credentials stored in the OS keyring. Persists the new token.
async fn refresh_bearer_token_via_ropc() -> Result<String, String> {
    const TOKEN_URL: &str = "https://identity.example-oms.com/connect/token";
    const CLIENT_ID: &str = "REPLACE_WITH_YOUR_OMS_CLIENT_ID";
    const SCOPE: &str = "openid profile identity_api_scope console_api_scope offline_access";

    let username = Entry::new(SERVICE_NAME, MOMS_USER_KEY)
        .ok()
        .and_then(|e| e.get_password().ok())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "MOMS username not saved — enter Cloud Oms credentials in the app".to_string())?;

    let password = Entry::new(SERVICE_NAME, MOMS_PASS_KEY)
        .ok()
        .and_then(|e| e.get_password().ok())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "MOMS password not saved — enter Cloud Oms credentials in the app".to_string())?;

    let client = reqwest::Client::new();
    let resp = client
        .post(TOKEN_URL)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36")
        .form(&[
            ("grant_type",  "password"),
            ("client_id",   CLIENT_ID),
            ("username",    username.as_str()),
            ("password",    password.as_str()),
            ("scope",       SCOPE),
        ])
        .send().await
        .map_err(|e| format!("Token request failed: {e}"))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();

    if !status.is_success() {
        return Err(format!("Token endpoint HTTP {status}: {body}"));
    }

    let json: Value = serde_json::from_str(&body)
        .map_err(|e| format!("Token response parse error: {e}"))?;

    let token = json["access_token"].as_str()
        .ok_or_else(|| format!("No access_token in response: {body}"))?
        .to_string();

    persist_cloud_token(&token);
    Ok(format!("Bearer {token}"))
}

/// Fetch POS session cookies for every store concurrently via direct HTTP.
/// Emits "pos-prefetch-progress" events: { completed, total, store_key, success, message }.
/// Returns immediately; all work runs in a background tokio task.
#[tauri::command]
pub async fn pos_prefetch_all_cookies(app: AppHandle) -> SimpleResult {
    let mut bearer = match get_cloud_bearer().await {
        Ok(b) => b,
        Err(e) => return SimpleResult { success: false, message: e },
    };

    let client = reqwest::Client::new();

    let first_resp = client
        .get(format!("{}/api/v1/store", CLOUD_BASE))
        .header("Authorization", &bearer)
        .header("Accept",        "application/json")
        .header("Origin",        "https://cloud.example-oms.com")
        .header("Referer",       "https://cloud.example-oms.com/")
        .header("User-Agent",    "Mozilla/5.0")
        .send().await;

    let store_list: Value = match first_resp {
        Ok(r) if r.status() == reqwest::StatusCode::UNAUTHORIZED => {
            emit_log(&app, "warn", "Prefetch: Bearer token expired — refreshing via ROPC…");
            match refresh_bearer_token_via_ropc().await {
                Ok(new_bearer) => {
                    emit_log(&app, "info", "Prefetch: Bearer token refreshed — retrying store list…");
                    bearer = new_bearer;
                    match client
                        .get(format!("{}/api/v1/store", CLOUD_BASE))
                        .header("Authorization", &bearer)
                        .header("Accept",        "application/json")
                        .header("Origin",        "https://cloud.example-oms.com")
                        .header("Referer",       "https://cloud.example-oms.com/")
                        .header("User-Agent",    "Mozilla/5.0")
                        .send().await
                    {
                        Ok(r2) if r2.status().is_success() => r2.json().await.unwrap_or(json!([])),
                        Ok(r2) => return SimpleResult { success: false, message: format!("Cloud API HTTP {} after token refresh", r2.status()) },
                        Err(e) => return SimpleResult { success: false, message: format!("Cloud API retry failed: {e}") },
                    }
                }
                Err(e) => return SimpleResult { success: false, message: format!("Bearer token refresh failed: {e}") },
            }
        }
        Ok(r) if r.status().is_success() => r.json().await.unwrap_or(json!([])),
        Ok(r) => return SimpleResult { success: false, message: format!("Cloud API HTTP {}", r.status()) },
        Err(e) => return SimpleResult { success: false, message: format!("Cloud API failed: {e}") },
    };

    let stores: Vec<(String, String)> = store_list.as_array().unwrap_or(&vec![])
        .iter()
        .filter(|s| s["isRemoteAccessEnabled"].as_bool().unwrap_or(true))
        .filter_map(|s| {
            let key  = s["storeKey"].as_str()?;
            let code = s["storeCode"].as_str()?;
            Some((code.trim().to_string(), key.trim().to_string()))
        })
        .collect();

    let total = stores.len();
    log_to_file("info", &format!("pos_prefetch_all_cookies: {total} stores — starting concurrent HTTP prefetch"));

    let app_clone    = app.clone();
    let bearer_clone = bearer.clone();

    tokio::spawn(async move {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let sem       = Arc::new(Semaphore::new(5));
        let completed = Arc::new(AtomicUsize::new(0));

        let tasks: Vec<_> = stores.into_iter().map(|(store_code, store_key)| {
            let bearer    = bearer_clone.clone();
            let app       = app_clone.clone();
            let sem       = sem.clone();
            let completed = completed.clone();

            tokio::spawn(async move {
                let _permit = sem.acquire().await.unwrap();
                let result  = fetch_store_cookies_via_rs(&bearer, &store_key).await;
                let done    = completed.fetch_add(1, Ordering::Relaxed) + 1;

                match result {
                    Ok((ejs, lp, eakj)) => {
                        persist_pos_session(Some(&store_key), &ejs, &lp, &eakj);
                        log_to_file("info", &format!("pos_prefetch_all_cookies: ✓ {store_code} ({store_key})"));
                        let _ = app.emit("pos-prefetch-progress", json!({
                            "completed": done, "total": total,
                            "store_key": store_key, "success": true, "message": "ok"
                        }));
                    }
                    Err(e) => {
                        log_to_file("warn", &format!("pos_prefetch_all_cookies: ✗ {store_code} ({store_key}): {e}"));
                        let _ = app.emit("pos-prefetch-progress", json!({
                            "completed": done, "total": total,
                            "store_key": store_key, "success": false, "message": e
                        }));
                    }
                }
            })
        }).collect();

        join_all(tasks).await;
        log_to_file("info", &format!("pos_prefetch_all_cookies: complete — {total} stores processed"));
    });

    SimpleResult { success: true, message: format!("Prefetch started for {total} stores") }
}

/// Fetch store list from the UWU Coda table, joined with Cloud API for storeKey.
/// Returns an array of objects: { store_name, city, pos_store_number, store_key }.
/// Serialized by a static Mutex so concurrent calls queue rather than double-work.
#[tauri::command]
pub async fn pos_get_uwu_stores(app: AppHandle) -> Result<Value, String> {
    static LOCK: OnceLock<TokioMutex<()>> = OnceLock::new();
    let _guard = LOCK.get_or_init(|| TokioMutex::new(())).lock().await;

    dotenv().ok();

    let doc_id = env::var("CODA_UWU_DOC_ID")
        .ok().filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "CODA_UWU_DOC_ID not set — reload config from webhook".to_string())?;
    let table_id = env::var("CODA_UWU_TABLE_ID")
        .ok().filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "CODA_UWU_TABLE_ID not set — reload config from webhook".to_string())?;
    let api_token = env::var("CODA_UWU_API_TOKEN")
        .ok().filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "CODA_UWU_API_TOKEN not set — reload config from webhook".to_string())?;

    let bearer_uwu = if api_token.starts_with("Bearer ") {
        api_token.clone()
    } else {
        format!("Bearer {}", api_token)
    };

    let client = reqwest::Client::new();

    // ── Fetch UWU Coda table rows ─────────────────────────────────────────────
    let coda_url = format!(
        "https://coda.io/apis/v1/docs/{}/tables/{}/rows?useColumnNames=true&limit=200",
        doc_id, table_id
    );
    let coda_resp = client
        .get(&coda_url)
        .header("Authorization", bearer_uwu)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Coda UWU request failed: {e}"))?;

    if !coda_resp.status().is_success() {
        return Err(format!("Coda UWU table returned HTTP {}", coda_resp.status()));
    }
    let coda_json: Value = coda_resp.json().await
        .map_err(|e| format!("Coda UWU parse failed: {e}"))?;

    // Regex to detect a standalone 4-digit number anywhere in the City string.
    let four_digit_re = Regex::new(r"(?:^|\s)(\d{4})(?:\s|$)").unwrap();

    // ── Fetch Cloud API store list for storeKey mapping ───────────────────────
    let alias_cache_path = std::env::temp_dir().join("ahiyakawo_alias_map.json");

    // Try to build a fresh alias map from the Cloud API. On any failure fall
    // back to the on-disk cache so the Coda→storeKey join still works.
    let mut alias_to_key: HashMap<String, String> = HashMap::new();
    let mut api_succeeded = false;

    // Resolve bearer — fetch fresh via ROPC if no cached token.
    let bearer = match get_cloud_bearer().await {
        Ok(t) => t,
        Err(e) => {
            emit_log(&app, "error", &format!("Store list: Cloud bearer fetch failed — {e}"));
            return Err(format!("Cloud bearer fetch failed — check Cloud Oms credentials. ({e})"));
        }
    };

    let resp = client
        .get(format!("{}/api/v1/store", CLOUD_BASE))
        .header("Authorization", &bearer)
        .header("Accept", "application/json")
        .header("Origin", "https://cloud.example-oms.com")
        .header("Referer", "https://cloud.example-oms.com/")
        .header("User-Agent", "Mozilla/5.0")
        .send().await;

    match resp {
        Err(e) => { emit_log(&app, "error", &format!("Store list: Cloud API request failed — {e}")); }
        Ok(r) => {
            let status = r.status();

            if status == reqwest::StatusCode::UNAUTHORIZED {
                emit_log(&app, "warn", "Store list: Bearer token expired — refreshing via ROPC…");
                match refresh_bearer_token_via_ropc().await {
                    Ok(new_bearer) => {
                        emit_log(&app, "info", "Store list: Bearer token refreshed — retrying Cloud API…");
                        let retry = client
                            .get(format!("{}/api/v1/store", CLOUD_BASE))
                            .header("Authorization", &new_bearer)
                            .header("Accept", "application/json")
                            .header("Origin", "https://cloud.example-oms.com")
                            .header("Referer", "https://cloud.example-oms.com/")
                            .header("User-Agent", "Mozilla/5.0")
                            .send().await;
                        match retry {
                            Ok(r2) if r2.status().is_success() => {
                                if let Ok(body2) = r2.text().await {
                                    if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&body2) {
                                        for s in &arr {
                                            let key = s["storeKey"].as_str()
                                                .or_else(|| s["StoreKey"].as_str())
                                                .or_else(|| s["store_key"].as_str())
                                                .or_else(|| s["key"].as_str())
                                                .or_else(|| s["id"].as_str());
                                            let Some(key) = key else { continue; };
                                            let code_opt = s["storeCode"].as_str()
                                                .map(|c| c.trim().to_string())
                                                .or_else(|| s["storeCode"].as_u64().map(|n| n.to_string()))
                                                .or_else(|| s["storeCode"].as_i64().map(|n| n.to_string()))
                                                .or_else(|| s["StoreCode"].as_str().map(|c| c.trim().to_string()))
                                                .or_else(|| s["StoreCode"].as_u64().map(|n| n.to_string()))
                                                .or_else(|| s["store_code"].as_str().map(|c| c.trim().to_string()))
                                                .or_else(|| s["store_code"].as_u64().map(|n| n.to_string()))
                                                .or_else(|| s["code"].as_str().map(|c| c.trim().to_string()))
                                                .or_else(|| s["code"].as_u64().map(|n| n.to_string()));
                                            if let Some(code) = code_opt {
                                                if !code.is_empty() { alias_to_key.insert(code, key.to_string()); }
                                            }
                                        }
                                        emit_log(&app, "success", &format!("Store list: alias map built after token refresh — {} entries", alias_to_key.len()));
                                        api_succeeded = true;
                                    }
                                }
                            }
                            Ok(r2) => emit_log(&app, "error", &format!("Store list: Cloud API HTTP {} after token refresh", r2.status())),
                            Err(e) => emit_log(&app, "error", &format!("Store list: Cloud API retry failed — {e}")),
                        }
                    }
                    Err(e) => emit_log(&app, "error", &format!("Store list: Bearer token refresh failed — {e}")),
                }
            } else if let Ok(body) = r.text().await {
                if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&body) {
                    for s in &arr {
                        let key = s["storeKey"].as_str()
                            .or_else(|| s["StoreKey"].as_str())
                            .or_else(|| s["store_key"].as_str())
                            .or_else(|| s["key"].as_str())
                            .or_else(|| s["id"].as_str());
                        let Some(key) = key else { continue; };
                        let code_opt = s["storeCode"].as_str()
                            .map(|c| c.trim().to_string())
                            .or_else(|| s["storeCode"].as_u64().map(|n| n.to_string()))
                            .or_else(|| s["storeCode"].as_i64().map(|n| n.to_string()))
                            .or_else(|| s["StoreCode"].as_str().map(|c| c.trim().to_string()))
                            .or_else(|| s["StoreCode"].as_u64().map(|n| n.to_string()))
                            .or_else(|| s["store_code"].as_str().map(|c| c.trim().to_string()))
                            .or_else(|| s["store_code"].as_u64().map(|n| n.to_string()))
                            .or_else(|| s["code"].as_str().map(|c| c.trim().to_string()))
                            .or_else(|| s["code"].as_u64().map(|n| n.to_string()));
                        if let Some(code) = code_opt {
                            if !code.is_empty() { alias_to_key.insert(code, key.to_string()); }
                        }
                    }
                    emit_log(&app, "info", &format!("Store list: alias map built — {} entries", alias_to_key.len()));
                    api_succeeded = true;
                } else {
                    emit_log(&app, "warn", "Store list: Cloud API response was not a JSON array");
                }
            }
        }
    }

    // Persist fresh alias map; or fall back to cache if the API failed.
    if api_succeeded && !alias_to_key.is_empty() {
        if let Ok(json) = serde_json::to_string(&alias_to_key) {
            let _ = fs::write(&alias_cache_path, &json);
        }
    } else if alias_to_key.is_empty() {
        if let Ok(cached) = fs::read_to_string(&alias_cache_path)
            .and_then(|s| Ok(serde_json::from_str::<HashMap<String,String>>(&s)
                .unwrap_or_default()))
        {
            if !cached.is_empty() {
                emit_log(&app, "warn", &format!("Store list: Cloud API unavailable — using cached alias map ({} entries)", cached.len()));
                alias_to_key = cached;
            }
        }
    }

    // ── Build result list ────────────────────────────────────────────────────
    let empty_arr = vec![];
    let rows = coda_json["items"].as_array().unwrap_or(&empty_arr);
    let mut result: Vec<Value> = Vec::with_capacity(rows.len());
    let mut unmatched = 0usize;

    for row in rows {
        let values = &row["values"];
        let store_name = values["StoreName"].as_str().unwrap_or("").trim().to_string();
        let city = values["City"].as_str().unwrap_or("").trim().to_string();
        if store_name.is_empty() { continue; }

        let new_number = store_name.clone();
        let old_number = four_digit_re.captures(&city).map(|cap| cap[1].to_string());
        let store_key = old_number.as_deref()
            .and_then(|old| alias_to_key.get(old))
            .or_else(|| alias_to_key.get(&new_number))
            .cloned()
            .unwrap_or_default();
        if store_key.is_empty() {
            unmatched += 1;
        }

        result.push(json!({
            "store_name":       store_name,
            "city":             city,
            "pos_store_number": new_number,
            "store_key":        store_key,
        }));
    }

    if unmatched > 0 {
        emit_log(&app, "warn", &format!(
            "Store list: {unmatched} store{} have no Cloud API key — POS features unavailable for those stores",
            if unmatched == 1 { "" } else { "s" }
        ));
    }
    emit_log(&app, "info", &format!("Store list: {} stores loaded ({} without Cloud API key)", result.len(), unmatched));

    // Sort by store name.
    result.sort_by(|a, b| {
        a["store_name"].as_str().unwrap_or("").cmp(b["store_name"].as_str().unwrap_or(""))
    });

    Ok(json!(result))
}

/// Fetch the full store list from the Cloud API.
#[tauri::command]
pub async fn pos_get_store_list() -> Result<Value, String> {
    dotenv().ok();

    // Resolve bearer — env/keyring/file cache, else fresh ROPC fetch.
    let bearer = get_cloud_bearer().await?;

    let client = reqwest::Client::new();
    let resp = client
        .get(format!("{}/api/v1/store", CLOUD_BASE))
        .header("Authorization", bearer)
        .header("Accept", "application/json")
        .header("Origin", "https://cloud.example-oms.com")
        .header("Referer", "https://cloud.example-oms.com/")
        .header("User-Agent", "Mozilla/5.0")
        .send()
        .await
        .map_err(|e| format!("Cloud API request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Cloud API returned HTTP {}", resp.status()));
    }
    let stores: Value = resp.json().await.map_err(|e| format!("Failed to parse store list: {e}"))?;
    Ok(stores)
}

/// Signed Front Office (Adora/Cloud) URL for a store, minted for the signed-in
/// user's Cloud session — same `/rs` endpoint that the cookie flow uses, but we
/// just hand back the CID URL for the browser to open.
#[tauri::command]
pub async fn pos_get_front_office_url(store_key: String) -> Result<String, String> {
    let bearer = get_cloud_bearer().await?;
    let client = reqwest::Client::new();
    let resp = client
        .get(format!("{}/api/v1.0/store/{}/rs", CLOUD_BASE, store_key))
        .header("Authorization", bearer)
        .header("Accept", "application/json")
        .header("Origin", "https://cloud.example-oms.com")
        .header("Referer", "https://cloud.example-oms.com/")
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36")
        .send().await
        .map_err(|e| format!("/rs request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Front office link failed (HTTP {}) — Cloud session may be expired.", resp.status()));
    }
    let body: Value = resp.json().await.map_err(|e| format!("/rs parse: {e}"))?;
    body["url"].as_str().map(|s| s.to_string())
        .ok_or_else(|| "No 'url' field in /rs response".to_string())
}

/// Fetch store hours, online availability, and holiday hours for one store in parallel.
#[tauri::command]
pub async fn pos_get_store_data(store_key: String) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    fetch_pos_store_data(&store_key, &ejs, &lp, &eakj).await
}

/// Validate a POS response and return its parsed outer envelope. Detects an
/// expired session — 401/403, or the ASP.NET login page HTML (often served with
/// HTTP 200) — and returns a clear error containing "session"/"expired" so the
/// frontend's auth-retry fires, instead of a cryptic JSON parse error.
async fn pos_check_response(
    resp: Result<reqwest::Response, reqwest::Error>, label: &str,
) -> Result<Value, String> {
    let resp = resp.map_err(|e| format!("{label} request failed: {e}"))?;
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(format!("{label}: session expired (HTTP {status})"));
    }
    let raw = resp.text().await.map_err(|e| format!("{label} read failed: {e}"))?;
    if raw.trim_start().starts_with('<') {
        return Err(format!("{label}: session expired (login redirect)"));
    }
    let outer: Value = serde_json::from_str(&raw).map_err(|_| format!(
        "{label}: unexpected response body (session may be expired): {}",
        raw.chars().take(160).collect::<String>()
    ))?;
    if outer.get("Success").and_then(|s| s.as_bool()) == Some(false) {
        let msg = outer.get("Message").and_then(|m| m.as_str()).unwrap_or("request failed");
        return Err(format!("{label}: {msg}"));
    }
    Ok(outer)
}

/// Like `pos_check_response`, but also require and parse the wrapped `data`
/// JSON-string payload. Use for endpoints that always carry data (hours, GetData2);
/// a missing `data` on an otherwise-OK response means the payload was malformed —
/// surfaced as an error rather than silently returning empty status.
async fn pos_read_data(
    resp: Result<reqwest::Response, reqwest::Error>, label: &str,
) -> Result<Value, String> {
    let outer = pos_check_response(resp, label).await?;
    match outer.get("data") {
        Some(Value::String(s)) => serde_json::from_str(s)
            .map_err(|e| format!("{label} data parse failed: {e}")),
        Some(v) if !v.is_null() => Ok(v.clone()),
        _ => Err(format!("{label}: response missing 'data' (session may be expired)")),
    }
}

/// Fetch + shape store hours, online availability, and holiday hours for one
/// store, given an already-resolved POS session. Shared by the single-store
/// command and the fleet pause scan (`pos_find_active_pauses`).
async fn fetch_pos_store_data(store_key: &str, ejs: &str, lp: &str, eakj: &str) -> Result<Value, String> {
    let cookie = pos_cookie_header(ejs, lp, eakj);
    let client = reqwest::Client::new();

    let hours_url   = format!("{}/Settings/BO_ST_STH_EDT_Get?storeKey={}", POS_BASE, store_key);
    let data2_url   = format!("{}/Data/GetData2?isManual=false&storeKey={}", POS_BASE, store_key);
    let holiday_url = format!("{}/Settings/BO_ST_HHR_EDT_Get?storeKey={}", POS_BASE, store_key);

    let (hours_res, data2_res, holiday_res) = tokio::join!(
        add_pos_headers(client.get(&hours_url),   &cookie).send(),
        add_pos_headers(client.get(&data2_url),   &cookie).send(),
        add_pos_headers(client.get(&holiday_url), &cookie).send(),
    );

    // ── Store Hours ───────────────────────────────────────────────────────────
    let hours_data = pos_read_data(hours_res, "Store hours").await?;

    let store_hours: Vec<Value> = hours_data["HOUR"].as_array()
        .unwrap_or(&vec![]).iter().map(|wd| {
            json!({
                "weekday_id":   wd["WDNID"],
                "weekday_name": wd["WDNAM"],
                "day_start":    wd["DAYSTR"],
                "day_end":      wd["DAYEND"],
                "store_open_minute":        wd["HRS"]["OPNMIN"],
                "store_close_minute":       wd["HRS"]["COSMIN"],
                "online_start_minute":      wd["HRS"]["ORDSMIN"],
                "online_end_minute":        wd["HRS"]["ORDEMIN"],
                "staffing_start_minute":    wd["HRS"]["SSMIN"],
                "staffing_end_minute":      wd["HRS"]["SEMIN"],
                "ai_start_minute":          wd["HRS"]["AISTMIN"],
                "ai_end_minute":            wd["HRS"]["AIENDMIN"],
                "third_party_start_minute": wd["HRS"]["TPSTMIN"],
                "third_party_end_minute":   wd["HRS"]["TPENDMIN"],
            })
        }).collect();

    // ── Online Availability (from GetData2) ───────────────────────────────────
    let data2_inner = pos_read_data(data2_res, "GetData2 (online availability)").await?;

    // Build order-type map
    let empty_ot_vec: Vec<Value> = vec![];
    let ot_map: HashMap<i64, &Value> = data2_inner["OrderTypes"].as_array()
        .unwrap_or(&empty_ot_vec).iter()
        .filter_map(|ot| ot["OrderTypeID"].as_i64().map(|id| (id, ot)))
        .collect();

    let ots_list = data2_inner["OrderTypeSubTypes"]["OTSTS"].as_array()
        .cloned().unwrap_or_default();

    let order_types: Vec<Value> = ots_list.iter()
        .filter(|ots| ots["iOTSID"].as_i64() == Some(7))
        .filter_map(|ots| {
            let ot_id = ots["iOTID"].as_i64()?;
            let ot = ot_map.get(&ot_id)?;
            if !ot["Active"].as_bool().unwrap_or(false) { return None; }
            let name = ot["Names"].as_array().and_then(|names|
                names.iter().find(|n| n["CultureCode"].as_str() == Some("en-us"))
                    .and_then(|n| n["Name"].as_str())
            ).unwrap_or("").to_string();
            let paused_till_raw = ots["pausedTill"].as_str().unwrap_or(SENTINEL);
            // Only treat as paused if pausedTill is present and in the future
            let now_iso = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S").to_string();
            let paused_till = if paused_till_raw == SENTINEL || paused_till_raw.is_empty() || paused_till_raw <= now_iso.as_str() {
                Value::Null
            } else {
                json!(paused_till_raw)
            };
            Some(json!({
                "order_type_id":   ot_id,
                "name":            name,
                "alias":           ots["sAlias"],
                "is_active":       ots["bActive"],
                "is_paused":       paused_till != Value::Null,
                "paused_till":     paused_till,
                "future_orders":   ots["bFutureOrders"],
                "wait_time_minutes": ots["iWaitTim"],
                "limited_hours_start_minute": ots["iStartMin"],
                "limited_hours_end_minute":   ots["iEndMin"],
            }))
        }).collect();

    let tpops: Vec<Value> = data2_inner["ThirdPartyOrderProviders"].as_array()
        .unwrap_or(&vec![]).iter().map(|t| {
            // A provider is paused only when PausedTill is a real FUTURE date — the
            // unpaused sentinel is a past date (e.g. 2020-01-01). The ISPAUSED flag
            // is unreliable (reads true for non-paused providers), so don't use it.
            let pt_raw = t["PausedTill"].as_str().unwrap_or(SENTINEL);
            let now_iso = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S").to_string();
            let paused_till = if pt_raw == SENTINEL || pt_raw.is_empty() || pt_raw <= now_iso.as_str() {
                Value::Null
            } else {
                json!(pt_raw)
            };
            json!({
                "provider_id":          t["TPOPID"],
                "name":                 t["Nam"],
                "ordering_provider_id": t["OPAID"],
                "is_paused":            paused_till != Value::Null,
                "paused_till":          paused_till,
                "has_pause_feature":    t["HSPaus"].as_bool().unwrap_or(false),
                "has_pause_until":      t["HSPausTil"].as_bool().unwrap_or(false),
                "show_pause":           t["SHOWPAUS"].as_bool().unwrap_or(false),
                "main_store_id":        t["MSID"],
                "virtual_store_id":     t["VSID"],
                "virtual_store_name":   t["VSNam"],
            })
        }).collect();

    // ── Holiday Hours ─────────────────────────────────────────────────────────
    // Lenient: a store with no holidays legitimately returns an empty payload,
    // so default to [] — but still auth-check the response.
    let holiday_outer = pos_check_response(holiday_res, "Holiday hours").await?;
    let holiday_data: Value = serde_json::from_str(
        holiday_outer["data"].as_str().unwrap_or("[]")
    ).unwrap_or(json!([]));

    Ok(json!({
        "store_hours": store_hours,
        "online_availability": {
            "order_types": order_types,
            "third_party_providers": tpops,
        },
        "holiday_hours": holiday_data,
    }))
}

/// Fleet scan: find stores with an active "pause" today — online ordering
/// paused, a third-party (TPOP) provider paused, or a holiday-hours entry
/// covering today (a store-hour change). Iterates every store (auto-fetching
/// cookies as needed) and emits `pos-pause-scan-progress` per store. Returns
/// `{ date, stores: [ { store_key, label, online_pauses, tpop_pauses, holiday_today } ] }`.
#[tauri::command]
pub async fn pos_find_active_pauses(app: AppHandle, stores: Vec<Value>) -> Result<Value, String> {
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    let today = Local::now().format("%Y-%m-%d").to_string();
    let total = stores.len() as u32;
    let completed: Arc<TokioMutex<u32>> = Arc::new(TokioMutex::new(0));
    let results:   Arc<TokioMutex<Vec<Value>>> = Arc::new(TokioMutex::new(Vec::new()));
    let sem = Arc::new(Semaphore::new(8));

    let mut handles = Vec::new();
    for s in stores.into_iter() {
        let store_key = s["store_key"].as_str().unwrap_or("").to_string();
        let label     = s["label"].as_str().unwrap_or(&store_key).to_string();
        if store_key.is_empty() { continue; }

        let sem       = sem.clone();
        let completed = completed.clone();
        let results   = results.clone();
        let app       = app.clone();
        let today     = today.clone();

        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.expect("sem");

            // Ensure cookies for this store (same pattern as the bulk commands).
            let mut session = get_pos_session_for(Some(&store_key));
            if session.is_err() {
                let _ = pos_auto_fetch_cookies(None, Some(store_key.clone())).await;
                session = get_pos_session_for(Some(&store_key));
            }

            let mut error: Option<String> = None;
            if let Ok((ejs, lp, eakj)) = session {
                match fetch_pos_store_data(&store_key, &ejs, &lp, &eakj).await {
                    Ok(data) => {
                        let empty: Vec<Value> = vec![];
                        let online: Vec<Value> = data["online_availability"]["order_types"].as_array().unwrap_or(&empty).iter()
                            .filter(|o| o["is_paused"].as_bool().unwrap_or(false))
                            .map(|o| json!({ "name": o["name"], "paused_till": o["paused_till"] }))
                            .collect();
                        let tpop: Vec<Value> = data["online_availability"]["third_party_providers"].as_array().unwrap_or(&empty).iter()
                            .filter(|t| t["is_paused"].as_bool().unwrap_or(false))
                            .map(|t| json!({ "name": t["name"], "paused_till": t["paused_till"] }))
                            .collect();
                        let holiday: Vec<Value> = data["holiday_hours"].as_array().unwrap_or(&empty).iter()
                            .filter(|h| h["ITHR"].as_str() == Some(today.as_str()) && h["HID"].as_i64().unwrap_or(1) != 1)
                            .map(|h| json!({ "status": h["HID"], "note": h["THRINFO"] }))
                            .collect();

                        if !online.is_empty() || !tpop.is_empty() || !holiday.is_empty() {
                            results.lock().await.push(json!({
                                "store_key":     store_key.clone(),
                                "label":         label.clone(),
                                "online_pauses": online,
                                "tpop_pauses":   tpop,
                                "holiday_today": holiday,
                            }));
                        }
                    }
                    Err(e) => { error = Some(e); }
                }
            } else {
                error = Some("No POS session".into());
            }

            let done = { let mut c = completed.lock().await; *c += 1; *c };
            let _ = app.emit("pos-pause-scan-progress", json!({
                "completed": done, "total": total,
                "store_key": store_key, "label": label, "error": error,
            }));
        }));
    }

    for h in handles { let _ = h.await; }
    let out = results.lock().await.clone();
    Ok(json!({ "date": today, "stores": out }))
}

/// Save the 7-day store hours schedule.
/// `hours` is an array of clean hour objects from the frontend.
#[tauri::command]
pub async fn pos_save_store_hours(store_key: String, hours: Vec<Value>) -> Result<SimpleResult, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();

    // Transform clean format → POS format
    let pos_hours: Vec<Value> = hours.iter().map(|h| {
        json!({
            "WDNID":   h["weekday_id"],
            "OPNMIN":  h["store_open_minute"],
            "COSMIN":  h["store_close_minute"],
            "ORDSMIN": h["online_start_minute"],
            "ORDEMIN": h["online_end_minute"],
            "SSMIN":   h["staffing_start_minute"],
            "SEMIN":   h["staffing_end_minute"],
            "AISTMIN": h["ai_start_minute"],
            "AIENDMIN":h["ai_end_minute"],
            "TPSTMIN": h["third_party_start_minute"],
            "TPENDMIN":h["third_party_end_minute"],
        })
    }).collect();

    let payload = json!({ "hours": pos_hours, "history": [] });
    let body = format!("storeKey={}&data={}", store_key,
        urlencoding::encode(&payload.to_string()));

    let resp = add_pos_headers(
        client.post(format!("{}/Settings/BO_ST_STH_EDT_Save", POS_BASE)), &cookie
    )
    .body(body)
    .send()
    .await;
    pos_save_result(resp, "Save store hours").await
}

/// Save online availability for one or more order types.
/// `payload` matches the POS AD_Online_Availability_Save body shape.
#[tauri::command]
pub async fn pos_save_online_availability(store_key: String, payload: Value) -> Result<SimpleResult, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();

    let body = format!("storeKey={}&data={}", store_key,
        urlencoding::encode(&payload.to_string()));

    let resp = add_pos_headers(
        client.post(format!("{}/Adora/AD_Online_Availability_Save", POS_BASE)), &cookie
    )
    .body(body)
    .send()
    .await;
    pos_save_result(resp, "Save online availability").await
}

/// Interpret a POS save (POST) response: detect an expired session so the
/// frontend re-authenticates and retries, otherwise report the `Success` flag.
async fn pos_save_result(
    resp: Result<reqwest::Response, reqwest::Error>, label: &str,
) -> Result<SimpleResult, String> {
    let resp = resp.map_err(|e| format!("{label} failed: {e}"))?;
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(format!("{label}: session expired (HTTP {status})"));
    }
    let raw = resp.text().await.map_err(|e| format!("{label}: read response failed: {e}"))?;
    if raw.trim_start().starts_with('<') {
        return Err(format!("{label}: session expired (login redirect)"));
    }
    let result: Value = serde_json::from_str(&raw).unwrap_or(json!({ "raw": raw }));
    let success = result["Success"].as_bool().unwrap_or(false);
    Ok(SimpleResult { success, message: format!("HTTP {status} — {result}") })
}

/// Pause or resume a third-party delivery provider.
/// `payload` matches the POS AD_TPOP_Availability_Save body shape.
#[tauri::command]
pub async fn pos_save_tpop_availability(store_key: String, payload: Value) -> Result<SimpleResult, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();

    let body = format!("storeKey={}&data={}", store_key,
        urlencoding::encode(&payload.to_string()));

    let resp = add_pos_headers(
        client.post(format!("{}/Adora/AD_TPOP_Availability_Save", POS_BASE)), &cookie
    )
    .body(body)
    .send()
    .await;
    pos_save_result(resp, "Save TPOP availability").await
}

/// Save holiday / special hours entries.
/// `payload` is an array of holiday entries in POS format.
#[tauri::command]
pub async fn pos_save_holiday_hours(store_key: String, payload: Value) -> Result<SimpleResult, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();

    let body = format!("storeKey={}&hhr={}", store_key,
        urlencoding::encode(&payload.to_string()));

    let resp = add_pos_headers(
        client.post(format!("{}/Settings/BO_ST_HHR_EDT_Save", POS_BASE)), &cookie
    )
    .body(body)
    .send()
    .await;
    pos_save_result(resp, "Save holiday hours").await
}


// ── Item / Modifier Availability ─────────────────────────────────────────────

fn pos_ts() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

/// List all menu items for the given store.
/// The `data` field is a JSON-encoded string — parse it before indexing.
#[tauri::command]
pub async fn pos_list_menu_items(store_key: String) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    let url = format!("{}/BackOffice/bodata/?ptg=MN_ITM&storeKey={}&_={}", POS_BASE, store_key, pos_ts());
    let resp = add_pos_headers(client.get(&url), &cookie)
        .send().await.map_err(|e| format!("List items network error: {e}"))?;
    let status = resp.status();
    let raw = resp.text().await.map_err(|e| format!("List items read error: {e}"))?;
    let outer: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("List items parse error (HTTP {status}): {e}"))?;
    if !outer["Success"].as_bool().unwrap_or(true) {
        return Err(format!("bodata MN_ITM Success=false: {}", outer["Message"].as_str().unwrap_or("unknown")));
    }
    // `data` is a JSON string — parse it.
    let data_str = outer["data"].as_str().unwrap_or("{}");
    let inner: Value = serde_json::from_str(data_str)
        .map_err(|e| format!("List items inner parse error: {e}"))?;
    match inner["Data"].as_array() {
        Some(_) => Ok(inner["Data"].clone()),
        None    => Err(format!("bodata MN_ITM: Data array missing — inner keys: {}", inner)),
    }
}

/// List all modifiers for the given store.
/// The `data` field is a JSON-encoded string — parse it before indexing.
#[tauri::command]
pub async fn pos_list_modifiers(store_key: String) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    let url = format!("{}/BackOffice/bodata/?ptg=MN_MOD&storeKey={}&_={}", POS_BASE, store_key, pos_ts());
    let resp = add_pos_headers(client.get(&url), &cookie)
        .send().await.map_err(|e| format!("List modifiers network error: {e}"))?;
    let status = resp.status();
    let raw = resp.text().await.map_err(|e| format!("List modifiers read error: {e}"))?;
    let outer: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("List modifiers parse error (HTTP {status}): {e}"))?;
    if !outer["Success"].as_bool().unwrap_or(true) {
        return Err(format!("bodata MN_MOD Success=false: {}", outer["Message"].as_str().unwrap_or("unknown")));
    }
    // `data` is a JSON string — parse it.
    let data_str = outer["data"].as_str().unwrap_or("{}");
    let inner: Value = serde_json::from_str(data_str)
        .map_err(|e| format!("List modifiers inner parse error: {e}"))?;
    match inner["Data"].as_array() {
        Some(_) => Ok(inner["Data"].clone()),
        None    => Err(format!("bodata MN_MOD: Data array missing — inner keys: {}", inner)),
    }
}

/// Fetch full availability + pricing detail for one menu item.
/// `data` may be a JSON-encoded string — parse it if so.
#[tauri::command]
pub async fn pos_get_item_availability(store_key: String, iid: i64) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    let resp = add_pos_headers(
        client.get(format!("{}/MenuSettings/BO_MN_ITM_AVAL_Get/?iid={}&_={}", POS_BASE, iid, pos_ts())),
        &cookie,
    ).send().await;
    // `data` may be a JSON-encoded string or an object; pos_read_data handles both
    // and detects an expired session.
    pos_read_data(resp, "Get item availability").await
}

/// Save item availability, pricing, and per-size modifier states.
/// `payload` is the inner object — Rust stringifies + URL-encodes it as `avl=`.
#[tauri::command]
pub async fn pos_save_item_availability(store_key: String, payload: Value) -> Result<SimpleResult, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    let body = format!("avl={}", urlencoding::encode(&payload.to_string()));
    let resp = add_pos_headers(
        client.post(format!("{}/MenuSettings/BO_MN_ITM_AVAL_Save", POS_BASE)), &cookie,
    ).body(body).send().await;
    pos_save_result(resp, "Save item availability").await
}

/// Fetch current availability state for one modifier.
/// The API returns `data` as a JSON string — this command parses it before returning.
#[tauri::command]
pub async fn pos_get_modifier_availability(store_key: String, mid: i64) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    let resp = add_pos_headers(
        client.get(format!("{}/MenuSettings/BO_MN_MOD_AVAL_Get/?mid={}&_={}", POS_BASE, mid, pos_ts())),
        &cookie,
    ).send().await;
    pos_read_data(resp, "Get modifier availability").await
}

/// Save modifier availability (ACT + AVAL).
/// `payload` is the inner MOD object — sent as `mod=<url-encoded JSON>`.
#[tauri::command]
pub async fn pos_save_modifier_availability(store_key: String, payload: Value) -> Result<SimpleResult, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    let body = format!("mod={}", urlencoding::encode(&payload.to_string()));
    let resp = add_pos_headers(
        client.post(format!("{}/MenuSettings/BO_MN_MOD_AVAL_Save", POS_BASE)), &cookie,
    ).body(body).send().await;
    pos_save_result(resp, "Save modifier availability").await
}

// ── Fundraisers ───────────────────────────────────────────────────────────────

/// Parse the wrapped `/api/data/cache` response and pull just the Fundraisers
/// array. Each fundraiser uses compact keys (f1..f14); we project them to a
/// stable, named schema for the frontend.
/// Parse a date that may be ISO ("2023-10-24T00:00:00") or M/D/YYYY ("5/18/2026",
/// non-zero-padded). Manual split avoids chrono's strict %m/%d padding.
fn parse_loose_date(s: &str) -> Option<chrono::NaiveDate> {
    let s = s.trim();
    if s.is_empty() { return None; }
    // ISO: take the YYYY-MM-DD prefix.
    if s.len() >= 10 && s.as_bytes()[4] == b'-' {
        if let Ok(d) = chrono::NaiveDate::parse_from_str(&s[..10], "%Y-%m-%d") { return Some(d); }
    }
    // M/D/YYYY or MM/DD/YYYY.
    let p: Vec<&str> = s.split('/').collect();
    if p.len() == 3 {
        if let (Ok(m), Ok(d), Ok(y)) = (p[0].trim().parse::<u32>(), p[1].trim().parse::<u32>(), p[2].trim().parse::<i32>()) {
            return chrono::NaiveDate::from_ymd_opt(y, m, d);
        }
    }
    None
}

/// A fundraiser's window [start,end] overlaps the requested range [sd,ed].
/// Unparseable endpoints are treated as open (included), so all-time still works.
fn fundraiser_in_range(f: &Value, sd: &str, ed: &str) -> bool {
    let rs = parse_loose_date(sd);
    let re = parse_loose_date(ed);
    if rs.is_none() && re.is_none() { return true; }
    let fs = f["start"].as_str().and_then(parse_loose_date);
    let fe = f["end"].as_str().and_then(parse_loose_date);
    let after_start = match (fe, rs) { (Some(fe), Some(rs)) => fe >= rs, _ => true };
    let before_end  = match (fs, re) { (Some(fs), Some(re)) => fs <= re, _ => true };
    after_start && before_end
}

fn project_fundraisers(cache_data_str: &str) -> Vec<Value> {
    let inner: Value = match serde_json::from_str(cache_data_str) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let arr = match inner["Fundraisers"].as_array() {
        Some(a) => a,
        None => return Vec::new(),
    };
    arr.iter().map(|f| json!({
        "id":         f["f1"],
        "level_id":   f["f2"],
        "name":       f["f3"],
        "start":      f["f4"],
        "end":        f["f5"],
        "is_open":    f["f6"],
        "is_active":  f["f7"],
        "comment":    f["f8"],
        "is_fcf":     f["f9"],
        "is_scf":     f["f10"],
        "extra_a":    f["f11"],
        "extra_b":    f["f12"],
        "is_oo":      f["f13"],
        "code":       f["f14"],
    })).collect()
}

async fn fetch_fundraisers_for(client: &reqwest::Client, cookie: &str, store_key: &str) -> Result<Vec<Value>, String> {
    let url = format!("{}/api/data/cache?storeKey={}", POS_BASE, store_key);
    let resp = add_pos_headers(client.get(&url), cookie).send().await
        .map_err(|e| format!("Cache fetch failed: {e}"))?;
    let outer: Value = resp.json().await.map_err(|e| format!("Cache parse failed: {e}"))?;
    let inner_str = outer["data"].as_str().unwrap_or("{}");
    Ok(project_fundraisers(inner_str))
}

async fn fetch_fundraiser_config_for(client: &reqwest::Client, cookie: &str, store_key: &str, fundraiser_id: i64) -> Result<Value, String> {
    let now = chrono::Utc::now().timestamp_millis();
    let url = format!(
        "{}/Marketing/BO_MK_FUN_ADDEDT_Get/?id={}&storeKey={}&_={}",
        POS_BASE, fundraiser_id, store_key, now
    );
    let resp = add_pos_headers(client.get(&url), cookie).send().await
        .map_err(|e| format!("Config fetch failed: {e}"))?;
    let outer: Value = resp.json().await.map_err(|e| format!("Config parse failed: {e}"))?;
    let inner: Value = serde_json::from_str(outer["data"].as_str().unwrap_or("{}"))
        .map_err(|e| format!("Config inner parse failed: {e}"))?;
    Ok(inner)
}

async fn fetch_fundraiser_report_for(
    client: &reqwest::Client, cookie: &str, _store_key: &str,
    fundraiser_id: i64, sd: &str, ed: &str,
) -> Result<Value, String> {
    let rp_inner = format!(
        r#"{{"RID":150001,"PID":0,"SD":"{}","ED":"{}","FIL":"{}"}}"#,
        sd, ed, fundraiser_id
    );
    let body = json!({ "rp": rp_inner }).to_string();
    let url = format!("{}/Report/BO_RP_Load", POS_BASE);
    let resp = client.post(&url)
        .header("Cookie", cookie)
        .header("accept", "application/json, text/javascript, */*; q=0.01")
        .header("accept-language", "en-US,en;q=0.9")
        .header("content-type", "application/json")
        .header("referer", "https://pos.example-oms.com/BackOffice")
        .header("x-requested-with", "XMLHttpRequest")
        .header("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .body(body)
        .send().await
        .map_err(|e| format!("Report fetch failed: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("Report read failed: {e}"))?;
    let outer: Value = serde_json::from_str(&text)
        .map_err(|e| format!("Report parse failed (HTTP {status}): {e} — body[0..200]={}", &text.chars().take(200).collect::<String>()))?;
    let inner: Value = serde_json::from_str(outer["data"].as_str().unwrap_or("{}"))
        .map_err(|e| format!("Report inner parse failed: {e}"))?;
    Ok(inner)
}

#[tauri::command]
pub async fn pos_get_fundraisers(store_key: String) -> Result<Vec<Value>, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    fetch_fundraisers_for(&client, &cookie, &store_key).await
}

#[tauri::command]
pub async fn pos_get_fundraiser_config(store_key: String, fundraiser_id: i64) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    fetch_fundraiser_config_for(&client, &cookie, &store_key, fundraiser_id).await
}

#[tauri::command]
pub async fn pos_get_fundraiser_report(
    store_key: String, fundraiser_id: i64, sd: String, ed: String,
) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    fetch_fundraiser_report_for(&client, &cookie, &store_key, fundraiser_id, &sd, &ed).await
}

/// Bulk fetch for ALL provided stores in parallel (concurrency-limited).
/// Emits `"fundraiser-bulk-progress"` events { completed, total, store_key, store_label, success, message }.
/// Returns aggregated result: { store_key -> { fundraisers: [...], reports: [{id, name, report}] } }
#[tauri::command]
pub async fn pos_bulk_fundraisers(
    app: AppHandle,
    stores: Vec<Value>,   // [{"store_key": "...", "label": "3682 Garland"}]
    sd: String,
    ed: String,
) -> Result<Value, String> {
    use std::sync::Arc;
    use tokio::sync::{Mutex as TokioMutex, Semaphore};

    let total = stores.len();
    let completed: Arc<TokioMutex<usize>> = Arc::new(TokioMutex::new(0));
    let aggregated: Arc<TokioMutex<serde_json::Map<String, Value>>> = Arc::new(TokioMutex::new(serde_json::Map::new()));
    let sem = Arc::new(Semaphore::new(8));
    let client = reqwest::Client::new();

    let mut handles = Vec::with_capacity(total);
    for s in stores.into_iter() {
        let store_key = s["store_key"].as_str().unwrap_or("").to_string();
        let label = s["label"].as_str().unwrap_or(&store_key).to_string();
        if store_key.is_empty() { continue; }

        let sem = sem.clone();
        let completed = completed.clone();
        let aggregated = aggregated.clone();
        let app = app.clone();
        let client = client.clone();
        let sd = sd.clone();
        let ed = ed.clone();

        let h = tokio::spawn(async move {
            let _permit = sem.acquire().await.expect("semaphore closed");

            let mut store_payload = json!({
                "store_key": store_key,
                "label": label,
                "fundraisers": Value::Array(vec![]),
                "reports": Value::Array(vec![]),
                "error": Value::Null,
            });

            log_to_file("info", &format!("bulk_fundraisers: start store_key={store_key} label={label}"));

            // If no cached session, fetch cookies via cloud bearer (same path as selectStore retry).
            let mut session = get_pos_session_for(Some(&store_key));
            if session.is_err() {
                log_to_file("info", &format!("bulk_fundraisers: no cookies for {store_key} — auto-fetching"));
                let r = pos_auto_fetch_cookies(None, Some(store_key.clone())).await;
                if !r.success {
                    log_to_file("warn", &format!("bulk_fundraisers: auto-fetch failed for {store_key} — {}", r.message));
                }
                session = get_pos_session_for(Some(&store_key));
            }
            match session {
                Ok((ejs, lp, eakj)) => {
                    log_to_file("info", &format!("bulk_fundraisers: store_key={store_key} ejs_len={} lp_len={} eakj_len={}", ejs.len(), lp.len(), eakj.len()));
                    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
                    match fetch_fundraisers_for(&client, &cookie, &store_key).await {
                        Ok(funds) => {
                            // True time-range filter: keep only fundraisers whose active
                            // window overlaps [sd, ed] (the report has no per-order dates,
                            // but every order falls within the fundraiser's window).
                            let funds: Vec<Value> = funds.into_iter()
                                .filter(|f| fundraiser_in_range(f, &sd, &ed)).collect();
                            let mut reports = Vec::new();
                            for f in &funds {
                                if let Some(id) = f["id"].as_i64() {
                                    match fetch_fundraiser_report_for(&client, &cookie, &store_key, id, &sd, &ed).await {
                                        Ok(rep) => reports.push(json!({
                                            "id":   id,
                                            "name": f["name"],
                                            "report": rep,
                                        })),
                                        Err(e) => reports.push(json!({
                                            "id":   id,
                                            "name": f["name"],
                                            "error": e,
                                        })),
                                    }
                                }
                            }
                            store_payload["fundraisers"] = Value::Array(funds);
                            store_payload["reports"] = Value::Array(reports);
                        }
                        Err(e) => { store_payload["error"] = json!(e); }
                    }
                }
                Err(e) => { store_payload["error"] = json!(e); }
            }

            // Record
            {
                let mut agg = aggregated.lock().await;
                agg.insert(store_key.clone(), store_payload.clone());
            }
            let mut c = completed.lock().await;
            *c += 1;
            let success = store_payload["error"].is_null();
            let message = if success {
                format!("{} fundraiser(s)", store_payload["fundraisers"].as_array().map(|a| a.len()).unwrap_or(0))
            } else {
                store_payload["error"].as_str().unwrap_or("error").to_string()
            };
            let _ = app.emit("fundraiser-bulk-progress", json!({
                "completed":  *c,
                "total":      total,
                "store_key":  store_key,
                "store_label": label,
                "success":    success,
                "message":    message,
            }));
        });
        handles.push(h);
    }

    for h in handles { let _ = h.await; }

    let agg = aggregated.lock().await;
    Ok(json!(serde_json::Value::Object(agg.clone())))
}

// ── Coupons / Discounts ───────────────────────────────────────────────────────

fn pick_locale_text(arr: &Value, prefer: &str) -> String {
    if let Some(list) = arr.as_array() {
        if let Some(m) = list.iter().find(|x| x["cuc"].as_str() == Some(prefer)) {
            return m["txt"].as_str().unwrap_or("").to_string();
        }
        if let Some(first) = list.first() {
            return first["txt"].as_str().unwrap_or("").to_string();
        }
    }
    String::new()
}

fn project_coupons_and_codes(cache_data_str: &str) -> Value {
    let inner: Value = match serde_json::from_str(cache_data_str) {
        Ok(v) => v,
        Err(_) => return json!({ "coupons": [], "codes": [], "discount_reasons": [], "category_totals": {} }),
    };

    let coupons: Vec<Value> = inner["Coupons"].as_array().cloned().unwrap_or_default().iter().map(|c| {
        json!({
            "id":         c["c1"],
            "type":       c["c2"],
            "name":       pick_locale_text(&c["c30"], "en-US"),
            "min_amount": c["c4"],
            "max_amount": c["c5"],
            "value":      c["c6"],
            "color":      c["c7"],
            "discount_type": c["c8"],
            "is_active":  c["c28"],
            "auto_apply": c["c9"],
            "is_loyalty": c["c10"],
            "is_online":  c["c15"],
            "start_date": c["c26"],
            "end_date":   c["c27"],
            "limit_per_order": c["c19"],
            "category_id": c["c21"],
        })
    }).collect();

    let codes: Vec<Value> = inner["CouponCodes"].as_array().cloned().unwrap_or_default().iter().map(|cc| {
        json!({
            "coupon_id":  cc["c1"],
            "code":       cc["c2"],
            "expiry":     cc["c3"],
            "extra":      cc["c4"],
            "scope":      cc["c5"],
            "category":   cc["c6"],
        })
    }).collect();

    let mut category_totals = serde_json::Map::new();
    for cc in &codes {
        let cat = cc["category"].as_str().unwrap_or("Unknown").to_string();
        let n = category_totals.entry(cat).or_insert(json!(0));
        *n = json!(n.as_i64().unwrap_or(0) + 1);
    }

    let discount_reasons: Vec<Value> = inner["ManagerDiscountReasons"].as_array().cloned().unwrap_or_default().iter().map(|m| {
        json!({
            "id":      m["m1"],
            "name":    pick_locale_text(&m["m2"], "en-US"),
            "gl_code": m["m3"],
        })
    }).collect();

    json!({
        "coupons":          coupons,
        "codes":            codes,
        "discount_reasons": discount_reasons,
        "category_totals":  category_totals,
    })
}

#[tauri::command]
pub async fn pos_get_coupons(store_key: String) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    let url = format!("{}/api/data/cache?storeKey={}", POS_BASE, store_key);
    let resp = add_pos_headers(client.get(&url), &cookie).send().await
        .map_err(|e| format!("Cache fetch failed: {e}"))?;
    let outer: Value = resp.json().await.map_err(|e| format!("Cache parse failed: {e}"))?;
    let inner_str = outer["data"].as_str().unwrap_or("{}");
    Ok(project_coupons_and_codes(inner_str))
}

/// Generic report runner — RID maps to:
///   150024 Late Coupons · 150062 Manager · 150094 Analysis · 150095 Employee · 150113 Single Use
#[tauri::command]
pub async fn pos_get_discount_report(
    store_key: String, rid: i64, sd: String, ed: String,
) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let rp_inner = format!(
        r#"{{"RID":{},"PID":1,"SD":"{}","ED":"{}","FIL":"{{}}"}}"#,
        rid, sd, ed
    );
    let body = json!({ "rp": rp_inner }).to_string();
    let client = reqwest::Client::new();
    let url = format!("{}/Report/BO_RP_Load", POS_BASE);
    let resp = client.post(&url)
        .header("Cookie", &cookie)
        .header("accept", "application/json, text/javascript, */*; q=0.01")
        .header("accept-language", "en-US,en;q=0.9")
        .header("content-type", "application/json")
        .header("referer", "https://pos.example-oms.com/BackOffice")
        .header("x-requested-with", "XMLHttpRequest")
        .header("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .body(body)
        .send().await
        .map_err(|e| format!("Report fetch failed: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("Report read failed: {e}"))?;
    let outer: Value = serde_json::from_str(&text)
        .map_err(|e| format!("Report parse failed (HTTP {status}): {e} — body[0..200]={}", &text.chars().take(200).collect::<String>()))?;
    let inner: Value = serde_json::from_str(outer["data"].as_str().unwrap_or("{}"))
        .map_err(|e| format!("Report inner parse failed: {e}"))?;
    Ok(inner)
}

// ── Orders / coupon usage aggregation ─────────────────────────────────────────

fn parse_inner_string<T: for<'de> serde::Deserialize<'de>>(s: &str) -> Result<T, String> {
    serde_json::from_str(s).map_err(|e| format!("inner JSON parse: {e}"))
}

async fn fetch_order_list_day(client: &reqwest::Client, cookie: &str, store_key: &str, date_mdy: &str) -> Result<Vec<Value>, String> {
    let now = chrono::Utc::now().timestamp_millis();
    let url = format!(
        "{}/Adora/AD_Order_List_Get?BD={}&SID=0&storeKey={}&_={}",
        POS_BASE, urlencoding::encode(date_mdy), store_key, now
    );
    let resp = add_pos_headers(client.get(&url), cookie).send().await
        .map_err(|e| format!("Order list fetch: {e}"))?;
    let outer: Value = resp.json().await.map_err(|e| format!("Order list parse: {e}"))?;
    if !outer["Success"].as_bool().unwrap_or(false) {
        return Err(format!("Order list not successful: {}", outer));
    }
    let raw = outer["Orders"].as_str().unwrap_or("[]");
    let list: Vec<Value> = parse_inner_string(raw)?;
    Ok(list)
}

async fn fetch_order_detail(client: &reqwest::Client, cookie: &str, store_key: &str, order_id: i64) -> Result<Value, String> {
    let now = chrono::Utc::now().timestamp_millis();
    let url = format!(
        "{}/OrderEntry/GL_Order_Get?OID={}&LOC=false&storeKey={}&_={}",
        POS_BASE, order_id, store_key, now
    );
    let resp = add_pos_headers(client.get(&url), cookie).send().await
        .map_err(|e| format!("Order detail fetch: {e}"))?;
    let outer: Value = resp.json().await.map_err(|e| format!("Order detail parse: {e}"))?;
    if !outer["Success"].as_bool().unwrap_or(false) {
        return Err(format!("Order detail not successful: {}", outer));
    }
    let raw = outer["ORD"].as_str().unwrap_or("{}");
    let ord: Value = parse_inner_string(raw)?;
    Ok(ord)
}

#[tauri::command]
pub async fn pos_get_order_list_day(store_key: String, date_mdy: String) -> Result<Vec<Value>, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    fetch_order_list_day(&client, &cookie, &store_key, &date_mdy).await
}

#[tauri::command]
pub async fn pos_get_order_detail(store_key: String, order_id: i64) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    fetch_order_detail(&client, &cookie, &store_key, order_id).await
}

/// Loop business days in [sd_iso, ed_iso], fetch order lists, then concurrently
/// fetch order details for discounted orders. Returns aggregated coupon usage.
/// Emits `"coupon-usage-progress"` events: { phase, completed, total, message }.
#[tauri::command]
pub async fn pos_aggregate_coupon_usage(
    app: AppHandle,
    store_key: String,
    sd_iso: String, // "YYYY-MM-DD"
    ed_iso: String,
) -> Result<Value, String> {
    use std::sync::Arc;
    use tokio::sync::{Mutex as TokioMutex, Semaphore};

    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = Arc::new(pos_cookie_header(&ejs, &lp, &eakj));
    let client = reqwest::Client::new();

    let sd = NaiveDate::parse_from_str(&sd_iso, "%Y-%m-%d").map_err(|e| format!("Bad start date: {e}"))?;
    let ed = NaiveDate::parse_from_str(&ed_iso, "%Y-%m-%d").map_err(|e| format!("Bad end date: {e}"))?;
    if ed < sd { return Err("End date before start date".into()); }

    // Phase 1: collect order summaries across days
    let mut day = sd;
    let mut days_total = 0u32;
    let mut tmp = sd;
    while tmp <= ed { days_total += 1; tmp += ChronoDuration::days(1); }

    let mut all_orders: Vec<Value> = Vec::new();
    let mut day_idx = 0u32;
    while day <= ed {
        day_idx += 1;
        let mdy = format!("{}/{}/{}", day.month(), day.day(), day.year());
        let _ = app.emit("coupon-usage-progress", json!({
            "phase":     "list",
            "completed": day_idx,
            "total":     days_total,
            "message":   format!("Day {}/{}: {}", day_idx, days_total, mdy),
        }));
        match fetch_order_list_day(&client, &cookie, &store_key, &mdy).await {
            Ok(mut list) => all_orders.append(&mut list),
            Err(e) => log_to_file("warn", &format!("coupon_usage: list {mdy} failed — {e}")),
        }
        day += ChronoDuration::days(1);
    }

    let orders_total = all_orders.len();
    let discounted: Vec<&Value> = all_orders.iter()
        .filter(|o| o["Discount"].as_f64().unwrap_or(0.0) > 0.0)
        .collect();
    let discount_total: f64 = all_orders.iter().map(|o| o["Discount"].as_f64().unwrap_or(0.0)).sum();
    let gross_revenue:  f64 = all_orders.iter().map(|o| o["OrderTotal"].as_f64().unwrap_or(0.0)).sum();
    let net_revenue:    f64 = all_orders.iter().map(|o| o["Total"].as_f64().unwrap_or(0.0)).sum();

    // Phase 2: fetch detail for discounted orders, concurrent
    let detail_total = discounted.len();
    let sem = Arc::new(Semaphore::new(8));
    let agg: Arc<TokioMutex<serde_json::Map<String, Value>>> = Arc::new(TokioMutex::new(serde_json::Map::new()));
    let completed = Arc::new(TokioMutex::new(0usize));
    let mut handles = Vec::with_capacity(detail_total);
    for o in &discounted {
        let oid = match o["OrderID"].as_i64() { Some(v) => v, None => continue };
        let sk = store_key.clone();
        let cookie = cookie.clone();
        let client = client.clone();
        let agg = agg.clone();
        let completed = completed.clone();
        let sem = sem.clone();
        let app = app.clone();

        let h = tokio::spawn(async move {
            let _p = sem.acquire().await.expect("sem");
            let res = fetch_order_detail(&client, &cookie, &sk, oid).await;
            match res {
                Ok(ord) => {
                    if let Some(coups) = ord["OrderCoupons"].as_array() {
                        let mut a = agg.lock().await;
                        for c in coups {
                            let cid  = c["CouponID"].as_i64().unwrap_or(0);
                            let code = c["CouponCode"].as_str().unwrap_or("").to_string();
                            let amt  = c["Amount"].as_f64().unwrap_or(0.0);
                            let emp  = c["EmployeeName"].as_str().unwrap_or("").to_string();
                            let removed = c["IsRemoved"].as_bool().unwrap_or(false);
                            if removed { continue; }
                            let key = cid.to_string();
                            let entry = a.entry(key).or_insert_with(|| json!({
                                "coupon_id":   cid,
                                "count":       0,
                                "amount":      0.0,
                                "orders":      Value::Array(vec![]),
                                "by_employee": serde_json::Map::new(),
                                "by_code":     serde_json::Map::new(),
                            }));
                            let count_new  = entry["count"].as_i64().unwrap_or(0) + 1;
                            let amount_new = entry["amount"].as_f64().unwrap_or(0.0) + amt;
                            entry["count"]  = json!(count_new);
                            entry["amount"] = json!(amount_new);
                            let orders_arr = entry["orders"].as_array_mut().unwrap();
                            if !orders_arr.iter().any(|x| x.as_i64() == Some(oid)) {
                                orders_arr.push(json!(oid));
                            }
                            // Employee tally
                            let by_emp = entry["by_employee"].as_object_mut().unwrap();
                            let e_entry = by_emp.entry(emp).or_insert(json!({"count":0,"amount":0.0}));
                            let ec = e_entry["count"].as_i64().unwrap_or(0) + 1;
                            let ea = e_entry["amount"].as_f64().unwrap_or(0.0) + amt;
                            e_entry["count"]  = json!(ec);
                            e_entry["amount"] = json!(ea);
                            // Per-code tally (empty string = "(no code)")
                            let code_key = if code.is_empty() { "(no code)".to_string() } else { code };
                            let by_code = entry["by_code"].as_object_mut().unwrap();
                            let c_entry = by_code.entry(code_key).or_insert(json!({"count":0,"amount":0.0,"orders":Value::Array(vec![])}));
                            let cc_n = c_entry["count"].as_i64().unwrap_or(0) + 1;
                            let cc_a = c_entry["amount"].as_f64().unwrap_or(0.0) + amt;
                            c_entry["count"]  = json!(cc_n);
                            c_entry["amount"] = json!(cc_a);
                            let cc_orders = c_entry["orders"].as_array_mut().unwrap();
                            if !cc_orders.iter().any(|x| x.as_i64() == Some(oid)) {
                                cc_orders.push(json!(oid));
                            }
                        }
                    }
                }
                Err(e) => log_to_file("warn", &format!("coupon_usage: detail {oid} failed — {e}")),
            }
            let mut c = completed.lock().await;
            *c += 1;
            let _ = app.emit("coupon-usage-progress", json!({
                "phase":     "detail",
                "completed": *c,
                "total":     detail_total,
                "message":   format!("Order {} of {}", *c, detail_total),
            }));
        });
        handles.push(h);
    }
    for h in handles { let _ = h.await; }

    let agg = agg.lock().await;
    let by_coupon: Vec<Value> = agg.values().cloned().collect();

    Ok(json!({
        "orders_total":         orders_total,
        "orders_discounted":    detail_total,
        "pct_discounted":       if orders_total > 0 { (detail_total as f64 / orders_total as f64) * 100.0 } else { 0.0 },
        "discount_total":       discount_total,
        "gross_revenue":        gross_revenue,
        "net_revenue":          net_revenue,
        "by_coupon":            by_coupon,
        "date_from":            sd_iso,
        "date_to":              ed_iso,
    }))
}

// ── Schedules ─────────────────────────────────────────────────────────────────
//
// Endpoints:
//   POST /Employee/BO_PR_SCH_Get   body: { sDate, eDate } ISO Z, 7-day window.
//          → Departments, Positions(w/ Color), WeekDays[7] (sales/HourlySales),
//            EmpSchedule[] (per-employee w/ Available[7].Schedule[] shifts).
//   GET  /Employee/BO_PR_SBS_List_Get/?date=MM/DD/YYYY
//          → per-position rollup w/ FHRS/SHRS/AHRS hours + FCST/SCST/ACST costs.
//

fn iso_z_date(date: NaiveDate) -> String {
    // PBX expects YYYY-MM-DDT05:00:00.000Z (UTC offset for CT midnight).
    format!("{}-{:02}-{:02}T05:00:00.000Z", date.year(), date.month(), date.day())
}
fn mdy(date: NaiveDate) -> String {
    format!("{}/{}/{}", date.month(), date.day(), date.year())
}

/// Snap a date back to its Monday (week start).
fn monday_of(d: NaiveDate) -> NaiveDate {
    // chrono weekday: Mon=0, Sun=6 with num_days_from_monday()
    let dow = d.weekday().num_days_from_monday() as i64;
    d - ChronoDuration::days(dow)
}

/// Iterate weeks (Mon-Sun) covering [sd, ed]. Returns Vec<(monday, sunday)>.
fn weeks_in_range(sd: NaiveDate, ed: NaiveDate) -> Vec<(NaiveDate, NaiveDate)> {
    let mut out = Vec::new();
    let mut w = monday_of(sd);
    while w <= ed {
        out.push((w, w + ChronoDuration::days(6)));
        w += ChronoDuration::days(7);
    }
    out
}

async fn fetch_schedule_week(
    client: &reqwest::Client, cookie: &str, store_key: &str,
    sd: NaiveDate, ed: NaiveDate,
) -> Result<Value, String> {
    let body = json!({ "sDate": iso_z_date(sd), "eDate": iso_z_date(ed) }).to_string();
    let url = format!("{}/Employee/BO_PR_SCH_Get?storeKey={}", POS_BASE, store_key);
    let resp = client.post(&url)
        .header("Cookie", cookie)
        .header("accept", "application/json, text/javascript, */*; q=0.01")
        .header("accept-language", "en-US,en;q=0.9")
        .header("content-type", "application/json")
        .header("referer", "https://pos.example-oms.com/BackOffice")
        .header("x-requested-with", "XMLHttpRequest")
        .header("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .body(body)
        .send().await
        .map_err(|e| format!("Schedule fetch: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("Schedule read: {e}"))?;
    let outer: Value = serde_json::from_str(&text)
        .map_err(|e| format!("Schedule parse (HTTP {status}): {e} — body[0..200]={}", &text.chars().take(200).collect::<String>()))?;
    let inner: Value = serde_json::from_str(outer["data"].as_str().unwrap_or("{}"))
        .map_err(|e| format!("Schedule inner parse: {e}"))?;
    Ok(json!({
        "store_name":  outer["storeName"].clone(),
        "sd":          iso_z_date(sd),
        "ed":          iso_z_date(ed),
        "departments": inner["Departments"].clone(),
        "positions":   inner["Positions"].clone(),
        "weekdays":    inner["WeekDays"].clone(),
        "employees":   inner["EmpSchedule"].clone(),
    }))
}

async fn fetch_schedule_summary_week(
    client: &reqwest::Client, cookie: &str, store_key: &str, sd: NaiveDate,
) -> Result<Value, String> {
    let url = format!(
        "{}/Employee/BO_PR_SBS_List_Get/?date={}&storeKey={}",
        POS_BASE, urlencoding::encode(&mdy(sd)), store_key
    );
    let resp = add_pos_headers(client.get(&url), cookie).send().await
        .map_err(|e| format!("Schedule summary fetch: {e}"))?;
    let outer: Value = resp.json().await.map_err(|e| format!("Schedule summary parse: {e}"))?;
    // data is an array of position rollups
    Ok(outer["data"].clone())
}

#[tauri::command]
pub async fn pos_get_schedule(
    store_key: String, sd_iso: String, ed_iso: String,
) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    let sd = NaiveDate::parse_from_str(&sd_iso, "%Y-%m-%d").map_err(|e| format!("Bad sd: {e}"))?;
    let ed = NaiveDate::parse_from_str(&ed_iso, "%Y-%m-%d").map_err(|e| format!("Bad ed: {e}"))?;
    if ed < sd { return Err("End before start".into()); }

    let weeks = weeks_in_range(sd, ed);
    let mut all_weeks: Vec<Value> = Vec::with_capacity(weeks.len());
    let mut all_summaries: Vec<Value> = Vec::with_capacity(weeks.len());
    for (mon, sun) in weeks {
        let sched = fetch_schedule_week(&client, &cookie, &store_key, mon, sun).await?;
        let summary = fetch_schedule_summary_week(&client, &cookie, &store_key, mon).await
            .unwrap_or(Value::Array(vec![]));
        all_weeks.push(sched);
        all_summaries.push(json!({ "week_start": mdy(mon), "rollup": summary }));
    }
    Ok(json!({
        "weeks":     all_weeks,
        "summaries": all_summaries,
        "store_key": store_key,
    }))
}

/// Bulk fetch schedules across stores, weeks. Semaphore-limited.
/// Emits "schedule-bulk-progress" { completed, total, store_key, label, message, success }.
#[tauri::command]
pub async fn pos_bulk_schedules(
    app: AppHandle,
    stores: Vec<Value>, // [{store_key, label}]
    sd_iso: String,
    ed_iso: String,
) -> Result<Value, String> {
    use std::sync::Arc;
    use tokio::sync::{Mutex as TokioMutex, Semaphore};

    let sd = NaiveDate::parse_from_str(&sd_iso, "%Y-%m-%d").map_err(|e| format!("Bad sd: {e}"))?;
    let ed = NaiveDate::parse_from_str(&ed_iso, "%Y-%m-%d").map_err(|e| format!("Bad ed: {e}"))?;
    if ed < sd { return Err("End before start".into()); }
    let weeks = weeks_in_range(sd, ed);

    let total = stores.len();
    let completed = Arc::new(TokioMutex::new(0usize));
    let aggregated: Arc<TokioMutex<serde_json::Map<String, Value>>> = Arc::new(TokioMutex::new(serde_json::Map::new()));
    let sem = Arc::new(Semaphore::new(8));
    let client = reqwest::Client::new();

    let mut handles = Vec::with_capacity(total);
    for s in stores.into_iter() {
        let store_key = s["store_key"].as_str().unwrap_or("").to_string();
        let label = s["label"].as_str().unwrap_or(&store_key).to_string();
        if store_key.is_empty() { continue; }
        let sem = sem.clone();
        let completed = completed.clone();
        let aggregated = aggregated.clone();
        let app = app.clone();
        let client = client.clone();
        let weeks = weeks.clone();

        let h = tokio::spawn(async move {
            let _p = sem.acquire().await.expect("sem");
            let mut store_payload = json!({
                "store_key": store_key,
                "label":     label,
                "weeks":     Value::Array(vec![]),
                "summaries": Value::Array(vec![]),
                "error":     Value::Null,
            });

            // Ensure cookies — re-fetch if missing (same pattern as bulk fundraisers).
            let mut session = get_pos_session_for(Some(&store_key));
            if session.is_err() {
                let _ = pos_auto_fetch_cookies(None, Some(store_key.clone())).await;
                session = get_pos_session_for(Some(&store_key));
            }
            match session {
                Ok((ejs, lp, eakj)) => {
                    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
                    let mut wks = Vec::with_capacity(weeks.len());
                    let mut sums = Vec::with_capacity(weeks.len());
                    let mut err_acc = None;
                    for (mon, sun) in &weeks {
                        match fetch_schedule_week(&client, &cookie, &store_key, *mon, *sun).await {
                            Ok(w) => {
                                wks.push(w);
                                let sum = fetch_schedule_summary_week(&client, &cookie, &store_key, *mon).await
                                    .unwrap_or(Value::Array(vec![]));
                                sums.push(json!({ "week_start": mdy(*mon), "rollup": sum }));
                            }
                            Err(e) => { err_acc = Some(e); break; }
                        }
                    }
                    if let Some(e) = err_acc { store_payload["error"] = json!(e); }
                    else {
                        store_payload["weeks"]     = Value::Array(wks);
                        store_payload["summaries"] = Value::Array(sums);
                    }
                }
                Err(e) => { store_payload["error"] = json!(e); }
            }

            {
                let mut agg = aggregated.lock().await;
                agg.insert(store_key.clone(), store_payload.clone());
            }
            let mut c = completed.lock().await;
            *c += 1;
            let success = store_payload["error"].is_null();
            let message = if success {
                format!("{} week(s)", store_payload["weeks"].as_array().map(|a| a.len()).unwrap_or(0))
            } else {
                store_payload["error"].as_str().unwrap_or("error").to_string()
            };
            let _ = app.emit("schedule-bulk-progress", json!({
                "completed":  *c,
                "total":      total,
                "store_key":  store_key,
                "label":      label,
                "success":    success,
                "message":    message,
            }));
        });
        handles.push(h);
    }
    for h in handles { let _ = h.await; }

    let agg = aggregated.lock().await;
    Ok(json!(serde_json::Value::Object(agg.clone())))
}

/// Bulk per-store per-day order summary. Sums OrderTotal & count by OrderType.
/// Emits "orders-summary-progress" { completed, total, store_key, label, message }.
/// Returns:
///   { store_key: { label, days: { ISO: { types: { Type: {count,total} }, total } }, by_type: { Type: {count, total} } } }
#[tauri::command]
pub async fn pos_bulk_orders_summary(
    app: AppHandle,
    stores: Vec<Value>,
    sd_iso: String,
    ed_iso: String,
) -> Result<Value, String> {
    use std::sync::Arc;
    use tokio::sync::{Mutex as TokioMutex, Semaphore};

    let sd = NaiveDate::parse_from_str(&sd_iso, "%Y-%m-%d").map_err(|e| format!("Bad sd: {e}"))?;
    let ed = NaiveDate::parse_from_str(&ed_iso, "%Y-%m-%d").map_err(|e| format!("Bad ed: {e}"))?;
    if ed < sd { return Err("End before start".into()); }

    // Days in [sd, ed]
    let mut days: Vec<NaiveDate> = Vec::new();
    let mut d = sd;
    while d <= ed { days.push(d); d += ChronoDuration::days(1); }

    let total_tasks = (stores.len() as u32) * (days.len() as u32);
    let completed = Arc::new(TokioMutex::new(0u32));
    let aggregated: Arc<TokioMutex<serde_json::Map<String, Value>>> = Arc::new(TokioMutex::new(serde_json::Map::new()));
    let sem = Arc::new(Semaphore::new(8));
    let client = reqwest::Client::new();

    let mut handles = Vec::new();
    for s in stores.into_iter() {
        let store_key = s["store_key"].as_str().unwrap_or("").to_string();
        let label = s["label"].as_str().unwrap_or(&store_key).to_string();
        if store_key.is_empty() { continue; }

        // Init store payload
        {
            let mut agg = aggregated.lock().await;
            agg.insert(store_key.clone(), json!({
                "label":   label.clone(),
                "days":    serde_json::Map::new(),
                "by_type": serde_json::Map::new(),
                "errors":  Value::Array(vec![]),
            }));
        }

        for day in days.iter().copied() {
            let sk = store_key.clone();
            let lab = label.clone();
            let sem = sem.clone();
            let completed = completed.clone();
            let aggregated = aggregated.clone();
            let app = app.clone();
            let client = client.clone();

            let h = tokio::spawn(async move {
                let _p = sem.acquire().await.expect("sem");

                // Ensure cookies for this store
                let mut session = get_pos_session_for(Some(&sk));
                if session.is_err() {
                    let _ = pos_auto_fetch_cookies(None, Some(sk.clone())).await;
                    session = get_pos_session_for(Some(&sk));
                }

                let date_mdy = format!("{}/{}/{}", day.month(), day.day(), day.year());
                let day_iso = format!("{}-{:02}-{:02}", day.year(), day.month(), day.day());

                let mut day_types: serde_json::Map<String, Value> = serde_json::Map::new();
                let mut day_total: f64 = 0.0;
                let mut day_count: u64 = 0;
                let mut err: Option<String> = None;

                match session {
                    Ok((ejs, lp, eakj)) => {
                        let cookie = pos_cookie_header(&ejs, &lp, &eakj);
                        match fetch_order_list_day(&client, &cookie, &sk, &date_mdy).await {
                            Ok(list) => {
                                for o in &list {
                                    let ot = o["OrderType"].as_str().unwrap_or("Unknown").to_string();
                                    let total = o["OrderTotal"].as_f64().unwrap_or(0.0);
                                    let entry = day_types.entry(ot).or_insert(json!({"count": 0, "total": 0.0}));
                                    let c = entry["count"].as_i64().unwrap_or(0) + 1;
                                    let t = entry["total"].as_f64().unwrap_or(0.0) + total;
                                    entry["count"] = json!(c);
                                    entry["total"] = json!(t);
                                    day_count += 1;
                                    day_total += total;
                                }
                            }
                            Err(e) => err = Some(e),
                        }
                    }
                    Err(e) => err = Some(e),
                }

                // Merge into aggregated
                {
                    let mut agg = aggregated.lock().await;
                    let store_v = agg.get_mut(&sk).expect("store payload");
                    let days_obj = store_v["days"].as_object_mut().unwrap();
                    days_obj.insert(day_iso.clone(), json!({
                        "types": Value::Object(day_types.clone()),
                        "total": day_total,
                        "count": day_count,
                    }));
                    // Merge into by_type
                    let by_type = store_v["by_type"].as_object_mut().unwrap();
                    for (ot, info) in &day_types {
                        let entry = by_type.entry(ot.clone()).or_insert(json!({"count": 0, "total": 0.0}));
                        let c = entry["count"].as_i64().unwrap_or(0) + info["count"].as_i64().unwrap_or(0);
                        let t = entry["total"].as_f64().unwrap_or(0.0) + info["total"].as_f64().unwrap_or(0.0);
                        entry["count"] = json!(c);
                        entry["total"] = json!(t);
                    }
                    if let Some(e) = err.clone() {
                        store_v["errors"].as_array_mut().unwrap().push(json!(format!("{day_iso}: {e}")));
                    }
                }

                let mut c = completed.lock().await;
                *c += 1;
                let msg = if let Some(e) = err {
                    format!("{day_iso}: {e}")
                } else {
                    format!("{day_iso}: {day_count} orders · ${day_total:.0}")
                };
                let _ = app.emit("orders-summary-progress", json!({
                    "completed": *c,
                    "total":     total_tasks,
                    "store_key": sk,
                    "label":     lab,
                    "message":   msg,
                }));
            });
            handles.push(h);
        }
    }
    for h in handles { let _ = h.await; }

    let agg = aggregated.lock().await;
    Ok(json!(serde_json::Value::Object(agg.clone())))
}

/// Bulk run a discount report (BO_RP_Load) across stores.
/// Emits "discount-bulk-progress" { completed, total, store_key, label, message }.
/// Returns: { store_key: { label, name, headers, rows[], error? } }
#[tauri::command]
pub async fn pos_bulk_discount_reports(
    app: AppHandle,
    stores: Vec<Value>,
    rid: i64,
    sd: String, // M/D/YYYY
    ed: String,
) -> Result<Value, String> {
    use std::sync::Arc;
    use tokio::sync::{Mutex as TokioMutex, Semaphore};

    let total = stores.len();
    let completed = Arc::new(TokioMutex::new(0usize));
    let aggregated: Arc<TokioMutex<serde_json::Map<String, Value>>> = Arc::new(TokioMutex::new(serde_json::Map::new()));
    let sem = Arc::new(Semaphore::new(8));
    let client = reqwest::Client::new();

    let mut handles = Vec::with_capacity(total);
    for s in stores.into_iter() {
        let store_key = s["store_key"].as_str().unwrap_or("").to_string();
        let label = s["label"].as_str().unwrap_or(&store_key).to_string();
        if store_key.is_empty() { continue; }

        let sem = sem.clone();
        let completed = completed.clone();
        let aggregated = aggregated.clone();
        let app = app.clone();
        let client = client.clone();
        let sd = sd.clone();
        let ed = ed.clone();

        let h = tokio::spawn(async move {
            let _p = sem.acquire().await.expect("sem");

            // Ensure cookies
            let mut session = get_pos_session_for(Some(&store_key));
            if session.is_err() {
                let _ = pos_auto_fetch_cookies(None, Some(store_key.clone())).await;
                session = get_pos_session_for(Some(&store_key));
            }

            let mut store_payload = json!({
                "label":   label,
                "name":    Value::Null,
                "headers": Value::Array(vec![]),
                "rows":    Value::Array(vec![]),
                "error":   Value::Null,
            });

            match session {
                Ok((ejs, lp, eakj)) => {
                    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
                    let rp_inner = format!(
                        r#"{{"RID":{},"PID":1,"SD":"{}","ED":"{}","FIL":"{{}}"}}"#,
                        rid, sd, ed
                    );
                    let body = json!({ "rp": rp_inner }).to_string();
                    let url = format!("{}/Report/BO_RP_Load", POS_BASE);
                    let resp = client.post(&url)
                        .header("Cookie", &cookie)
                        .header("accept", "application/json, text/javascript, */*; q=0.01")
                        .header("content-type", "application/json")
                        .header("referer", "https://pos.example-oms.com/BackOffice")
                        .header("x-requested-with", "XMLHttpRequest")
                        .header("user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
                        .body(body)
                        .send().await;

                    match resp {
                        Err(e) => store_payload["error"] = json!(format!("HTTP: {e}")),
                        Ok(r) => {
                            let text = r.text().await.unwrap_or_default();
                            match serde_json::from_str::<Value>(&text) {
                                Ok(outer) => {
                                    match serde_json::from_str::<Value>(outer["data"].as_str().unwrap_or("{}")) {
                                        Ok(inner) => {
                                            let rep = &inner["reports"][0];
                                            let headers: Vec<String> = rep["headers"][0].as_array()
                                                .map(|a| a.iter().map(|h| h["hText"].as_str().unwrap_or("").to_string()).collect())
                                                .unwrap_or_default();
                                            store_payload["name"]    = inner["name"].clone();
                                            store_payload["headers"] = json!(headers);
                                            store_payload["rows"]    = rep["data"].clone();
                                        }
                                        Err(e) => store_payload["error"] = json!(format!("inner parse: {e}")),
                                    }
                                }
                                Err(e) => store_payload["error"] = json!(format!("outer parse: {e}")),
                            }
                        }
                    }
                }
                Err(e) => store_payload["error"] = json!(e),
            }

            {
                let mut agg = aggregated.lock().await;
                agg.insert(store_key.clone(), store_payload.clone());
            }
            let mut c = completed.lock().await;
            *c += 1;
            let success = store_payload["error"].is_null();
            let row_count = store_payload["rows"].as_array().map(|a| a.len()).unwrap_or(0);
            let message = if success {
                format!("{row_count} row(s)")
            } else {
                store_payload["error"].as_str().unwrap_or("error").to_string()
            };
            let _ = app.emit("discount-bulk-progress", json!({
                "completed":  *c,
                "total":      total,
                "store_key":  store_key,
                "label":      store_payload["label"].clone(),
                "success":    success,
                "message":    message,
            }));
        });
        handles.push(h);
    }
    for h in handles { let _ = h.await; }

    let agg = aggregated.lock().await;
    Ok(json!(serde_json::Value::Object(agg.clone())))
}

// ── Inventory transfers ───────────────────────────────────────────────────────

async fn fetch_transfer_list(client: &reqwest::Client, cookie: &str, store_key: &str) -> Result<Vec<Value>, String> {
    let url = format!("{}/BackOffice/bodata/?ptg=IN_TRA&storeKey={}", POS_BASE, store_key);
    let resp = add_pos_headers(client.get(&url), cookie).send().await
        .map_err(|e| format!("Transfer list fetch: {e}"))?;
    let outer: Value = resp.json().await.map_err(|e| format!("Transfer list parse: {e}"))?;
    let inner: Value = serde_json::from_str(outer["data"].as_str().unwrap_or("{}"))
        .map_err(|e| format!("Transfer list inner parse: {e}"))?;
    let rows = inner["Data"].as_array().cloned().unwrap_or_default();
    Ok(rows.into_iter().map(|r| json!({
        "id":         r["ID"],
        "type":       r["TRTYPE"],
        "name":       r["STRNAM"],      // "To X" or "From X"
        "date":       r["STRDATE"],
        "bus_date":   r["STRBUSDATE"],
        "is_posted":  r["ISPOSTED"],
    })).collect())
}

async fn fetch_transfer_detail(client: &reqwest::Client, cookie: &str, store_key: &str, trid: i64) -> Result<Value, String> {
    let url = format!("{}/Inventory/BO_IN_TRA_ADDEDT_Get/?trid={}&storeKey={}", POS_BASE, trid, store_key);
    let resp = add_pos_headers(client.get(&url), cookie).send().await
        .map_err(|e| format!("Transfer detail fetch: {e}"))?;
    let outer: Value = resp.json().await.map_err(|e| format!("Transfer detail parse: {e}"))?;
    let inner: Value = serde_json::from_str(outer["data"].as_str().unwrap_or("{}"))
        .map_err(|e| format!("Transfer detail inner parse: {e}"))?;

    let mut item_master: HashMap<i64, (String, String, String)> = HashMap::new();
    if let Some(arr) = inner["IITMS"].as_array() {
        for it in arr {
            if let Some(id) = it["IIID"].as_i64() {
                item_master.insert(id, (
                    it["IINAM"].as_str().unwrap_or("").to_string(),
                    it["SKU"].as_str().unwrap_or("").to_string(),
                    it["UNIT"].as_str().unwrap_or("").to_string(),
                ));
            }
        }
    }
    let mut store_master: HashMap<i64, (String, String)> = HashMap::new();
    if let Some(arr) = inner["SITMS"].as_array() {
        for s in arr {
            if let Some(id) = s["SID"].as_i64() {
                store_master.insert(id, (
                    s["SC"].as_str().unwrap_or("").to_string(),
                    s["SNAM"].as_str().unwrap_or("").to_string(),
                ));
            }
        }
    }

    let req = &inner["TRANSREQ"];
    let to_sid   = req["SID"].as_i64();
    let from_sid = req["FSID"].as_i64();
    let to_meta   = to_sid.and_then(|id| store_master.get(&id));
    let from_meta = from_sid.and_then(|id| store_master.get(&id));

    let items: Vec<Value> = req["TITMS"].as_array().cloned().unwrap_or_default().into_iter().map(|it| {
        let iid = it["IIID"].as_i64().unwrap_or(0);
        let meta = item_master.get(&iid);
        json!({
            "item_id": iid,
            "name":    meta.map(|m| m.0.clone()).unwrap_or_default(),
            "sku":     meta.map(|m| m.1.clone()).unwrap_or_else(|| it["SKU"].as_str().unwrap_or("").to_string()),
            "unit":    meta.map(|m| m.2.clone()).unwrap_or_default(),
            "qty":     it["QTY"],
        })
    }).collect();

    Ok(json!({
        "trid":         req["TRID"],
        "to_store_id":   to_sid,
        "to_store_code": to_meta.map(|m| m.0.clone()).unwrap_or_default(),
        "to_store_name": to_meta.map(|m| m.1.clone()).unwrap_or_default(),
        "from_store_id":   from_sid,
        "from_store_code": from_meta.map(|m| m.0.clone()).unwrap_or_default(),
        "from_store_name": from_meta.map(|m| m.1.clone()).unwrap_or_default(),
        "items":        items,
    }))
}

#[tauri::command]
pub async fn pos_get_transfers(store_key: String) -> Result<Vec<Value>, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    fetch_transfer_list(&client, &cookie, &store_key).await
}

#[tauri::command]
pub async fn pos_get_transfer(store_key: String, trid: i64) -> Result<Value, String> {
    let (ejs, lp, eakj) = get_pos_session_for(Some(&store_key))?;
    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
    let client = reqwest::Client::new();
    fetch_transfer_detail(&client, &cookie, &store_key, trid).await
}

/// Bulk transfer fetch across stores. If `with_details=true`, also fetches each
/// transfer's items (much slower). Emits "transfer-bulk-progress" with phase.
/// Returns: { store_key: { label, transfers[], details{TRID:{...}}, error? } }
#[tauri::command]
pub async fn pos_bulk_transfers(
    app: AppHandle,
    stores: Vec<Value>,
    with_details: bool,
) -> Result<Value, String> {
    use std::sync::Arc;
    use tokio::sync::{Mutex as TokioMutex, Semaphore};

    let total = stores.len();
    let completed = Arc::new(TokioMutex::new(0usize));
    let aggregated: Arc<TokioMutex<serde_json::Map<String, Value>>> = Arc::new(TokioMutex::new(serde_json::Map::new()));
    let sem = Arc::new(Semaphore::new(8));
    let client = reqwest::Client::new();

    let mut handles = Vec::with_capacity(total);
    for s in stores.into_iter() {
        let store_key = s["store_key"].as_str().unwrap_or("").to_string();
        let label = s["label"].as_str().unwrap_or(&store_key).to_string();
        if store_key.is_empty() { continue; }

        let sem = sem.clone();
        let completed = completed.clone();
        let aggregated = aggregated.clone();
        let app = app.clone();
        let client = client.clone();
        let lab2 = label.clone();

        let h = tokio::spawn(async move {
            let _p = sem.acquire().await.expect("sem");

            let mut session = get_pos_session_for(Some(&store_key));
            if session.is_err() {
                let _ = pos_auto_fetch_cookies(None, Some(store_key.clone())).await;
                session = get_pos_session_for(Some(&store_key));
            }

            let mut payload = json!({
                "label":     lab2,
                "transfers": Value::Array(vec![]),
                "details":   serde_json::Map::new(),
                "error":     Value::Null,
            });

            match session {
                Ok((ejs, lp, eakj)) => {
                    let cookie = pos_cookie_header(&ejs, &lp, &eakj);
                    match fetch_transfer_list(&client, &cookie, &store_key).await {
                        Ok(list) => {
                            let count = list.len();
                            payload["transfers"] = json!(list.clone());

                            if with_details {
                                // Fetch details sequentially per store (concurrency is already store-level).
                                let mut details = serde_json::Map::new();
                                for (i, t) in list.iter().enumerate() {
                                    if let Some(trid) = t["id"].as_i64() {
                                        // Only fetch "Transfer Out" details to avoid double-fetching the same record
                                        // (every out at store A has matching in at store B, same TRID).
                                        let ttype = t["type"].as_str().unwrap_or("");
                                        if ttype != "Transfer Out" { continue; }
                                        match fetch_transfer_detail(&client, &cookie, &store_key, trid).await {
                                            Ok(d) => { details.insert(trid.to_string(), d); }
                                            Err(e) => log_to_file("warn", &format!("transfer detail {trid} for {store_key}: {e}")),
                                        }
                                        // Emit periodic progress for big lists
                                        if (i + 1) % 5 == 0 {
                                            let _ = app.emit("transfer-bulk-progress", json!({
                                                "phase":     "details",
                                                "store_key": store_key,
                                                "label":     payload["label"].clone(),
                                                "message":   format!("detail {} / {}", i + 1, count),
                                            }));
                                        }
                                    }
                                }
                                payload["details"] = Value::Object(details);
                            }
                        }
                        Err(e) => payload["error"] = json!(e),
                    }
                }
                Err(e) => payload["error"] = json!(e),
            }

            {
                let mut agg = aggregated.lock().await;
                agg.insert(store_key.clone(), payload.clone());
            }
            let mut c = completed.lock().await;
            *c += 1;
            let success = payload["error"].is_null();
            let n = payload["transfers"].as_array().map(|a| a.len()).unwrap_or(0);
            let dn = payload["details"].as_object().map(|m| m.len()).unwrap_or(0);
            let message = if success {
                if with_details { format!("{n} transfer(s), {dn} detail(s)") } else { format!("{n} transfer(s)") }
            } else {
                payload["error"].as_str().unwrap_or("error").to_string()
            };
            let _ = app.emit("transfer-bulk-progress", json!({
                "phase":     "store",
                "completed": *c,
                "total":     total,
                "store_key": store_key,
                "label":     payload["label"].clone(),
                "success":   success,
                "message":   message,
            }));
        });
        handles.push(h);
    }
    for h in handles { let _ = h.await; }

    let agg = aggregated.lock().await;
    Ok(json!(serde_json::Value::Object(agg.clone())))
}

#[cfg(test)]
mod fundraiser_range_tests {
    use super::{parse_loose_date, fundraiser_in_range};
    use serde_json::json;

    #[test]
    fn parses_non_padded_mdy_and_iso() {
        assert_eq!(parse_loose_date("5/18/2026").map(|d| d.to_string()), Some("2026-05-18".to_string()));
        assert_eq!(parse_loose_date("2023-10-19T00:00:00").map(|d| d.to_string()), Some("2023-10-19".to_string()));
        assert!(parse_loose_date("").is_none());
    }

    #[test]
    fn excludes_out_of_range_fundraiser() {
        let f = json!({"start":"2023-10-19T00:00:00","end":"2023-10-23T00:00:00"});
        assert!(!fundraiser_in_range(&f, "5/18/2026", "6/14/2026"), "2023 fundraiser must be excluded from a 2026 range");
        assert!(fundraiser_in_range(&f, "1/1/2000", "1/1/2030"), "all-time range must include it");
        // overlap on the boundary
        let g = json!({"start":"2026-06-01T00:00:00","end":"2026-06-20T00:00:00"});
        assert!(fundraiser_in_range(&g, "5/18/2026", "6/14/2026"));
    }
}
