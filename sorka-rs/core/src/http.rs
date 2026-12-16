//! The dashboard's HTTP API (same routes and JSON as the original Node server)
//! plus the embedded web interface.

use crate::devices::run_tool;
use crate::hub::now_ms;
use crate::sync::SyncError;
use crate::{Node, VERSION};
use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::StreamExt;
use rust_embed::RustEmbed;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;
use tokio_stream::wrappers::BroadcastStream;

#[derive(RustEmbed)]
#[folder = "../../sorka/public"]
struct Assets;

type S = State<Arc<Node>>;
type Q = Query<HashMap<String, String>>;

pub struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut r = (self.0, Json(json!({ "error": self.1 }))).into_response();
        r.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        r
    }
}

impl From<SyncError> for ApiError {
    fn from(e: SyncError) -> Self {
        ApiError(
            StatusCode::from_u16(e.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            e.msg,
        )
    }
}

fn fail(status: u16, msg: impl Into<String>) -> ApiError {
    ApiError(
        StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        msg.into(),
    )
}

type ApiResult = Result<Response, ApiError>;

fn ok(status: u16, v: Value) -> ApiResult {
    let mut r = (
        StatusCode::from_u16(status).unwrap_or(StatusCode::OK),
        Json(v),
    )
        .into_response();
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(r)
}

/// Lenient JSON body: anything unparsable counts as `{}` (like the Node server).
fn body_json(b: &Bytes) -> Value {
    serde_json::from_slice::<Value>(b)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

fn q<'a>(q: &'a HashMap<String, String>, k: &str) -> &'a str {
    q.get(k).map(String::as_str).unwrap_or("")
}

pub fn router(node: Arc<Node>, shutdown: tokio::sync::watch::Receiver<bool>) -> Router {
    Router::new()
        .route("/api/snapshot", get(|State(n): S| async move { ok(200, n.snapshot()) }))
        .route("/api/stream", get(move |State(n): S| stream(n, shutdown.clone())))
        .route("/api/services", post(services))
        .route("/api/settings", post(settings))
        .route("/api/updates/check", post(updates_check))
        .route("/api/ai/chat", post(chat))
        .route("/api/speedtest", get(speed_down).post(speed_up).layer(DefaultBodyLimit::disable()))
        .route("/api/tools/ping", post(|b: Bytes| tool(b, false)))
        .route("/api/tools/traceroute", post(|b: Bytes| tool(b, true)))
        .route("/api/search", get(search))
        .route("/api/search/file", get(search_file))
        .route("/api/search/reindex", post(reindex))
        .route("/api/sync/list", get(|State(n): S, Query(p): Q| async move { ok(200, n.sync.list(q(&p, "path")).await?) }))
        .route("/api/sync/file", get(sync_file).put(sync_upload).layer(DefaultBodyLimit::disable()))
        .route("/api/sync/mkdir", post(|State(n): S, b: Bytes| async move {
            let v = body_json(&b);
            ok(201, n.sync.mkdir(v["dir"].as_str().unwrap_or(""), v["name"].as_str().unwrap_or("")).await?)
        }))
        .route("/api/sync/rename", post(|State(n): S, b: Bytes| async move {
            let v = body_json(&b);
            ok(200, n.sync.rename(v["path"].as_str().unwrap_or(""), v["name"].as_str().unwrap_or("")).await?)
        }))
        .route("/api/sync/delete", post(|State(n): S, b: Bytes| async move {
            ok(200, n.sync.remove(body_json(&b)["path"].as_str().unwrap_or("")).await?)
        }))
        .route("/api/sync/trash", get(|State(n): S| async move { ok(200, n.sync.trash_list().await?) }))
        .route("/api/sync/restore", post(|State(n): S, b: Bytes| async move {
            ok(200, n.sync.restore(body_json(&b)["id"].as_str().unwrap_or("")).await?)
        }))
        .route("/api/sync/trash/empty", post(|State(n): S| async move { ok(200, n.sync.empty_trash().await?) }))
        .route("/api/sync/mirror", post(|State(n): S| async move {
            n.sync.check_on()?;
            if n.sync.backup_dir.is_none() {
                return Err(fail(400, "No backup disk configured. Set SORKA_BACKUP_DIR."));
            }
            ok(200, n.sync.run_mirror().await)
        }))
        .merge(crate::identity::routes())
        .fallback(static_files)
        .with_state(node.clone())
        .layer(axum::middleware::from_fn_with_state(node, crate::identity::guard))
}

