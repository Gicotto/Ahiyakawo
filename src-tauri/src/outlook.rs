// Outlook module — Microsoft Graph (app-only) inbox-rule tooling.
//
// Ported from email_redirect_manager. Subviews:
//   • Rule Detection — scan mailboxes for inbox rules (forward/redirect/folder/
//     delete/flag), summarizing actions + conditions; optionally delete them.
//   • Set Redirect — create an "Auto Forward All Emails" rule per mailbox.
//
// Auth: client-credentials with GRAPH_TENANT_ID / GRAPH_CLIENT_ID /
// GRAPH_CLIENT_SECRET (loaded from the webhook config). Requires the Azure app
// to have MailboxSettings.ReadWrite + User.Read.All (Application) permissions.

use std::env;
use std::sync::Arc;
use tokio::sync::{Mutex as TokioMutex, Semaphore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use reqwest::Client;
use tauri::{AppHandle, Emitter};

const GRAPH: &str = "https://graph.microsoft.com/v1.0";
const MAX_WORKERS: usize = 16;

// ── Action / condition tables (Graph messageRule schema) ───────────────────────
const FORWARDING_ACTIONS: &[(&str, &str)] = &[
    ("forwardTo", "forward"),
    ("redirectTo", "redirect"),
    ("forwardAsAttachmentTo", "forwardAsAttachment"),
];
const FOLDER_ACTIONS: &[(&str, &str)] = &[("moveToFolder", "moveToFolder"), ("copyToFolder", "copyToFolder")];
const DELETE_ACTIONS: &[(&str, &str)] = &[("delete", "Deleted Items"), ("permanentDelete", "(permanent)")];
const FLAG_ACTIONS: &[(&str, &str)] = &[("markAsRead", "markAsRead"), ("stopProcessingRules", "stopProcessingRules")];

const ADDRESS_CONDITIONS: &[(&str, &str)] = &[("fromAddresses", "from"), ("sentToAddresses", "sentTo")];
const TEXT_CONDITIONS: &[(&str, &str)] = &[
    ("subjectContains", "subject"), ("bodyContains", "body"), ("bodyOrSubjectContains", "subjectOrBody"),
    ("senderContains", "sender"), ("recipientContains", "recipient"), ("headerContains", "header"),
    ("categories", "category"),
];
const VALUE_CONDITIONS: &[(&str, &str)] = &[("importance", "importance"), ("sensitivity", "sensitivity"), ("messageActionFlag", "flag")];
const BOOL_CONDITIONS: &[(&str, &str)] = &[
    ("hasAttachments", "hasAttachments"), ("isAutomaticForward", "isAutomaticForward"),
    ("isAutomaticReply", "isAutomaticReply"), ("isEncrypted", "isEncrypted"), ("isSigned", "isSigned"),
    ("isVoicemail", "isVoicemail"), ("isMeetingRequest", "isMeetingRequest"), ("isMeetingResponse", "isMeetingResponse"),
    ("isReadReceipt", "isReadReceipt"), ("isNonDeliveryReport", "isNonDeliveryReport"),
    ("isPermissionControlled", "isPermissionControlled"), ("isApprovedSender", "isApprovedSender"),
    ("notSentToMe", "notSentToMe"), ("sentCcMe", "sentCcMe"), ("sentOnlyToMe", "sentOnlyToMe"),
    ("sentToMe", "sentToMe"), ("sentToOrCcMe", "sentToOrCcMe"),
];

// ── State ──────────────────────────────────────────────────────────────────────
pub struct OutlookState {
    pub token: Option<String>,
}
impl OutlookState {
    pub fn new() -> Self { Self { token: None } }
}

// Percent-encode a path segment (UPNs are emails — keep them URL-safe).
fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'@' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

// ── Auth ───────────────────────────────────────────────────────────────────────
async fn fetch_token(client: &Client) -> Result<String, String> {
    let tenant = env::var("GRAPH_TENANT_ID").map_err(|_| "GRAPH_TENANT_ID not set — reload config from webhook.".to_string())?;
    let cid    = env::var("GRAPH_CLIENT_ID").map_err(|_| "GRAPH_CLIENT_ID not set — reload config from webhook.".to_string())?;
    let secret = env::var("GRAPH_CLIENT_SECRET").map_err(|_| "GRAPH_CLIENT_SECRET not set — reload config from webhook.".to_string())?;

    let url = format!("https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token");
    let resp = client.post(&url)
        .form(&[
            ("grant_type", "client_credentials"),
            ("client_id", cid.as_str()),
            ("client_secret", secret.as_str()),
            ("scope", "https://graph.microsoft.com/.default"),
        ])
        .send().await.map_err(|e| format!("Token request failed: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Graph auth failed (HTTP {status}): {body}"));
    }
    let v: Value = resp.json().await.map_err(|e| format!("Token parse failed: {e}"))?;
    v["access_token"].as_str().map(String::from).ok_or_else(|| "No access_token in response".into())
}

