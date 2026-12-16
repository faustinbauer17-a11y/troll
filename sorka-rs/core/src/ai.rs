//! Local AI through Ollama. Finds Ollama on whichever local address it answers,
//! accepting OLLAMA_HOST in any form Ollama itself accepts.

use parking_lot::Mutex;
use serde_json::{json, Value};
use std::time::Duration;

pub fn normalize_ollama_host(v: &str) -> Option<String> {
    let mut h = v.trim().to_string();
    if h.is_empty() {
        return None;
    }
    if let Some(rest) = h
        .strip_prefix("http://")
        .or_else(|| h.strip_prefix("https://"))
    {
        h = rest.to_string();
    }
    let scheme = if v.trim().starts_with("https://") {
        "https"
    } else {
        "http"
    };
    let h = h.trim_end_matches('/');
    let (host, port) = if let Some(stripped) = h.strip_prefix('[') {
        // [::1]:11434 or [::]
        let end = stripped.find(']')?;
        let host = &stripped[..end];
        let port = stripped[end + 1..].strip_prefix(':').unwrap_or("11434");
        (
            format!("[{}]", if host == "::" { "::1" } else { host }),
            port.to_string(),
        )
    } else {
        match h.rsplit_once(':') {
            Some((host, port)) if port.chars().all(|c| c.is_ascii_digit()) && !port.is_empty() => {
                (host.to_string(), port.to_string())
            }
            _ => (h.to_string(), "11434".to_string()),
        }
    };
    let host = if host == "0.0.0.0" || host.is_empty() {
        "127.0.0.1".to_string()
    } else {
        host
    };
    Some(format!("{scheme}://{host}:{port}"))
}

pub struct Ai {
    client: reqwest::Client,
    candidates: Vec<String>,
    base: Mutex<String>,
    pub status: Mutex<Value>,
    last_error: Mutex<Option<String>>,
}

impl Ai {
    pub fn new(ollama_host: Option<String>) -> Self {
        let mut candidates: Vec<String> = vec![];
        for c in [
            ollama_host.as_deref().and_then(normalize_ollama_host),
            Some("http://127.0.0.1:11434".into()),
            Some("http://localhost:11434".into()),
            Some("http://[::1]:11434".into()),
        ]
        .into_iter()
        .flatten()
        {
            if !candidates.contains(&c) {
                candidates.push(c);
            }
        }
        let base = candidates[0].clone();
        Ai {
            client: reqwest::Client::builder()
                .no_proxy()
                .build()
                .expect("http client"),
            status: Mutex::new(
                json!({ "runtime": false, "models": [], "running": [], "checkedAt": 0, "error": null, "url": base }),
            ),
            base: Mutex::new(base),
            candidates,
            last_error: Mutex::new(None),
        }
    }