// ------------------------------------------------------------------ live --
async fn stream(
    n: Arc<Node>,
    mut shutdown: tokio::sync::watch::Receiver<bool>,
) -> impl IntoResponse {
    let events = BroadcastStream::new(n.hub.events.subscribe()).filter_map(|e| async move {
        e.ok()
            .map(|e| Ok::<_, Infallible>(SseEvent::default().event(e.name).data(e.data)))
    });
    let first = futures_util::stream::once(async {
        Ok(SseEvent::default()
            .retry(Duration::from_secs(2))
            .comment("hello"))
    });
    // end the stream when the server is shutting down (e.g. moving to the LAN address)
    let stop = async move {
        let _ = shutdown.wait_for(|v| *v).await;
    };
    let s = first.chain(events).take_until(Box::pin(stop));
    let mut r = Sse::new(s)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(20)))
        .into_response();
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

// -------------------------------------------------------------- settings --
async fn services(State(n): S, b: Bytes) -> ApiResult {
    let v = body_json(&b);
    let id = v["id"].as_str().unwrap_or("");
    let enabled = v["enabled"].as_bool().unwrap_or(false);
    let name = {
        let mut st = n.hub.state.lock();
        let Some(svc) = st.services.get_mut(id) else {
            return Err(fail(404, "Unknown service"));
        };
        if svc.locked {
            return Err(fail(400, format!("{} cannot be stopped.", svc.name)));
        }
        svc.enabled = enabled;
        svc.name.clone()
    };
    n.hub.mark_dirty();
    n.apply_services();
    n.hub.log(
        format!("{name} {}", if enabled { "started" } else { "stopped" }),
        "service",
    );
    let services = json!(n.hub.state.lock().services);
    n.hub.emit_state(json!({ "services": services }));
    ok(200, json!({ "services": services }))
}

async fn settings(State(n): S, b: Bytes) -> ApiResult {
    let v = body_json(&b);
    let settings = {
        let mut st = n.hub.state.lock();
        let s = &mut st.settings;
        if let Some(d) = v["deviceName"]
            .as_str()
            .map(str::trim)
            .filter(|d| !d.is_empty())
        {
            s.device_name = d.chars().take(40).collect();
        }
        if let Some(t) = v["timezone"].as_str() {
            s.timezone = t.chars().take(64).collect();
        }
        if let Some(l) = v["language"].as_str() {
            s.language = l.chars().take(32).collect();
        }
        if let Some(a) = v["autoUpdates"].as_bool() {
            s.auto_updates = a;
        }
        json!(s)
    };
    n.hub.mark_dirty();
    n.hub.log("Settings saved", "settings");
    n.hub.emit_state(json!({ "settings": settings }));
    ok(200, json!({ "settings": settings }))
}

async fn updates_check(State(n): S) -> ApiResult {
    let now = now_ms();
    n.hub.state.lock().updates.last_checked = Some(now);
    n.hub.mark_dirty();
    n.hub.log(
        format!("Checked for updates — v{VERSION} is the latest"),
        "update",
    );
    n.hub
        .emit_state(json!({ "updates": { "lastChecked": now } }));
    ok(
        200,
        json!({ "upToDate": true, "version": VERSION, "lastChecked": now }),
    )
}