/// GET a Graph endpoint (relative to /v1.0 or an absolute nextLink). Returns None
/// on 404/empty so callers can skip inactive mailboxes silently.
async fn graph_get(client: &Client, token: &str, endpoint: &str, consistency: bool) -> Option<Value> {
    let url = if endpoint.starts_with("http") { endpoint.to_string() } else { format!("{GRAPH}/{endpoint}") };
    let mut req = client.get(&url).bearer_auth(token);
    if consistency { req = req.header("ConsistencyLevel", "eventual"); }
    let resp = req.send().await.ok()?;
    if resp.status().is_success() { resp.json::<Value>().await.ok() } else { None }
}

// ── Users ──────────────────────────────────────────────────────────────────────
async fn fetch_users(client: &Client, token: &str, domain_filter: &str, person: &str) -> Vec<Value> {
    let select = "id,userPrincipalName,displayName,mail";

    // Single person lookup.
    let person = person.trim();
    if !person.is_empty() {
        if let Some(u) = graph_get(client, token, &format!("users/{}?$select={select}", enc(person)), false).await {
            if u.get("id").is_some() { return vec![u]; }
        }
        let safe = person.replace('\'', "''");
        let flt = format!("mail eq '{safe}' or userPrincipalName eq '{safe}'");
        let ep = format!("users?$select={select}&$filter={}", urlq(&flt));
        return graph_get(client, token, &ep, false).await
            .and_then(|v| v["value"].as_array().cloned()).unwrap_or_default();
    }

    // Domain-scoped or full enumeration (paged).
    let (mut next, consistency) = if !domain_filter.trim().is_empty() {
        let domain = domain_filter.trim().to_lowercase();
        let domain = domain.strip_prefix('@').unwrap_or(&domain);
        let flt = format!("endsWith(userPrincipalName,'@{}')", domain.replace('\'', "''"));
        (format!("users?$select={select}&$filter={}&$count=true&$top=999", urlq(&flt)), true)
    } else {
        (format!("users?$select={select}&$top=999"), false)
    };

    let mut all = Vec::new();
    loop {
        let resp = match graph_get(client, token, &next, consistency).await { Some(r) => r, None => break };
        if let Some(batch) = resp["value"].as_array() { all.extend(batch.iter().cloned()); }
        match resp["@odata.nextLink"].as_str() {
            Some(link) => next = link.to_string(),
            None => break,
        }
    }
    all
}

// Minimal query-value encoding for $filter expressions.
fn urlq(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

// ── Rule parsing ───────────────────────────────────────────────────────────────
fn addresses(entries: &Value) -> Vec<String> {
    entries.as_array().map(|a| a.iter()
        .filter_map(|e| e["emailAddress"]["address"].as_str().map(String::from))
        .collect()).unwrap_or_default()
}

fn summarize_conditions(cond: &Value) -> String {
    if !cond.is_object() || cond.as_object().map(|o| o.is_empty()).unwrap_or(true) { return String::new(); }
    let mut parts: Vec<String> = Vec::new();
    for (k, label) in ADDRESS_CONDITIONS {
        let a = addresses(&cond[*k]);
        if !a.is_empty() { parts.push(format!("{label}: {}", a.join(", "))); }
    }
    for (k, label) in TEXT_CONDITIONS {
        if let Some(vals) = cond[*k].as_array() {
            let v: Vec<String> = vals.iter().filter_map(|x| x.as_str().map(String::from)).collect();
            if !v.is_empty() { parts.push(format!("{label}: {}", v.join(", "))); }
        }
    }
    for (k, label) in VALUE_CONDITIONS {
        if let Some(s) = cond[*k].as_str() { if !s.is_empty() { parts.push(format!("{label}={s}")); } }
    }
    if let Some(size) = cond.get("withinSizeRange").filter(|v| v.is_object()) {
        parts.push(format!("size={}-{}", size["minimumSize"], size["maximumSize"]));
    }
    for (k, label) in BOOL_CONDITIONS {
        if cond[*k].as_bool().unwrap_or(false) { parts.push(label.to_string()); }
    }
    parts.join("; ")
}

async fn get_folder_map(client: &Client, token: &str, upn: &str) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let ep = format!("users/{}/mailFolders?$top=250&$select=id,displayName", enc(upn));
    if let Some(resp) = graph_get(client, token, &ep, false).await {
        if let Some(arr) = resp["value"].as_array() {
            for f in arr {
                if let Some(id) = f["id"].as_str() {
                    map.insert(id.to_string(), f["displayName"].as_str().unwrap_or("").to_string());
                }
            }
        }
    }
    map
}

