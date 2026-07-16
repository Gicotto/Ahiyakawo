// SmartICE (mysmartice.com) integration — create + send ICE2U coupons.
//
// Rails app: login via /users/sign_in (Devise), CSRF via <meta name="csrf-token">
// submitted as authenticity_token. Creating a coupon with a notification (email)
// is what "sends" it. Targeting is organization-wide.

use keyring::Entry;
use regex::Regex;
use reqwest::{Client, redirect};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex as TokioMutex;

use crate::vnc_manager::SimpleResult;

const SERVICE_NAME:    &str = "AhiyakawoVNC";
const SI_USER_KEY:     &str = "smartice_username";
const SI_PASS_KEY:     &str = "smartice_password";
const BASE_URL:        &str = "https://www.mysmartice.com";

// ── Session state ─────────────────────────────────────────────────────────────

pub struct SmartIceState {
    pub client: Option<Client>,
}
impl SmartIceState {
    pub fn new() -> Self { Self { client: None } }
}

// ── Keyring helpers ───────────────────────────────────────────────────────────

fn kr_set(key: &str, val: &str) -> Result<(), String> {
    Entry::new(SERVICE_NAME, key).map_err(|e| format!("keyring: {e}"))?
        .set_password(val).map_err(|e| format!("keyring set: {e}"))
}
fn kr_get(key: &str) -> Result<String, String> {
    Entry::new(SERVICE_NAME, key).map_err(|e| format!("keyring: {e}"))?
        .get_password().map_err(|e| format!("keyring get: {e}"))
}
fn kr_del(key: &str) -> Result<(), String> {
    Entry::new(SERVICE_NAME, key).map_err(|e| format!("keyring: {e}"))?
        .delete_credential().map_err(|e| format!("keyring del: {e}"))
}

// ── Login ─────────────────────────────────────────────────────────────────────

fn build_client() -> Result<Client, String> {
    Client::builder()
        .cookie_store(true)
        .redirect(redirect::Policy::none())
        .build()
        .map_err(|e| format!("HTTP client build failed: {e}"))
}

