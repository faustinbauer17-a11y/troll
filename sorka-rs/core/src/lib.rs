//! SORKA NODE core: everything behind the dashboard. Used by the desktop app
//! and by the headless `sorka-node-server` binary.

pub mod ai;
pub mod devices;
pub mod http;
pub mod hub;
pub mod identity;
pub mod metrics;
pub mod search;
pub mod sync;

use bytes::Bytes;
use hub::{now_ms, Hub};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone)]
pub struct Config {
    pub state_file: PathBuf,
    pub sync_dir: PathBuf,
    pub backup_dir: Option<PathBuf>,
    pub max_upload: u64,
    pub search_roots: Vec<search::Root>,
    pub volumes: Option<Vec<(String, PathBuf)>>,
    pub ollama_host: Option<String>,
}

/// "Label:/path,Label2:/other" -> [(label, path)]. On Windows "C:\x" has a colon
/// of its own, so a label is only taken when the part before ':' isn't a drive letter.
pub fn parse_dirs(spec: &str) -> Vec<(String, PathBuf)> {
    spec.split(',')
        .filter_map(|pair| {
            let pair = pair.trim();
            if pair.is_empty() {
                return None;
            }
            let split = pair.find(':').filter(|&i| i > 1);
            Some(match split {
                Some(i) => (
                    pair[..i].trim().to_string(),
                    PathBuf::from(pair[i + 1..].trim()),
                ),
                None => {
                    let p = PathBuf::from(pair);
                    (
                        p.file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or_else(|| pair.into()),
                        p,
                    )
                }
            })
        })
        .collect()
}

impl Config {
    /// Configuration from environment variables, with the given defaults.
    pub fn from_env(default_state: PathBuf, default_sync: PathBuf) -> Self {
        let env = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
        let sync_dir = env("SORKA_SYNC_DIR")
            .map(PathBuf::from)
            .unwrap_or(default_sync);
        let backup_dir = env("SORKA_BACKUP_DIR").map(PathBuf::from).or_else(|| {
            let p = PathBuf::from("/mnt/backup");
            (cfg!(unix) && p.exists()).then_some(p)
        });
        let search_roots = match env("SORKA_SEARCH_DIRS") {
            Some(s) => parse_dirs(&s),
            None => {
                let mut v = vec![("Sync".to_string(), sync_dir.clone())];
                if let Some(docs) = metrics::dirs_home().map(|h| h.join("Documents")) {
                    v.push(("Documents".into(), docs));
                }
                v
            }
        }
        .into_iter()
        .filter(|(_, p)| p.exists() || *p == sync_dir)
        .map(|(label, path)| search::Root { label, path })
        .collect();
        Config {
            state_file: env("SORKA_STATE")
                .map(PathBuf::from)
                .unwrap_or(default_state),
            sync_dir,
            backup_dir,
            max_upload: env("SORKA_MAX_UPLOAD_MB")
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(10240)
                * 1024
                * 1024,
            search_roots,
            volumes: env("SORKA_VOLUMES").map(|v| parse_dirs(&v)),
            ollama_host: env("OLLAMA_HOST"),
        }
    }
}

pub struct Node {
    pub cfg: Config,
    pub hub: Arc<Hub>,
    pub sampler: Mutex<metrics::Sampler>,
    pub devices: Arc<devices::DeviceTracker>,
    pub ai: ai::Ai,
    pub search: Arc<search::SearchIndex>,
    pub sync: Arc<sync::SyncService>,
    pub started_at: u64,
    pub limiter: identity::Limiter,
    speed_blob: std::sync::OnceLock<Bytes>,
    hostname: String,
    platform: String,
}