/// Inbox rules for a mailbox, summarizing actions + conditions. `action_scope`:
/// "all" | "forward" | "folder" | "delete" | "flag".
async fn find_rules(client: &Client, token: &str, upn: &str, name_filter: &str, action_scope: &str) -> Vec<Value> {
    let ep = format!("users/{}/mailFolders/inbox/messageRules", enc(upn));
    let resp = match graph_get(client, token, &ep, false).await { Some(r) => r, None => return vec![] };
    let rules = match resp["value"].as_array() { Some(a) => a, None => return vec![] };

    let mut found: Vec<Value> = Vec::new();
    let mut needs_folders = false;

    for rule in rules {
        let rule_name = rule["displayName"].as_str().unwrap_or("").to_string();
        if !name_filter.is_empty() && rule_name != name_filter { continue; }
        let actions = &rule["actions"];

        let mut targets: Vec<String> = Vec::new();
        let mut folder_ids: Vec<String> = Vec::new();
        let mut delete_labels: Vec<String> = Vec::new();
        let mut action_types: Vec<String> = Vec::new();

        for (k, label) in FORWARDING_ACTIONS {
            let a = addresses(&actions[*k]);
            if !a.is_empty() { action_types.push(label.to_string()); targets.extend(a); }
        }
        for (k, label) in FOLDER_ACTIONS {
            if let Some(fid) = actions[*k].as_str() { action_types.push(label.to_string()); folder_ids.push(fid.to_string()); }
        }
        for (k, dest) in DELETE_ACTIONS {
            if actions[*k].as_bool().unwrap_or(false) { action_types.push(k.to_string()); delete_labels.push(dest.to_string()); }
        }
        for (k, label) in FLAG_ACTIONS {
            if actions[*k].as_bool().unwrap_or(false) { action_types.push(label.to_string()); }
        }
        if let Some(imp) = actions["markImportance"].as_str() { action_types.push(format!("markImportance={imp}")); }
        let categories: Vec<String> = actions["assignCategories"].as_array()
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        if !categories.is_empty() { action_types.push(format!("assignCategories=[{}]", categories.join(", "))); }

        let has_forward = !targets.is_empty();
        let has_folder = !folder_ids.is_empty();
        let has_delete = !delete_labels.is_empty();
        let has_flag = FLAG_ACTIONS.iter().any(|(k, _)| actions[*k].as_bool().unwrap_or(false))
            || actions["markImportance"].is_string() || !categories.is_empty();

        if action_types.is_empty() { continue; }
        match action_scope {
            "forward" if !has_forward => continue,
            "folder"  if !has_folder  => continue,
            "delete"  if !has_delete  => continue,
            "flag"    if !has_flag    => continue,
            _ => {}
        }
        if has_folder { needs_folders = true; }

        found.push(json!({
            "ruleId": rule["id"],
            "ruleName": rule_name,
            "forwardingAddress": targets.join(", "),
            "targets": targets,
            "folderIds": folder_ids,
            "deleteLabels": delete_labels,
            "actionType": action_types.join(", "),
            "conditions": summarize_conditions(&rule["conditions"]),
            "isEnabled": rule["isEnabled"].as_bool().unwrap_or(true),
            "hasConditions": rule["conditions"].is_object() && !rule["conditions"].as_object().map(|o| o.is_empty()).unwrap_or(true),
        }));
    }

    let folder_map = if needs_folders { get_folder_map(client, token, upn).await } else { Default::default() };
    for entry in found.iter_mut() {
        let fids: Vec<String> = entry["folderIds"].as_array().unwrap().iter().filter_map(|x| x.as_str().map(String::from)).collect();
        let names: Vec<String> = fids.iter().map(|fid| folder_map.get(fid).cloned().unwrap_or_else(|| "(folder)".into())).collect();
        let targets: Vec<String> = entry["targets"].as_array().unwrap().iter().filter_map(|x| x.as_str().map(String::from)).collect();
        let deletes: Vec<String> = entry["deleteLabels"].as_array().unwrap().iter().filter_map(|x| x.as_str().map(String::from)).collect();
        let mut dest = targets.clone(); dest.extend(names.clone()); dest.extend(deletes);
        entry["folders"] = json!(names.join(", "));
        entry["destination"] = json!(dest.join(", "));
    }
    found
}

