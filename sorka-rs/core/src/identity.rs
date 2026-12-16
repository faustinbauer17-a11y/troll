//! SORKA ID: this node's identity (owner name, avatar colour, unique node ID),
//! an optional password, and the devices signed in to the dashboard.
//!
//! Rules:
//! - Without a password everything stays open, as before.
//! - With a password, other devices must sign in. This PC itself (loopback,
//!   including the desktop app window) is the owner and never has to.
//! - Requests coming from other websites are always refused (CSRF / DNS-rebinding).

use crate::hub::now_ms;
use crate::Node;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

const COOKIE: &str = "sorka_session";
const SESSION_DAYS: u64 = 30;
const MAX_FAILS: u32 = 5;
const FAIL_WINDOW_MS: u64 = 60_000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub token_hash: String,
    pub device: String,
    pub ip: String,
    pub created_at: u64,
    pub last_seen: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub node_id: String,
    pub name: String,
    pub color: u8,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub sessions: Vec<Session>,
    pub created_at: u64,
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("system random number generator");
    b
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

fn sha256_hex(s: &str) -> String {
    hex(&Sha256::digest(s.as_bytes()))
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// "SORKA-7KQ2-M9XD-4TPA": 16 random bytes, Crockford base32, first 12 chars.
fn new_node_id() -> String {
    const ALPHA: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let b = random_bytes::<10>();
    let mut bits: u128 = 0;
    for x in b {
        bits = (bits << 8) | x as u128;
    }
    let chars: String = (0..12)
        .map(|i| ALPHA[((bits >> (i * 5)) & 31) as usize] as char)
        .collect();
    format!("SORKA-{}-{}-{}", &chars[0..4], &chars[4..8], &chars[8..12])
}

pub fn hash_password(pw: &str) -> String {
    let salt = random_bytes::<16>();
    let mut out = [0u8; 32];
    argon2::Argon2::default()
        .hash_password_into(pw.as_bytes(), &salt, &mut out)
        .expect("argon2");
    format!("argon2id${}${}", hex(&salt), hex(&out))
}

pub fn verify_password(pw: &str, stored: &str) -> bool {
    let mut parts = stored.split('$');
    let (Some("argon2id"), Some(salt), Some(hash)) = (parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    let (Some(salt), Some(hash)) = (unhex(salt), unhex(hash)) else {
        return false;
    };
    let mut out = vec![0u8; hash.len()];
    argon2::Argon2::default()
        .hash_password_into(pw.as_bytes(), &salt, &mut out)
        .is_ok()
        && ct_eq(&out, &hash)
}

/// A friendly device label from the browser's User-Agent.
pub fn device_label(ua: &str) -> String {
    let os = if ua.contains("iPhone") {
        "iPhone"
    } else if ua.contains("iPad") {
        "iPad"
    } else if ua.contains("Android") {
        if ua.contains("Mobile") {
            "Android phone"
        } else {
            "Android tablet"
        }
    } else if ua.contains("Windows") {
        "Windows PC"
    } else if ua.contains("Mac OS X") || ua.contains("Macintosh") {
        "Mac"
    } else if ua.contains("CrOS") {
        "Chromebook"
    } else if ua.contains("Linux") {
        "Linux computer"
    } else {
        "Device"
    };
    let browser = if ua.contains("Edg/") {
        "Edge"
    } else if ua.contains("Firefox/") {
        "Firefox"
    } else if ua.contains("SamsungBrowser") {
        "Samsung Internet"
    } else if ua.contains("Chrome/") || ua.contains("CriOS") {
        "Chrome"
    } else if ua.contains("Safari/") {
        "Safari"
    } else {
        ""
    };
    if browser.is_empty() {
        os.to_string()
    } else {
        format!("{os} · {browser}")
    }
}

impl Identity {
    pub fn new() -> Self {
        Identity {
            node_id: new_node_id(),
            name: String::new(),
            color: random_bytes::<1>()[0] % 6,
            password: None,
            sessions: vec![],
            created_at: now_ms(),
        }
    }

    pub fn password_set(&self) -> bool {
        self.password.is_some()
    }

    /// Public part, safe to send to any signed-in dashboard.
    pub fn profile(&self) -> Value {
        json!({ "nodeId": self.node_id, "name": self.name, "color": self.color, "passwordSet": self.password_set() })
    }

    fn prune(&mut self) {
        let cutoff = now_ms().saturating_sub(SESSION_DAYS * 86_400_000);
        self.sessions.retain(|s| s.last_seen >= cutoff);
    }
}

impl Default for Identity {
    fn default() -> Self {
        Self::new()
    }
}

/// Failed sign-in attempts per IP, to slow down password guessing.
#[derive(Default)]
pub struct Limiter(Mutex<HashMap<IpAddr, (u32, u64)>>);

impl Limiter {
    fn blocked(&self, ip: IpAddr) -> bool {
        let now = now_ms();
        self.0
            .lock()
            .get(&ip)
            .is_some_and(|(n, t)| *n >= MAX_FAILS && now - t < FAIL_WINDOW_MS)
    }
    fn fail(&self, ip: IpAddr) {
        let now = now_ms();
        let mut m = self.0.lock();
        let e = m.entry(ip).or_insert((0, now));
        if now - e.1 >= FAIL_WINDOW_MS {
            *e = (0, now);
        }
        e.0 += 1;
    }
    fn clear(&self, ip: IpAddr) {
        self.0.lock().remove(&ip);
    }
}

// ------------------------------------------------------------- requests --

fn is_local(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => v.is_loopback(),
        IpAddr::V6(v) => v.is_loopback() || v.to_ipv4_mapped().is_some_and(|m| m.is_loopback()),
    }
}

fn cookie_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| {
            let (k, v) = c.trim().split_once('=')?;
            (k == COOKIE && !v.is_empty()).then(|| v.to_string())
        })
}