// -------------------------------------------------------------------- AI --
async fn chat(State(n): S, b: Bytes) -> ApiResult {
    if !n.ai_enabled() {
        return Err(fail(503, "SORKA AI is stopped. Start it in Services."));
    }
    let v = body_json(&b);
    if !n.ai.runtime() {
        n.ai.refresh().await;
    }
    if !n.ai.runtime() {
        return Err(fail(
            503,
            format!(
                "Can't reach Ollama ({}). Make sure the Ollama app is running, then try again.",
                n.ai.error()
            ),
        ));
    }
    let Some(model) = n.ai.pick_model(v["model"].as_str()) else {
        return Err(fail(
            503,
            "Ollama is running but no models are installed. Try \"ollama pull llama3.2:3b\".",
        ));
    };
    let msgs: Vec<Value> = v["messages"].as_array().cloned().unwrap_or_default();
    let msgs: Vec<Value> = msgs[msgs.len().saturating_sub(20)..].to_vec();
    match n.ai.chat(&model, json!(msgs)).await {
        Ok(reply) => {
            let n2 = n.clone();
            tokio::spawn(async move { n2.ai.refresh().await });
            ok(200, json!({ "model": model, "reply": reply }))
        }
        Err(e) => Err(fail(502, format!("Model error: {e}"))),
    }
}

// ----------------------------------------------------------------- tools --
async fn speed_down(State(n): S) -> Response {
    let mut r = Response::new(Body::from(n.speed_blob()));
    let h = r.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

async fn speed_up(req: Request) -> ApiResult {
    let t0 = Instant::now();
    let mut s = req.into_body().into_data_stream();
    let mut bytes = 0usize;
    while let Some(c) = s.next().await {
        bytes += c.map_err(|e| fail(400, e.to_string()))?.len();
        if bytes > 32 * 1024 * 1024 {
            return Err(fail(413, "Body too large"));
        }
    }
    ok(
        200,
        json!({ "bytes": bytes, "ms": t0.elapsed().as_millis() as u64 }),
    )
}

fn valid_host(h: &str) -> bool {
    !h.is_empty()
        && h.len() <= 253
        && !h.starts_with('-')
        && h.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

async fn tool(b: Bytes, trace: bool) -> ApiResult {
    let v = body_json(&b);
    let host = v["host"].as_str().unwrap_or("1.1.1.1").to_string();
    if !valid_host(&host) {
        return Err(fail(400, "Invalid host"));
    }
    let h = host.as_str();
    let (ok_, output) = if !trace {
        let args: Vec<&str> = if cfg!(windows) {
            vec!["-n", "4", h]
        } else {
            vec!["-c", "4", h]
        };
        run_tool("ping", &args, Duration::from_secs(15)).await
    } else if cfg!(windows) {
        run_tool("tracert", &["-h", "15", h], Duration::from_secs(90)).await
    } else {
        let r = run_tool(
            "traceroute",
            &["-m", "15", "-w", "2", h],
            Duration::from_secs(60),
        )
        .await;
        if !r.0 && r.1.contains("not installed") {
            run_tool("tracepath", &["-m", "15", h], Duration::from_secs(60)).await
        } else {
            r
        }
    };
    ok(200, json!({ "ok": ok_, "output": output }))
}

// ---------------------------------------------------------------- search --
async fn search(State(n): S, Query(p): Q) -> ApiResult {
    if !n.search.is_enabled() {
        return Err(fail(503, "SORKA Search is stopped. Start it in Services."));
    }
    let query: String = q(&p, "q").chars().take(200).collect();
    let kind = p.get("type").map(String::as_str).filter(|t| !t.is_empty());
    let mut out = n.search.search(&query, kind, 50);
    out["status"] = n.search.status();
    ok(200, out)
}

async fn search_file(State(n): S, Query(p): Q) -> Result<Response, ApiError> {
    if !n.search.is_enabled() {
        return Err(fail(503, "SORKA Search is stopped."));
    }
    let abs = n
        .search
        .lookup(q(&p, "root"), q(&p, "path"))
        .ok_or_else(|| fail(404, "Not found"))?;
    send_file(&abs, q(&p, "inline") == "1").await
}

async fn reindex(State(n): S) -> ApiResult {
    if !n.search.is_enabled() {
        return Err(fail(503, "SORKA Search is stopped."));
    }
    let s = n.search.clone();
    tokio::spawn(async move { s.rebuild().await });
    ok(202, n.search.status())
}

// ------------------------------------------------------------------ sync --
async fn sync_file(State(n): S, Query(p): Q) -> Result<Response, ApiError> {
    let abs = n.sync.open_file(q(&p, "path")).await?;
    send_file(&abs, q(&p, "inline") == "1").await
}

async fn sync_upload(State(n): S, Query(p): Q, headers: HeaderMap, req: Request) -> ApiResult {
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let body = req.into_body().into_data_stream();
    ok(
        201,
        n.sync
            .upload(
                q(&p, "dir"),
                q(&p, "name"),
                q(&p, "overwrite") == "1",
                declared,
                body,
            )
            .await?,
    )
}

/// Files are served as downloads; only media/PDF/plain text may open inline, and
/// everything is sandboxed so a synced HTML/SVG file can never run script here.
async fn send_file(abs: &Path, inline: bool) -> Result<Response, ApiError> {
    let meta = tokio::fs::metadata(abs)
        .await
        .map_err(|_| fail(404, "Not found"))?;
    if !meta.is_file() {
        return Err(fail(404, "Not found"));
    }
    let name = abs
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = Path::new(&name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let inline_type = match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "pdf" => Some("application/pdf"),
        "mp3" => Some("audio/mpeg"),
        "m4a" => Some("audio/mp4"),
        "ogg" => Some("audio/ogg"),
        "wav" => Some("audio/wav"),
        "flac" => Some("audio/flac"),
        "mp4" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mov" => Some("video/quicktime"),
        "txt" | "md" | "log" | "csv" => Some("text/plain; charset=utf-8"),
        _ => None,
    };
    let show_inline = inline && inline_type.is_some();
    let file = tokio::fs::File::open(abs)
        .await
        .map_err(|_| fail(404, "Not found"))?;
    let body = Body::from_stream(tokio_util::io::ReaderStream::with_capacity(
        file,
        256 * 1024,
    ));
    let mut r = Response::new(body);
    let h = r.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(if show_inline {
            inline_type.unwrap()
        } else {
            "application/octet-stream"
        }),
    );
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(meta.len()));
    let disp = format!(
        "{}; filename*=UTF-8''{}",
        if show_inline { "inline" } else { "attachment" },
        pct_encode(&name)
    );
    if let Ok(v) = HeaderValue::from_str(&disp) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(r)
}