/// Pull a hidden form authenticity_token (attribute order tolerant).
fn extract_form_token(html: &str) -> Option<String> {
    Regex::new(r#"name="authenticity_token"[^>]*?\svalue="([^"]*)""#).ok()?
        .captures(html).map(|c| c[1].to_string())
}

/// Pull the <meta name="csrf-token"> value (used for authenticated POSTs).
fn extract_meta_token(html: &str) -> Option<String> {
    Regex::new(r#"<meta name="csrf-token" content="([^"]*)""#).ok()?
        .captures(html).map(|c| c[1].to_string())
}

async fn login(client: &Client) -> Result<(), String> {
    let username = kr_get(SI_USER_KEY)?;
    let password = kr_get(SI_PASS_KEY)?;

    // GET the sign-in page for its authenticity_token + session cookie.
    let page = client.get(format!("{BASE_URL}/users/sign_in"))
        .send().await.map_err(|e| format!("Sign-in page fetch: {e}"))?
        .text().await.map_err(|e| format!("Sign-in page body: {e}"))?;
    let token = extract_form_token(&page)
        .ok_or("Could not find login CSRF token on sign-in page")?;

    let res = client.post(format!("{BASE_URL}/users/sign_in"))
        .form(&[
            ("authenticity_token", token.as_str()),
            ("user[username]",     username.as_str()),
            ("user[password]",     password.as_str()),
            ("user[remember_me]",  "0"),
            ("commit",             "Sign in"),
        ])
        .send().await.map_err(|e| format!("Sign-in failed: {e}"))?;

    // Devise returns 302 on success, 200 (re-render form) on bad creds.
    if res.status().is_redirection() {
        Ok(())
    } else {
        Err(format!("Sign-in rejected — check SmartICE credentials (HTTP {})", res.status()))
    }
}

async fn ensure_logged_in(state: &mut SmartIceState) -> Result<(), String> {
    if state.client.is_none() {
        let client = build_client()?;
        login(&client).await?;
        state.client = Some(client);
    }
    Ok(())
}

/// The authenticated new-coupon page always contains the coupon form; if it's
/// missing, the session expired and we got the sign-in page (or a redirect body).
fn is_authenticated_coupon_page(html: &str) -> bool {
    html.contains("ice2u_coupon_form")
}

// ── Credential commands ───────────────────────────────────────────────────────

#[tauri::command]
pub async fn smartice_save_credentials(username: String, password: String) -> SimpleResult {
    if let Err(e) = kr_set(SI_USER_KEY, &username) {
        return SimpleResult { success: false, message: format!("Save username failed: {e}") };
    }
    if let Err(e) = kr_set(SI_PASS_KEY, &password) {
        return SimpleResult { success: false, message: format!("Save password failed: {e}") };
    }
    SimpleResult { success: true, message: "SmartICE credentials saved".into() }
}

#[derive(Serialize)]
pub struct SiCredStatus { pub has_credentials: bool, pub username: Option<String> }

#[tauri::command]
pub async fn smartice_has_credentials() -> SiCredStatus {
    let username = kr_get(SI_USER_KEY).ok().filter(|s| !s.trim().is_empty());
    let has_pass = kr_get(SI_PASS_KEY).ok().filter(|s| !s.trim().is_empty()).is_some();
    SiCredStatus { has_credentials: username.is_some() && has_pass, username }
}

#[tauri::command]
pub async fn smartice_clear_credentials(
    state: tauri::State<'_, TokioMutex<SmartIceState>>,
) -> Result<SimpleResult, String> {
    let _ = kr_del(SI_USER_KEY);
    let _ = kr_del(SI_PASS_KEY);
    state.lock().await.client = None; // force re-login next time
    Ok(SimpleResult { success: true, message: "SmartICE credentials cleared".into() })
}

// ── Create + send coupon ──────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CouponForm {
    pub code:                       String,
    pub description:                String,
    pub notes:                      Option<String>,
    pub product_type:               String,        // "ice_vend"
    pub redeems_per_customer_limit: String,        // numeric string
    pub customer_limit_type:        String,        // "unlimited" | "limited"
    pub customer_limit:             Option<String>,// when limited
    pub notification_emails:        String,        // comma/space separated
}

/// Create a coupon (organization-wide, email notification = "send").
#[tauri::command]
pub async fn smartice_create_coupon(
    form:  CouponForm,
    state: tauri::State<'_, TokioMutex<SmartIceState>>,
) -> Result<SimpleResult, String> {
    if form.code.trim().is_empty() { return Err("Coupon code is required".into()); }
    if form.description.trim().is_empty() { return Err("Description is required".into()); }
    if form.notification_emails.trim().is_empty() { return Err("At least one notification email is required".into()); }

    let notes   = form.notes.unwrap_or_default();
    let cl      = form.customer_limit.unwrap_or_default();
    let redeems = if form.redeems_per_customer_limit.trim().is_empty() { "1".to_string() } else { form.redeems_per_customer_limit.clone() };

    let mut guard = state.lock().await;
    // Retry once with a fresh login if the session has expired (self-heal so the
    // module recovers without an app restart).
    for attempt in 0..2 {
        ensure_logged_in(&mut guard).await?;
        let client = guard.client.as_ref().unwrap().clone();

        // Fresh CSRF token from the authenticated new-coupon page.
        let page = client.get(format!("{BASE_URL}/ice2u/coupons/new"))
            .send().await.map_err(|e| format!("New-coupon page fetch: {e}"))?
            .text().await.map_err(|e| format!("New-coupon page body: {e}"))?;
        if !is_authenticated_coupon_page(&page) {
            // Session expired — the sign-in page came back instead of the form.
            if attempt == 0 { guard.client = None; continue; }
            return Err("SmartICE session expired and re-login failed — check credentials".into());
        }
        let token = extract_meta_token(&page)
            .ok_or("Could not find CSRF token on the new-coupon page")?;

        // Field order/duplication mirrors the captured form (Rails hidden+input pairs).
        let params: Vec<(&str, String)> = vec![
            ("ice2u_coupon_form[machine_criteria]", String::new()),
            ("ice2u_coupon_form[machine_criteria]", "organization".into()),
            ("ice2u_coupon_form[machine_group_id]", String::new()),
            ("ice2u_coupon_form[machine_ids][]",    String::new()),
            ("ice2u_coupon_form[code]",             form.code.trim().to_string()),
            ("ice2u_coupon_form[description]",      form.description.trim().to_string()),
            ("ice2u_coupon_form[notes]",            notes.clone()),
            ("ice2u_coupon_form[product_type]",     form.product_type.clone()),
            ("ice2u_coupon_form[customer_limit_type]", String::new()),
            ("ice2u_coupon_form[customer_limit_type]", form.customer_limit_type.clone()),
            ("ice2u_coupon_form[customer_limit]",   cl.clone()),
            ("ice2u_coupon_form[redeems_per_customer_limit]", redeems.clone()),
            ("ice2u_coupon_form[expiration_type]",  String::new()),
            ("ice2u_coupon_form[expiration_type]",  "never".into()),
            ("ice2u_coupon_form[expires_at]",       String::new()),
            ("ice2u_coupon_form[notification_type]", "email".into()),
            ("ice2u_coupon_form[notification_emails]", form.notification_emails.trim().to_string()),
            ("ice2u_coupon_form[notification_zip_codes][]", String::new()),
            ("ice2u_coupon_form[notification_customers][]", String::new()),
            ("authenticity_token", token),
            ("commit", "Create Coupon".into()),
        ];

        let res = client.post(format!("{BASE_URL}/ice2u/coupons"))
            .form(&params)
            .send().await.map_err(|e| format!("Create coupon failed: {e}"))?;

        let status = res.status();
        if status.is_redirection() {
            // A 302 back to the sign-in page means the session died mid-POST and
            // the coupon was NOT created — don't report a false success.
            let location = res.headers().get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok()).unwrap_or("");
            if location.contains("sign_in") {
                if attempt == 0 { guard.client = None; continue; }
                return Err("SmartICE session expired mid-request — coupon not created".into());
            }
            return Ok(SimpleResult { success: true, message: format!("Coupon {} created and sent", form.code.trim()) });
        }

        // Non-redirect (usually 422): surface the Rails validation error.
        let body = res.text().await.unwrap_or_default();
        let err = Regex::new(r#"(?:error|alert)[^>]*>\s*([^<]{3,120})"#).ok()
            .and_then(|re| re.captures(&body).map(|c| c[1].trim().to_string()))
            .unwrap_or_else(|| format!("HTTP {status}"));
        return Ok(SimpleResult { success: false, message: format!("Coupon not created: {err}") });
    }
    unreachable!()
}