/// Who is asking: Some(session id) when signed in, and whether it's this PC.
pub struct Caller {
    pub local: bool,
    pub session: Option<String>,
}

fn identify(node: &Node, ip: IpAddr, headers: &HeaderMap) -> Caller {
    let local = is_local(ip);
    let mut session = None;
    if let Some(tok) = cookie_token(headers) {
        let h = sha256_hex(&tok);
        let mut st = node.hub.state.lock();
        if let Some(s) = st
            .identity
            .sessions
            .iter_mut()
            .find(|s| ct_eq(s.token_hash.as_bytes(), h.as_bytes()))
        {
            let now = now_ms();
            // remember "last seen" at most once a minute to keep disk writes low
            if now - s.last_seen > 60_000 {
                s.last_seen = now;
                s.ip = ip.to_string();
                node.hub.mark_dirty();
            }
            session = Some(s.id.clone());
        }
    }
    Caller { local, session }
}

/// Only our own pages may talk to the API: refuse other websites (CSRF) and
/// unknown host names pointing at us (DNS rebinding).
fn same_site(headers: &HeaderMap, method: &Method) -> bool {
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");
    let hostname = host
        .rsplit_once(':')
        .filter(|(_, p)| p.chars().all(|c| c.is_ascii_digit()))
        .map_or(host, |(h, _)| h);
    let hostname = hostname
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    let host_ok = hostname.is_empty()
        || hostname.parse::<IpAddr>().is_ok()
        || hostname == "localhost"
        || hostname.ends_with(".local")
        || hostname.ends_with(".lan")
        || hostname.ends_with(".home")
        || hostname.ends_with(".fritz.box")
        || !hostname.contains('.');
    if !host_ok {
        return false;
    }
    if method == Method::GET || method == Method::HEAD {
        return true;
    }
    // changes need our custom header (forces a CORS preflight, which we never approve)
    if headers.get("x-sorka-request").is_none() {
        return false;
    }
    match headers.get(header::ORIGIN).and_then(|o| o.to_str().ok()) {
        None | Some("null") => true,
        Some(origin) => {
            origin
                .split_once("://")
                .map(|(_, rest)| rest.trim_end_matches('/'))
                == Some(host)
        }
    }
}