// ── Commands ───────────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct OutlookStatus { pub ready: bool }

/// Are the Graph credentials present (from the webhook config)?
#[tauri::command]
pub async fn outlook_config_status() -> OutlookStatus {
    let ready = ["GRAPH_TENANT_ID", "GRAPH_CLIENT_ID", "GRAPH_CLIENT_SECRET"]
        .iter().all(|k| env::var(k).map(|v| !v.trim().is_empty()).unwrap_or(false));
    OutlookStatus { ready }
}

async fn ensure_token(client: &Client, state: &tauri::State<'_, TokioMutex<OutlookState>>) -> Result<String, String> {
    {
        let g = state.lock().await;
        if let Some(t) = &g.token { return Ok(t.clone()); }
    }
    let token = fetch_token(client).await?;
    state.lock().await.token = Some(token.clone());
    Ok(token)
}

/// Scan mailboxes for inbox rules. `match_mode`: "has" (mailboxes with a matching
/// rule, one row per rule) | "missing" (mailboxes with none). Emits
/// "outlook-scan-progress" { completed, total }.
#[tauri::command]
pub async fn outlook_scan_rules(
    app:           AppHandle,
    client:        tauri::State<'_, Client>,
    state:         tauri::State<'_, TokioMutex<OutlookState>>,
    domain_filter: String,
    person:        String,
    rule_name_filter: String,
    match_mode:    String,
    action_scope:  String,
) -> Result<Vec<Value>, String> {
    let token = ensure_token(&client, &state).await?;
    let cl = (*client).clone();

    let users: Vec<Value> = fetch_users(&cl, &token, &domain_filter, &person).await
        .into_iter().filter(|u| u["userPrincipalName"].as_str().map(|s| !s.is_empty()).unwrap_or(false)).collect();

    let total = users.len() as u32;
    let want_missing = match_mode.to_lowercase() == "missing";
    let scope = action_scope.to_lowercase();
    let name_filter = rule_name_filter.clone();

    let completed: Arc<TokioMutex<u32>> = Arc::new(TokioMutex::new(0));
    let rows: Arc<TokioMutex<Vec<Value>>> = Arc::new(TokioMutex::new(Vec::new()));
    let sem = Arc::new(Semaphore::new(MAX_WORKERS));

    let mut handles = Vec::new();
    for user in users {
        let cl = cl.clone(); let token = token.clone(); let sem = sem.clone();
        let completed = completed.clone(); let rows = rows.clone(); let app = app.clone();
        let name_filter = name_filter.clone(); let scope = scope.clone();

        handles.push(tokio::spawn(async move {
            let _p = sem.acquire().await.expect("sem");
            let upn = user["userPrincipalName"].as_str().unwrap_or("").to_string();
            let base = json!({
                "upn": upn,
                "displayName": user["displayName"].as_str().unwrap_or(""),
                "mail": user["mail"].as_str().unwrap_or(""),
            });
            let rules = find_rules(&cl, &token, &upn, &name_filter, &scope).await;

            {
                let mut out = rows.lock().await;
                if want_missing {
                    if rules.is_empty() {
                        let mut row = base.clone();
                        row["ruleName"] = json!(""); row["actionType"] = json!(""); row["destination"] = json!("");
                        out.push(row);
                    }
                } else {
                    for rule in rules {
                        let mut row = base.clone();
                        if let (Some(b), Some(r)) = (row.as_object_mut(), rule.as_object()) {
                            for (k, v) in r { b.insert(k.clone(), v.clone()); }
                        }
                        out.push(row);
                    }
                }
            }
            let done = { let mut c = completed.lock().await; *c += 1; *c };
            let _ = app.emit("outlook-scan-progress", json!({ "completed": done, "total": total }));
        }));
    }
    for h in handles { let _ = h.await; }

    let out = rows.lock().await.clone();
    Ok(out)
}