    async fn get(&self, base: &str, path: &str, timeout: Duration) -> Result<Value, String> {
        let res = self
            .client
            .get(format!("{base}{path}"))
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| describe(base, &e, timeout))?;
        read_json(base, res).await
    }

    pub fn runtime(&self) -> bool {
        self.status.lock()["runtime"].as_bool().unwrap_or(false)
    }

    /// Refresh models; returns Some(count) when the runtime was just (re)connected.
    pub async fn refresh(&self) -> Option<usize> {
        let current = self.base.lock().clone();
        let mut order = vec![current.clone()];
        order.extend(self.candidates.iter().filter(|c| **c != current).cloned());
        let mut errors = vec![];
        let mut tags = None;
        for base in order {
            match self.get(&base, "/api/tags", Duration::from_secs(8)).await {
                Ok(t) => {
                    *self.base.lock() = base;
                    tags = Some(t);
                    break;
                }
                Err(e) => errors.push(e),
            }
        }
        let base = self.base.lock().clone();
        let was = self.runtime();
        let Some(tags) = tags else {
            let err = errors.join(" | ");
            if self.last_error.lock().as_deref() != Some(&err) {
                eprintln!("Ollama not reachable: {err}");
            }
            *self.last_error.lock() = Some(err.clone());
            *self.status.lock() = json!({ "runtime": false, "models": [], "running": [], "checkedAt": crate::hub::now_ms(), "error": err, "url": base });
            return None;
        };
        *self.last_error.lock() = None;
        let ps = self
            .get(&base, "/api/ps", Duration::from_secs(8))
            .await
            .unwrap_or(json!({ "models": [] }));
        let running: Vec<Value> = ps["models"]
            .as_array()
            .map(|a| a.iter().map(|m| json!({ "name": m["name"], "size": m["size"], "vram": m["size_vram"].as_u64().unwrap_or(0) })).collect())
            .unwrap_or_default();
        let models: Vec<Value> = tags["models"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|m| {
                        json!({
                            "name": m["name"],
                            "size": m["size"],
                            "family": m["details"]["family"].as_str().unwrap_or(""),
                            "params": m["details"]["parameter_size"].as_str().unwrap_or(""),
                            "active": running.iter().any(|r| r["name"] == m["name"]),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let count = models.len();
        *self.status.lock() = json!({ "runtime": true, "models": models, "running": running, "checkedAt": crate::hub::now_ms(), "error": null, "url": base });
        (!was).then_some(count)
    }

    /// Pick the model: requested, else a loaded one, else the first installed.
    pub fn pick_model(&self, requested: Option<&str>) -> Option<String> {
        if let Some(m) = requested.filter(|m| !m.is_empty()) {
            return Some(m.to_string());
        }
        let st = self.status.lock();
        st["running"][0]["name"]
            .as_str()
            .or_else(|| st["models"][0]["name"].as_str())
            .map(String::from)
    }

    pub fn error(&self) -> String {
        self.status.lock()["error"]
            .as_str()
            .unwrap_or("unknown error")
            .to_string()
    }

    pub async fn chat(&self, model: &str, messages: Value) -> Result<String, String> {
        let base = self.base.lock().clone();
        let timeout = Duration::from_secs(180);
        let res = self
            .client
            .post(format!("{base}/api/chat"))
            .timeout(timeout)
            .json(&json!({ "model": model, "stream": false, "messages": messages }))
            .send()
            .await
            .map_err(|e| describe(&base, &e, timeout))?;
        let out = read_json(&base, res).await?;
        Ok(out["message"]["content"].as_str().unwrap_or("").to_string())
    }
}

fn describe(base: &str, e: &reqwest::Error, timeout: Duration) -> String {
    if e.is_timeout() {
        return format!("no answer from {base} within {}s", timeout.as_secs());
    }
    if e.is_connect() {
        return format!("{base}: connection refused (is Ollama running?)");
    }
    format!("{base}: {e}")
}

async fn read_json(base: &str, res: reqwest::Response) -> Result<Value, String> {
    let status = res.status();
    if !status.is_success() {
        let body = res.text().await.unwrap_or_default();
        let body: String = body.chars().take(200).collect();
        return Err(format!(
            "Ollama answered {}{}",
            status.as_u16(),
            if body.is_empty() {
                String::new()
            } else {
                format!(": {body}")
            }
        ));
    }
    res.json::<Value>()
        .await
        .map_err(|e| format!("{base}: bad response ({e})"))
}

#[cfg(test)]
mod tests {
    use super::normalize_ollama_host as n;

    #[test]
    fn ollama_host_forms() {
        assert_eq!(n("0.0.0.0").unwrap(), "http://127.0.0.1:11434");
        assert_eq!(n("0.0.0.0:11500").unwrap(), "http://127.0.0.1:11500");
        assert_eq!(n("http://myhost:1234/").unwrap(), "http://myhost:1234");
        assert_eq!(n("myhost").unwrap(), "http://myhost:11434");
        assert_eq!(n("[::]").unwrap(), "http://[::1]:11434");
        assert!(n("  ").is_none());
    }
}