fn deny(status: StatusCode, msg: &str, login: bool) -> Response {
    let mut r = (status, Json(json!({ "error": msg, "login": login }))).into_response();
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

/// Middleware in front of every route.
pub async fn guard(
    State(node): State<Arc<Node>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path().to_string();
    if !path.starts_with("/api/") {
        return next.run(req).await; // the page itself (it shows the sign-in screen when needed)
    }
    if !same_site(req.headers(), req.method()) {
        return deny(
            StatusCode::FORBIDDEN,
            "Request refused: it did not come from the SORKA dashboard.",
            false,
        );
    }
    if path == "/api/id/status" || path == "/api/id/login" {
        return next.run(req).await;
    }
    let required = node.hub.state.lock().identity.password_set();
    if required {
        let c = identify(&node, addr.ip(), req.headers());
        if !c.local && c.session.is_none() {
            return deny(
                StatusCode::UNAUTHORIZED,
                "Sign in with your SORKA ID password.",
                true,
            );
        }
    }
    next.run(req).await
}

// ---------------------------------------------------------------- routes --

type S = State<Arc<Node>>;
type Peer = ConnectInfo<SocketAddr>;

fn ok(v: Value) -> Response {
    let mut r = Json(v).into_response();
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

fn body_json(b: &Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

fn set_cookie(r: &mut Response, value: &str, max_age: u64) {
    let c = format!("{COOKIE}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}");
    if let Ok(v) = HeaderValue::from_str(&c) {
        r.headers_mut().append(header::SET_COOKIE, v);
    }
}

pub fn routes() -> Router<Arc<Node>> {
    Router::new()
        .route("/api/id/status", get(status))
        .route("/api/id", get(details))
        .route("/api/id/login", post(login))
        .route("/api/id/logout", post(logout))
        .route("/api/id/profile", post(profile))
        .route("/api/id/password", post(password))
        .route("/api/id/sessions/revoke", post(revoke))
}

/// Public: is a sign-in needed, and is this caller signed in?
async fn status(State(n): S, ConnectInfo(addr): Peer, headers: HeaderMap) -> Response {
    let c = identify(&n, addr.ip(), &headers);
    let st = n.hub.state.lock();
    let required = st.identity.password_set();
    ok(json!({
        "required": required,
        "authenticated": !required || c.local || c.session.is_some(),
        "local": c.local,
        "deviceName": st.settings.device_name,
        "name": st.identity.name,
        "color": st.identity.color,
    }))
}

async fn details(State(n): S, ConnectInfo(addr): Peer, headers: HeaderMap) -> Response {
    let c = identify(&n, addr.ip(), &headers);
    let mut st = n.hub.state.lock();
    st.identity.prune();
    let id = &st.identity;
    let sessions: Vec<Value> = id
        .sessions
        .iter()
        .map(|s| json!({ "id": s.id, "device": s.device, "ip": s.ip, "createdAt": s.created_at, "lastSeen": s.last_seen, "current": c.session.as_deref() == Some(&s.id) }))
        .collect();
    let mut v = id.profile();
    v["createdAt"] = json!(id.created_at);
    v["sessions"] = json!(sessions);
    v["you"] = json!({ "local": c.local, "signedIn": c.session.is_some() });
    ok(v)
}

async fn login(State(n): S, ConnectInfo(addr): Peer, headers: HeaderMap, b: Bytes) -> Response {
    let ip = addr.ip();
    if n.limiter.blocked(ip) {
        return deny(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many wrong passwords. Wait a minute and try again.",
            true,
        );
    }
    let pw = body_json(&b)["password"].as_str().unwrap_or("").to_string();
    let Some(stored) = n.hub.state.lock().identity.password.clone() else {
        return ok(json!({ "ok": true, "required": false }));
    };
    let good = tokio::task::spawn_blocking(move || verify_password(&pw, &stored))
        .await
        .unwrap_or(false);
    if !good {
        n.limiter.fail(ip);
        return deny(StatusCode::UNAUTHORIZED, "Wrong password.", true);
    }
    n.limiter.clear(ip);
    let token = hex(&random_bytes::<32>());
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let device = device_label(ua);
    let now = now_ms();
    {
        let mut st = n.hub.state.lock();
        st.identity.prune();
        st.identity.sessions.push(Session {
            id: hex(&random_bytes::<6>()),
            token_hash: sha256_hex(&token),
            device: device.clone(),
            ip: ip.to_string(),
            created_at: now,
            last_seen: now,
        });
    }
    n.hub.mark_dirty();
    n.hub
        .log(format!("SORKA ID: {device} signed in ({ip})"), "id");
    let mut r = ok(json!({ "ok": true }));
    set_cookie(&mut r, &token, SESSION_DAYS * 86_400);
    r
}

async fn logout(State(n): S, ConnectInfo(addr): Peer, headers: HeaderMap) -> Response {
    let c = identify(&n, addr.ip(), &headers);
    if let Some(id) = c.session {
        n.hub.state.lock().identity.sessions.retain(|s| s.id != id);
        n.hub.mark_dirty();
    }
    let mut r = ok(json!({ "ok": true }));
    set_cookie(&mut r, "", 0);
    r
}

async fn profile(State(n): S, b: Bytes) -> Response {
    let v = body_json(&b);
    let p = {
        let mut st = n.hub.state.lock();
        if let Some(name) = v["name"].as_str() {
            st.identity.name = name.trim().chars().take(40).collect();
        }
        if let Some(c) = v["color"].as_u64() {
            st.identity.color = (c % 6) as u8;
        }
        st.identity.profile()
    };
    n.hub.mark_dirty();
    n.hub.emit_state(json!({ "identity": p }));
    ok(json!({ "identity": p }))
}

/// Set, change or remove the password. From another device the current password
/// is required; at this PC the owner can always reset it.
async fn password(State(n): S, ConnectInfo(addr): Peer, headers: HeaderMap, b: Bytes) -> Response {
    let c = identify(&n, addr.ip(), &headers);
    let v = body_json(&b);
    let new = v["new"].as_str().unwrap_or("").to_string();
    let current = v["current"].as_str().unwrap_or("").to_string();
    let stored = n.hub.state.lock().identity.password.clone();
    if let Some(stored) = stored.clone() {
        if !c.local {
            if n.limiter.blocked(addr.ip()) {
                return deny(
                    StatusCode::TOO_MANY_REQUESTS,
                    "Too many wrong passwords. Wait a minute and try again.",
                    false,
                );
            }
            let ok_ = tokio::task::spawn_blocking(move || verify_password(&current, &stored))
                .await
                .unwrap_or(false);
            if !ok_ {
                n.limiter.fail(addr.ip());
                return deny(
                    StatusCode::FORBIDDEN,
                    "Your current password is not right.",
                    false,
                );
            }
        }
    }
    if new.is_empty() {
        if !c.local {
            return deny(
                StatusCode::FORBIDDEN,
                "The password can only be removed at the SORKA NODE computer itself.",
                false,
            );
        }
        {
            let mut st = n.hub.state.lock();
            st.identity.password = None;
            st.identity.sessions.clear();
        }
        n.hub.mark_dirty();
        n.hub.log("SORKA ID: password removed", "id");
    } else {
        if new.chars().count() < 8 {
            return deny(StatusCode::BAD_REQUEST, "Use at least 8 characters.", false);
        }
        let hashed = tokio::task::spawn_blocking(move || hash_password(&new))
            .await
            .unwrap_or_default();
        {
            let mut st = n.hub.state.lock();
            st.identity.password = Some(hashed);
            // a new password signs everyone else out
            let keep = c.session.clone();
            st.identity
                .sessions
                .retain(|s| Some(&s.id) == keep.as_ref());
        }
        n.hub.mark_dirty();
        n.hub.log(
            if stored.is_some() {
                "SORKA ID: password changed"
            } else {
                "SORKA ID: password set"
            },
            "id",
        );
    }
    let p = n.hub.state.lock().identity.profile();
    n.hub.emit_state(json!({ "identity": p }));
    ok(json!({ "identity": p }))
}

async fn revoke(State(n): S, b: Bytes) -> Response {
    let id = body_json(&b)["id"].as_str().unwrap_or("").to_string();
    let removed = {
        let mut st = n.hub.state.lock();
        let before = st.identity.sessions.len();
        let dev = st
            .identity
            .sessions
            .iter()
            .find(|s| s.id == id)
            .map(|s| s.device.clone());
        st.identity.sessions.retain(|s| s.id != id);
        (st.identity.sessions.len() < before)
            .then_some(dev)
            .flatten()
    };
    match removed {
        Some(dev) => {
            n.hub.mark_dirty();
            n.hub.log(format!("SORKA ID: {dev} signed out"), "id");
            ok(json!({ "ok": true }))
        }
        None => deny(
            StatusCode::NOT_FOUND,
            "That device is not signed in.",
            false,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_roundtrip() {
        let h = hash_password("correct horse");
        assert!(verify_password("correct horse", &h));
        assert!(!verify_password("wrong horse", &h));
        assert!(!verify_password("x", "garbage"));
    }

    #[test]
    fn node_id_shape() {
        let id = new_node_id();
        assert_eq!(id.len(), "SORKA-XXXX-XXXX-XXXX".len());
        assert!(id.starts_with("SORKA-"));
        assert_ne!(id, new_node_id());
    }

    #[test]
    fn device_labels() {
        assert_eq!(device_label("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1"), "iPhone · Safari");
        assert_eq!(
            device_label(
                "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120.0 Mobile Safari/537.36"
            ),
            "Android phone · Chrome"
        );
        assert_eq!(
            device_label(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36 Edg/120"
            ),
            "Windows PC · Edge"
        );
    }

    #[test]
    fn origin_checks() {
        let mut h = HeaderMap::new();
        h.insert(header::HOST, "192.168.1.5:8080".parse().unwrap());
        assert!(same_site(&h, &Method::GET));
        assert!(
            !same_site(&h, &Method::POST),
            "POST needs the custom header"
        );
        h.insert("x-sorka-request", "1".parse().unwrap());
        assert!(same_site(&h, &Method::POST));
        h.insert(header::ORIGIN, "http://192.168.1.5:8080".parse().unwrap());
        assert!(same_site(&h, &Method::POST));
        h.insert(header::ORIGIN, "https://evil.example".parse().unwrap());
        assert!(!same_site(&h, &Method::POST));
        let mut r = HeaderMap::new();
        r.insert(header::HOST, "rebind.evil.example:8080".parse().unwrap());
        assert!(!same_site(&r, &Method::GET), "DNS-rebinding host refused");
    }
}