#[derive(Deserialize)]
pub struct RedirectItem { pub upn: String, pub forward_to: String }

/// Create an "Auto Forward All Emails" rule forwarding all inbound mail to an
/// address, for each item. Returns per-mailbox results.
#[tauri::command]
pub async fn outlook_set_redirects(
    client: tauri::State<'_, Client>,
    state:  tauri::State<'_, TokioMutex<OutlookState>>,
    redirects: Vec<RedirectItem>,
    rule_name: Option<String>,
) -> Result<Value, String> {
    let token = ensure_token(&client, &state).await?;
    let rule_name = rule_name.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "Auto Forward All Emails".into());

    let mut results = Vec::new();
    for item in &redirects {
        if item.upn.trim().is_empty() || item.forward_to.trim().is_empty() {
            results.push(json!({ "upn": item.upn, "success": false, "error": "Missing UPN or forward address" }));
            continue;
        }
        let body = json!({
            "displayName": rule_name,
            "sequence": 1,
            "isEnabled": true,
            "conditions": {},
            "actions": { "forwardTo": [ { "emailAddress": { "address": item.forward_to.trim() } } ], "stopProcessingRules": true }
        });
        let url = format!("{GRAPH}/users/{}/mailFolders/inbox/messageRules", enc(item.upn.trim()));
        let resp = client.post(&url).bearer_auth(&token).json(&body).send().await;
        match resp {
            Ok(r) if r.status().is_success() => {
                let v: Value = r.json().await.unwrap_or(json!({}));
                results.push(json!({ "upn": item.upn, "forwardTo": item.forward_to, "success": true, "ruleId": v["id"] }));
            }
            Ok(r) => {
                let status = r.status();
                let txt = r.text().await.unwrap_or_default();
                let msg = serde_json::from_str::<Value>(&txt).ok()
                    .and_then(|v| v["error"]["message"].as_str().map(String::from))
                    .unwrap_or(txt);
                results.push(json!({ "upn": item.upn, "success": false, "error": format!("[{status}] {msg}") }));
            }
            Err(e) => results.push(json!({ "upn": item.upn, "success": false, "error": e.to_string() })),
        }
    }
    let successful = results.iter().filter(|r| r["success"].as_bool().unwrap_or(false)).count();
    Ok(json!({ "results": results, "total": results.len(), "successful": successful, "failed": results.len() - successful }))
}

#[derive(Deserialize)]
pub struct RuleTarget { pub upn: String, pub rule_id: String }

/// Delete specific inbox rules by id.
#[tauri::command]
pub async fn outlook_remove_rules(
    client: tauri::State<'_, Client>,
    state:  tauri::State<'_, TokioMutex<OutlookState>>,
    rules:  Vec<RuleTarget>,
) -> Result<Value, String> {
    let token = ensure_token(&client, &state).await?;
    let mut results = Vec::new();
    for t in &rules {
        if t.upn.trim().is_empty() || t.rule_id.trim().is_empty() {
            results.push(json!({ "upn": t.upn, "success": false, "error": "Missing UPN or rule id" }));
            continue;
        }
        let url = format!("{GRAPH}/users/{}/mailFolders/inbox/messageRules/{}", enc(t.upn.trim()), enc(t.rule_id.trim()));
        let resp = client.delete(&url).bearer_auth(&token).send().await;
        match resp {
            Ok(r) if r.status().is_success() => results.push(json!({ "upn": t.upn, "ruleId": t.rule_id, "success": true })),
            Ok(r) => {
                let status = r.status();
                let txt = r.text().await.unwrap_or_default();
                results.push(json!({ "upn": t.upn, "ruleId": t.rule_id, "success": false, "error": format!("[{status}] {txt}") }));
            }
            Err(e) => results.push(json!({ "upn": t.upn, "ruleId": t.rule_id, "success": false, "error": e.to_string() })),
        }
    }
    let successful = results.iter().filter(|r| r["success"].as_bool().unwrap_or(false)).count();
    Ok(json!({ "results": results, "total": results.len(), "successful": successful, "failed": results.len() - successful }))
}