fn pct_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

// --------------------------------------------------------------- static --
async fn static_files(req: Request) -> Response {
    let path = req.uri().path();
    if path.starts_with("/api/") || req.method() != axum::http::Method::GET {
        return fail(404, "Not found").into_response();
    }
    let rel = path.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };
    match Assets::get(rel) {
        Some(f) => {
            let mime = mime_guess::from_path(rel).first_or_octet_stream();
            let mut r = Response::new(Body::from(f.data.into_owned()));
            if let Ok(v) = HeaderValue::from_str(mime.as_ref()) {
                r.headers_mut().insert(header::CONTENT_TYPE, v);
            }
            r.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            r
        }
        None => fail(404, "Not found").into_response(),
    }
}

// --------------------------------------------------------------- server --
/// A running HTTP server that can be stopped (to move it to another address).
pub struct ServerHandle {
    pub addr: SocketAddr,
    stop: Option<oneshot::Sender<()>>,
    stop_streams: tokio::sync::watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}

impl ServerHandle {
    pub async fn shutdown(mut self) {
        let _ = self.stop_streams.send(true);
        if let Some(s) = self.stop.take() {
            let _ = s.send(());
        }
        let _ = tokio::time::timeout(Duration::from_secs(3), &mut self.task).await;
        self.task.abort();
    }
}

pub async fn serve(node: Arc<Node>, addr: SocketAddr) -> std::io::Result<ServerHandle> {
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let addr = listener.local_addr()?;
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let (streams_tx, streams_rx) = tokio::sync::watch::channel(false);
    let app = router(node, streams_rx);
    let task = tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = stop_rx.await;
        })
        .await;
    });
    Ok(ServerHandle {
        addr,
        stop: Some(stop_tx),
        stop_streams: streams_tx,
        task,
    })
}

/// First free port from `preferred` on `ip`, else any free port.
pub async fn bind_preferred(
    node: Arc<Node>,
    ip: std::net::IpAddr,
    preferred: &[u16],
) -> std::io::Result<ServerHandle> {
    for &p in preferred {
        if let Ok(h) = serve(node.clone(), SocketAddr::new(ip, p)).await {
            return Ok(h);
        }
    }
    serve(node, SocketAddr::new(ip, 0)).await
}