impl Node {
    /// Start every service and background job. Must run inside a Tokio runtime.
    pub fn start(cfg: Config) -> Arc<Node> {
        let _ = std::fs::create_dir_all(&cfg.sync_dir);
        let hub = Hub::new(cfg.state_file.clone());
        let search = search::SearchIndex::new(cfg.search_roots.clone(), hub.clone());
        let sync = sync::SyncService::new(
            cfg.sync_dir.clone(),
            cfg.backup_dir.clone(),
            cfg.max_upload,
            hub.clone(),
        );
        let node = Arc::new(Node {
            ai: ai::Ai::new(cfg.ollama_host.clone()),
            cfg,
            hub: hub.clone(),
            sampler: Mutex::new(metrics::Sampler::new()),
            devices: devices::DeviceTracker::new(),
            search,
            sync,
            started_at: now_ms(),
            limiter: identity::Limiter::default(),
            speed_blob: std::sync::OnceLock::new(),
            hostname: sysinfo::System::host_name().unwrap_or_else(|_| "unknown".into()),
            platform: sysinfo::System::long_os_version()
                .unwrap_or_else(|_| std::env::consts::OS.into()),
        });
        hub.log(format!("SORKA NODE v{VERSION} started"), "system");
        node.apply_services();

        // metrics: once a second, on a plain thread (sysinfo calls block briefly)
        let n = node.clone();
        let rt = tokio::runtime::Handle::current();
        std::thread::Builder::new()
            .name("sorka-metrics".into())
            .spawn(move || loop {
                let latest = n.sampler.lock().tick();
                let hub = n.hub.clone();
                rt.spawn(async move { hub.emit("metrics", latest) });
                std::thread::sleep(Duration::from_secs(1));
            })
            .expect("metrics thread");

        let n = node.clone();
        tokio::spawn(async move {
            let mut iv = tokio::time::interval(Duration::from_secs(10));
            loop {
                iv.tick().await;
                for ip in n.devices.refresh().await {
                    n.hub.log(format!("Device connected: {ip}"), "device");
                }
            }
        });
        let n = node.clone();
        tokio::spawn(async move {
            let mut iv = tokio::time::interval(Duration::from_secs(15));
            loop {
                iv.tick().await;
                if let Some(count) = n.ai.refresh().await {
                    n.hub
                        .log(format!("SORKA AI connected — {count} models"), "ai");
                }
            }
        });
        let n = node.clone();
        tokio::spawn(async move {
            let mut iv = tokio::time::interval(Duration::from_secs(5));
            loop {
                iv.tick().await;
                let storage = n.sampler.lock().storage(&n.cfg.volumes);
                n.hub.emit_state(json!({
                    "storage": storage,
                    "network": metrics::network_info(),
                    "devices": n.devices.json(),
                    "ai": n.ai.status.lock().clone(),
                }));
            }
        });
        node
    }

    pub fn apply_services(&self) {
        let (sync_on, search_on) = {
            let st = self.hub.state.lock();
            (st.services["sync"].enabled, st.services["search"].enabled)
        };
        self.sync.set_enabled(sync_on);
        self.search.set_enabled(search_on);
    }

    /// Speed-test payload, created on first use.
    pub fn speed_blob(&self) -> Bytes {
        self.speed_blob.get_or_init(speed_blob).clone()
    }

    pub fn ai_enabled(&self) -> bool {
        self.hub.state.lock().services["ai"].enabled
    }

    pub fn snapshot(&self) -> Value {
        let (st, storage, history, latest, caps) = {
            let st = self.hub.state.lock().clone();
            let mut s = self.sampler.lock();
            let storage = s.storage(&self.cfg.volumes);
            (
                st,
                storage,
                json!(s.history),
                s.latest.clone(),
                (s.has_net(), s.has_disk()),
            )
        };
        json!({
            "version": VERSION,
            "hostname": self.hostname,
            "platform": self.platform,
            "arch": std::env::consts::ARCH,
            "startedAt": self.started_at,
            "settings": st.settings,
            "services": st.services,
            "updates": st.updates,
            "activity": st.activity.iter().take(20).collect::<Vec<_>>(),
            "identity": st.identity.profile(),
            "storage": storage,
            "network": metrics::network_info(),
            "devices": self.devices.json(),
            "ai": self.ai.status.lock().clone(),
            "search": self.search.status(),
            "sync": self.sync.status(),
            "history": history,
            "latest": if latest.is_null() { Value::Null } else { latest },
            "capabilities": { "netRates": caps.0, "diskRates": caps.1, "devices": self.devices.supported },
        })
    }
}

/// 16 MB of incompressible bytes for the speed test (generated once).
fn speed_blob() -> Bytes {
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15 ^ now_ms();
    let mut v = Vec::with_capacity(16 * 1024 * 1024);
    while v.len() < 16 * 1024 * 1024 {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        v.extend_from_slice(&x.to_le_bytes());
    }
    Bytes::from(v)
}

#[cfg(test)]
mod tests {
    use super::parse_dirs;

    #[test]
    fn dirs_spec() {
        let d = parse_dirs("Sync:/home/me/SORKA, Docs:/srv/docs");
        assert_eq!(d[0].0, "Sync");
        assert_eq!(d[1].1.to_string_lossy(), "/srv/docs");
        let w = parse_dirs("Data:D:\\Files,C:\\Users\\me\\Docs");
        assert_eq!(w[0].0, "Data");
        assert_eq!(w[0].1.to_string_lossy(), "D:\\Files");
        assert_eq!(w[1].1.to_string_lossy(), "C:\\Users\\me\\Docs");
    }
}
