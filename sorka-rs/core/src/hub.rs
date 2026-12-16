//! Persisted state (settings, services, activity) and the event bus that pushes
//! live updates to every open dashboard over Server-Sent Events.

use indexmap::IndexMap;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::broadcast;

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn mtime_ms(meta: &std::fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub device_name: String,
    pub timezone: String,
    pub language: String,
    pub auto_updates: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Service {
    pub name: String,
    pub desc: String,
    pub icon: String,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub locked: bool,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Updates {
    pub last_checked: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Activity {
    pub text: String,
    pub kind: String,
    pub at: u64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct PersistState {
    pub settings: Settings,
    pub services: IndexMap<String, Service>,
    pub updates: Updates,
    pub activity: Vec<Activity>,
    pub identity: crate::identity::Identity,
}

fn default_services() -> IndexMap<String, Service> {
    let s = |name: &str, desc: &str, icon: &str, locked: bool| Service {
        name: name.into(),
        desc: desc.into(),
        icon: icon.into(),
        enabled: true,
        locked,
    };
    let mut m = IndexMap::new();
    m.insert(
        "core".into(),
        s(
            "SORKA Core",
            "Core system services and identity.",
            "cube",
            true,
        ),
    );
    m.insert(
        "ai".into(),
        s(
            "SORKA AI",
            "AI runtime and model management.",
            "brain",
            false,
        ),
    );
    m.insert(
        "connect".into(),
        s(
            "SORKA Connect",
            "Connect devices and sync data.",
            "link",
            false,
        ),
    );
    m.insert(
        "search".into(),
        s(
            "SORKA Search",
            "Privacy-first search engine.",
            "search",
            false,
        ),
    );
    m.insert(
        "sync".into(),
        s(
            "SORKA Sync",
            "Keep files in sync across devices.",
            "sync",
            false,
        ),
    );
    m.insert(
        "music".into(),
        s("SORKA Music", "Your music, anywhere.", "music", false),
    );
    m
}

impl PersistState {
    fn defaults() -> Self {
        PersistState {
            settings: Settings {
                device_name: "SORKA NODE".into(),
                timezone: iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".into()),
                language: "English".into(),
                auto_updates: true,
            },
            services: default_services(),
            updates: Updates::default(),
            activity: vec![],
            identity: crate::identity::Identity::new(),
        }
    }

    /// Load saved state, keeping only known services and filling in anything missing.
    fn load(file: &PathBuf) -> Self {
        let mut st = Self::defaults();
        let Ok(text) = std::fs::read_to_string(file) else {
            return st;
        };
        let Ok(saved) = serde_json::from_str::<Value>(&text) else {
            return st;
        };
        if let Some(s) = saved.get("settings") {
            if let Some(v) = s.get("deviceName").and_then(Value::as_str) {
                st.settings.device_name = v.into()
            }
            if let Some(v) = s.get("timezone").and_then(Value::as_str) {
                st.settings.timezone = v.into()
            }
            if let Some(v) = s.get("language").and_then(Value::as_str) {
                st.settings.language = v.into()
            }
            if let Some(v) = s.get("autoUpdates").and_then(Value::as_bool) {
                st.settings.auto_updates = v
            }
        }
        for (id, svc) in st.services.iter_mut() {
            if !svc.locked {
                if let Some(v) = saved
                    .pointer(&format!("/services/{id}/enabled"))
                    .and_then(Value::as_bool)
                {
                    svc.enabled = v;
                }
            }
        }
        st.updates.last_checked = saved
            .pointer("/updates/lastChecked")
            .and_then(Value::as_u64);
        if let Some(list) = saved
            .get("activity")
            .and_then(|a| serde_json::from_value::<Vec<Activity>>(a.clone()).ok())
        {
            st.activity = list.into_iter().take(50).collect();
        }
        if let Some(id) = saved
            .get("identity")
            .and_then(|v| serde_json::from_value::<crate::identity::Identity>(v.clone()).ok())
        {
            st.identity = id;
        }
        st
    }
}

/// One server-sent event: name + JSON payload.
#[derive(Clone)]
pub struct Event {
    pub name: &'static str,
    pub data: String,
}

pub struct Hub {
    pub state: Mutex<PersistState>,
    state_file: PathBuf,
    dirty: AtomicBool,
    pub events: broadcast::Sender<Event>,
}

impl Hub {
    pub fn new(state_file: PathBuf) -> Arc<Self> {
        let (tx, _) = broadcast::channel(256);
        let hub = Arc::new(Hub {
            state: Mutex::new(PersistState::load(&state_file)),
            state_file,
            dirty: AtomicBool::new(false),
            events: tx,
        });
        // Save at most twice a second, and only when something changed.
        let h = hub.clone();
        tokio::spawn(async move {
            let mut iv = tokio::time::interval(Duration::from_millis(500));
            loop {
                iv.tick().await;
                h.flush();
            }
        });
        hub
    }

    pub fn flush(&self) {
        if self.dirty.swap(false, Ordering::AcqRel) {
            let text = serde_json::to_string_pretty(&*self.state.lock()).unwrap_or_default();
            if let Some(dir) = self.state_file.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let tmp = self.state_file.with_extension("json.tmp");
            if std::fs::write(&tmp, text).is_ok() {
                let _ = std::fs::rename(&tmp, &self.state_file);
            }
        }
    }

    pub fn mark_dirty(&self) {
        self.dirty.store(true, Ordering::Release);
    }

    pub fn emit(&self, name: &'static str, data: Value) {
        let _ = self.events.send(Event {
            name,
            data: data.to_string(),
        });
    }

    pub fn activity_json(&self) -> Value {
        json!(self
            .state
            .lock()
            .activity
            .iter()
            .take(20)
            .collect::<Vec<_>>())
    }

    /// Add an entry to Recent Activity and push it to every dashboard.
    pub fn log(&self, text: impl Into<String>, kind: &str) {
        {
            let mut st = self.state.lock();
            st.activity.insert(
                0,
                Activity {
                    text: text.into(),
                    kind: kind.into(),
                    at: now_ms(),
                },
            );
            st.activity.truncate(50);
        }
        self.mark_dirty();
        self.emit("state", json!({ "activity": self.activity_json() }));
    }

    /// Emit a state patch and always include the latest activity list.
    pub fn emit_state(&self, mut patch: Value) {
        if let Some(obj) = patch.as_object_mut() {
            obj.insert("activity".into(), self.activity_json());
        }
        self.emit("state", patch);
    }
}

/// True for file-system events that change content: creating, writing, renaming
/// or deleting. Reads (access) and metadata-only events are ignored; otherwise
/// our own directory scans would trigger new scans forever.
pub fn is_content_change(kind: &notify::EventKind) -> bool {
    use notify::event::ModifyKind;
    use notify::EventKind;
    match kind {
        EventKind::Create(_) | EventKind::Remove(_) => true,
        EventKind::Modify(ModifyKind::Metadata(_)) => false,
        EventKind::Modify(_) => true,
        _ => false,
    }
}
