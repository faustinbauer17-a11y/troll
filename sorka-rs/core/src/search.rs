//! SORKA Search: private full-text search over your own folders. File names and
//! the text of text-like files go into an in-memory inverted index that is kept
//! fresh by a file watcher plus a periodic rescan.

use crate::hub::{mtime_ms, Hub};
use notify::{RecursiveMode, Watcher};
use parking_lot::{Mutex, RwLock};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const MAX_TEXT_BYTES: u64 = 1024 * 1024; // read text of files up to 1 MB
const KEEP_TEXT_CHARS: usize = 16 * 1024; // keep the start of each text for snippets
const MAX_FILES: usize = 100_000;
const RESCAN: Duration = Duration::from_secs(5 * 60);

const TEXT_EXT: &[&str] = &[
    "txt", "md", "markdown", "rst", "csv", "tsv", "json", "yaml", "yml", "toml", "ini", "cfg",
    "conf", "log", "xml", "html", "htm", "css", "scss", "js", "mjs", "cjs", "ts", "tsx", "jsx",
    "vue", "svelte", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs",
    "php", "sh", "bash", "zsh", "ps1", "bat", "sql", "lua", "r", "pl", "tex", "srt", "vtt", "org",
    "adoc",
];
const SKIP_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    ".trash",
    ".cache",
    "__pycache__",
    ".venv",
    "venv",
    "dist",
    "build",
    ".next",
    "target",
];
const STOP: &[&str] = &[
    "the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "her", "was", "one",
    "our", "out", "his", "has", "had", "how", "its", "may", "new", "now", "old", "see", "two",
    "way", "who", "did", "get", "let", "put", "say", "she", "too", "use", "that", "with", "this",
    "from", "they", "will", "have", "been", "were", "what", "when", "your", "which", "their",
    "there", "than", "then", "them", "into", "more", "some", "such", "only", "also", "just",
    "like", "over", "very", "most",
];

pub fn tokenize(text: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let flush = |cur: &mut String, out: &mut Vec<String>| {
        let n = cur.chars().count();
        if (2..=40).contains(&n) && !STOP.contains(&cur.as_str()) {
            out.push(std::mem::take(cur));
        } else {
            cur.clear();
        }
    };
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            cur.extend(ch.to_lowercase());
        } else if !cur.is_empty() {
            flush(&mut cur, &mut out);
        }
    }
    if !cur.is_empty() {
        flush(&mut cur, &mut out);
    }
    out
}

/// "TaxReturn_2024-final.pdf" -> tax, return, 2024, final, pdf
fn name_tokens(name: &str) -> Vec<String> {
    let mut s = String::with_capacity(name.len() + 8);
    let mut prev_lower = false;
    for ch in name.chars() {
        if ch.is_uppercase() && prev_lower {
            s.push(' ');
        }
        prev_lower = ch.is_lowercase();
        s.push(if ch == '_' || ch == '.' || ch == '-' {
            ' '
        } else {
            ch
        });
    }
    tokenize(&s)
}

pub fn file_kind(ext: &str) -> &'static str {
    match ext {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "heic" | "svg" | "bmp" | "tiff" | "raw" => {
            "image"
        }
        "mp3" | "flac" | "wav" | "m4a" | "ogg" | "aac" | "opus" => "audio",
        "mp4" | "mkv" | "mov" | "avi" | "webm" => "video",
        "pdf" | "doc" | "docx" | "odt" | "rtf" | "pages" | "txt" | "md" | "markdown" | "rst"
        | "tex" | "org" | "adoc" | "xls" | "xlsx" | "ods" | "csv" | "ppt" | "pptx" | "key" => {
            "document"
        }
        "zip" | "tar" | "gz" | "7z" | "rar" | "bz2" | "xz" => "archive",
        e if TEXT_EXT.contains(&e) => "code",
        _ => "other",
    }
}

fn ext_of(name: &str) -> String {
    Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

#[derive(Clone, Serialize)]
pub struct Root {
    pub label: String,
    pub path: PathBuf,
}

struct Doc {
    root: usize,
    abs: PathBuf,
    rel: String,
    name: String,
    ext: String,
    size: u64,
    mtime: f64,
    text: Option<String>,
    terms: Vec<String>,
}

#[derive(Default)]
struct Index {
    docs: HashMap<u32, Doc>,
    by_path: HashMap<PathBuf, u32>,
    postings: HashMap<String, HashMap<u32, f32>>,
    next_id: u32,
}

impl Index {
    fn remove(&mut self, abs: &Path) {
        let Some(id) = self.by_path.remove(abs) else {
            return;
        };
        if let Some(doc) = self.docs.remove(&id) {
            for t in &doc.terms {
                if let Some(p) = self.postings.get_mut(t) {
                    p.remove(&id);
                    if p.is_empty() {
                        self.postings.remove(t);
                    }
                }
            }
        }
    }

    fn add(&mut self, mut doc: Doc, weights: HashMap<String, f32>) {
        self.next_id += 1;
        let id = self.next_id;
        for (t, w) in &weights {
            self.postings.entry(t.clone()).or_default().insert(id, *w);
        }
        doc.terms = weights.into_keys().collect();
        self.by_path.insert(doc.abs.clone(), id);
        self.docs.insert(id, doc);
    }
}

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stats {
    files: usize,
    text_files: usize,
    terms: usize,
    last_indexed: Option<u64>,
    duration_ms: u64,
    truncated: bool,
}

pub struct SearchIndex {
    pub roots: Vec<Root>,
    hub: Arc<Hub>,
    index: RwLock<Index>,
    stats: Mutex<Stats>,
    pub enabled: AtomicBool,
    indexing: AtomicBool,
    pending: AtomicBool,
    watchers: Mutex<Vec<notify::RecommendedWatcher>>,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

/// Read a file and work out its search terms (runs off the async runtime).
fn build_doc(
    root_idx: usize,
    root: &Path,
    abs: &Path,
    meta: &std::fs::Metadata,
) -> (Doc, HashMap<String, f32>) {
    let name = abs
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = ext_of(&name);
    let mut text = None;
    if (TEXT_EXT.contains(&ext.as_str()) || ext.is_empty()) && meta.len() <= MAX_TEXT_BYTES {
        if let Ok(buf) = std::fs::read(abs) {
            if !buf[..buf.len().min(4096)].contains(&0) {
                text = Some(String::from_utf8_lossy(&buf).into_owned());
            }
        }
    }
    let mut w: HashMap<String, f32> = HashMap::new();
    for t in name_tokens(&name) {
        *w.entry(t).or_default() += 5.0;
    }
    let dir_rel = abs
        .parent()
        .and_then(|p| p.strip_prefix(root).ok())
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    for t in name_tokens(&dir_rel) {
        *w.entry(t).or_default() += 1.5;
    }
    if let Some(t) = &text {
        for tok in tokenize(t) {
            *w.entry(tok).or_default() += 1.0;
        }
    }
    let rel = abs
        .strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default();
    let doc = Doc {
        root: root_idx,
        abs: abs.to_path_buf(),
        rel,
        name,
        ext,
        size: meta.len(),
        mtime: mtime_ms(meta),
        text: text.map(|t| t.chars().take(KEEP_TEXT_CHARS).collect()),
        terms: vec![],
    };
    (doc, w)
}

fn snippet(text: &str, words: &[String]) -> String {
    let chars: Vec<char> = text.chars().collect();
    let lower: Vec<char> = chars
        .iter()
        .map(|c| c.to_lowercase().next().unwrap_or(*c))
        .collect();
    let mut at = None;
    for w in words {
        let wc: Vec<char> = w.chars().collect();
        if wc.is_empty() || wc.len() > lower.len() {
            continue;
        }
        if let Some(i) = (0..=lower.len() - wc.len()).find(|&i| lower[i..i + wc.len()] == wc[..]) {
            at = Some(i);
            break;
        }
    }
    let squash = |s: &[char]| {
        s.iter()
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    };
    match at {
        None => squash(&chars[..chars.len().min(160)]),
        Some(i) => {
            let start = i.saturating_sub(70);
            let end = (start + 200).min(chars.len());
            format!(
                "{}{}{}",
                if start > 0 { "…" } else { "" },
                squash(&chars[start..end]),
                if end < chars.len() { "…" } else { "" }
            )
        }
    }
}

impl SearchIndex {
    pub fn new(roots: Vec<Root>, hub: Arc<Hub>) -> Arc<Self> {
        Arc::new(SearchIndex {
            roots,
            hub,
            index: RwLock::new(Index::default()),
            stats: Mutex::new(Stats::default()),
            enabled: AtomicBool::new(false),
            indexing: AtomicBool::new(false),
            pending: AtomicBool::new(false),
            watchers: Mutex::new(vec![]),
            task: Mutex::new(None),
        })
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Acquire)
    }

    fn changed(&self) {
        self.hub.emit_state(json!({ "search": self.status() }));
    }

    pub fn set_enabled(self: &Arc<Self>, on: bool) {
        if self.enabled.swap(on, Ordering::AcqRel) == on {
            return;
        }
        if on {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<()>();
            let mut ws = vec![];
            for r in &self.roots {
                let tx = tx.clone();
                let w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                    if let Some(ev) = res.ok().filter(|e| crate::hub::is_content_change(&e.kind)) {
                        let hidden = ev.paths.iter().all(|p| {
                            p.components().any(|c| {
                                let s = c.as_os_str().to_string_lossy();
                                s.starts_with('.') || s == "node_modules"
                            })
                        });
                        if !hidden {
                            let _ = tx.send(());
                        }
                    }
                });
                if let Ok(mut w) = w {
                    if w.watch(&r.path, RecursiveMode::Recursive).is_ok() {
                        ws.push(w);
                    }
                }
            }
            *self.watchers.lock() = ws;
            let me = self.clone();
            let task = tokio::spawn(async move {
                me.rebuild().await;
                let mut rescan = tokio::time::interval(RESCAN);
                rescan.tick().await;
                loop {
                    tokio::select! {
                        _ = rescan.tick() => me.rebuild().await,
                        Some(()) = rx.recv() => {
                            // wait until changes settle (but never more than 10 s)
                            let started = Instant::now();
                            while started.elapsed() < Duration::from_secs(10) {
                                match tokio::time::timeout(Duration::from_millis(1500), rx.recv()).await {
                                    Ok(Some(())) => continue,
                                    _ => break,
                                }
                            }
                            me.rebuild().await;
                        }
                    }
                }
            });
            *self.task.lock() = Some(task);
        } else {
            if let Some(t) = self.task.lock().take() {
                t.abort();
            }
            self.watchers.lock().clear();
            *self.index.write() = Index::default();
            let mut s = self.stats.lock();
            s.files = 0;
            s.text_files = 0;
            s.terms = 0;
        }
        self.changed();
    }

    /// Incremental rebuild: only re-reads files whose size or mtime changed.
    pub async fn rebuild(self: &Arc<Self>) {
        if !self.is_enabled() {
            return;
        }
        if self.indexing.swap(true, Ordering::AcqRel) {
            self.pending.store(true, Ordering::Release);
            return;
        }
        loop {
            let first = self.stats.lock().last_indexed.is_none();
            self.changed();
            let me = self.clone();
            let t0 = Instant::now();
            let truncated = tokio::task::spawn_blocking(move || me.rebuild_blocking())
                .await
                .unwrap_or(false);
            {
                let idx = self.index.read();
                let mut s = self.stats.lock();
                s.files = idx.docs.len();
                s.text_files = idx.docs.values().filter(|d| d.text.is_some()).count();
                s.terms = idx.postings.len();
                s.last_indexed = Some(crate::hub::now_ms());
                s.duration_ms = t0.elapsed().as_millis() as u64;
                s.truncated = truncated;
            }
            if first {
                let s = self.stats.lock().clone();
                self.hub.log(
                    format!(
                        "Search index ready — {} files in {} ms",
                        s.files, s.duration_ms
                    ),
                    "search",
                );
            }
            // changes that arrived while indexing: go round once more
            if !self.pending.swap(false, Ordering::AcqRel) || !self.is_enabled() {
                break;
            }
        }
        self.indexing.store(false, Ordering::Release);
        self.changed();
    }

    fn rebuild_blocking(&self) -> bool {
        let existing: HashMap<PathBuf, (u64, f64)> = self
            .index
            .read()
            .docs
            .values()
            .map(|d| (d.abs.clone(), (d.size, d.mtime)))
            .collect();
        let mut seen: HashSet<PathBuf> = HashSet::new();
        let mut fresh: Vec<(Doc, HashMap<String, f32>)> = vec![];
        let mut count = 0usize;
        let mut truncated = false;

        for (ri, root) in self.roots.iter().enumerate() {
            let mut stack = vec![root.path.clone()];
            while let Some(dir) = stack.pop() {
                if !self.is_enabled() {
                    return false;
                }
                let Ok(rd) = std::fs::read_dir(&dir) else {
                    continue;
                };
                for e in rd.flatten() {
                    let name = e.file_name().to_string_lossy().into_owned();
                    if name.starts_with('.') {
                        continue;
                    }
                    let Ok(ft) = e.file_type() else { continue };
                    if ft.is_symlink() {
                        continue;
                    }
                    let abs = e.path();
                    if ft.is_dir() {
                        if !SKIP_DIRS.contains(&name.as_str()) {
                            stack.push(abs);
                        }
                        continue;
                    }
                    if !ft.is_file() {
                        continue;
                    }
                    count += 1;
                    if count > MAX_FILES {
                        truncated = true;
                        break;
                    }
                    let Ok(meta) = e.metadata() else { continue };
                    seen.insert(abs.clone());
                    if let Some((size, mtime)) = existing.get(&abs) {
                        if *size == meta.len() && *mtime == mtime_ms(&meta) {
                            continue;
                        }
                    }
                    fresh.push(build_doc(ri, &root.path, &abs, &meta));
                }
                if truncated {
                    break;
                }
            }
            if truncated {
                break;
            }
        }

        let mut idx = self.index.write();
        for abs in existing.keys() {
            if !seen.contains(abs) {
                idx.remove(abs);
            }
        }
        for (doc, w) in fresh {
            let abs = doc.abs.clone();
            idx.remove(&abs);
            idx.add(doc, w);
        }
        truncated
    }

    /// AND query; the last word also matches as a prefix (results as you type).
    pub fn search(&self, q: &str, kind: Option<&str>, limit: usize) -> Value {
        let t0 = Instant::now();
        let words = tokenize(q);
        if words.is_empty() {
            return json!({ "query": q, "total": 0, "results": [], "ms": 0 });
        }
        let idx = self.index.read();
        let n = idx.docs.len().max(1) as f32;
        let mut scores: Option<HashMap<u32, f32>> = None;
        for (i, w) in words.iter().enumerate() {
            let mut term_scores: HashMap<u32, f32> = HashMap::new();
            let mut add_term = |term: &str, factor: f32| {
                if let Some(p) = idx.postings.get(term) {
                    let idf = (1.0 + n / p.len() as f32).ln();
                    for (id, wt) in p {
                        let s = (1.0 + wt.ln()) * idf * factor;
                        let e = term_scores.entry(*id).or_insert(0.0);
                        if s > *e {
                            *e = s;
                        }
                    }
                }
            };
            add_term(w, 1.0);
            if i == words.len() - 1 {
                let mut matched = 0;
                for term in idx.postings.keys() {
                    if term != w && term.starts_with(w.as_str()) {
                        add_term(term, 0.7);
                        matched += 1;
                        if matched > 200 {
                            break;
                        }
                    }
                }
            }
            scores = Some(match scores {
                None => term_scores,
                Some(mut acc) => {
                    acc.retain(|id, _| term_scores.contains_key(id));
                    for (id, s) in acc.iter_mut() {
                        *s += term_scores[id];
                    }
                    acc
                }
            });
        }
        let phrase = q.trim().to_lowercase();
        let mut ranked: Vec<(&Doc, f32)> = scores
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(id, s)| {
                idx.docs.get(&id).map(|d| {
                    (
                        d,
                        if d.name.to_lowercase().contains(&phrase) {
                            s * 2.0
                        } else {
                            s
                        },
                    )
                })
            })
            .filter(|(d, _)| kind.is_none_or(|k| file_kind(&d.ext) == k))
            .collect();
        ranked.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(
                    b.0.mtime
                        .partial_cmp(&a.0.mtime)
                        .unwrap_or(std::cmp::Ordering::Equal),
                )
        });
        let total = ranked.len();
        let results: Vec<Value> = ranked
            .into_iter()
            .take(limit)
            .map(|(d, s)| {
                json!({
                    "root": self.roots[d.root].label,
                    "path": d.rel,
                    "name": d.name,
                    "kind": file_kind(&d.ext),
                    "size": d.size,
                    "mtime": d.mtime,
                    "score": (s * 100.0).round() / 100.0,
                    "snippet": d.text.as_ref().map(|t| snippet(t, &words)),
                })
            })
            .collect();
        json!({ "query": q, "total": total, "ms": (t0.elapsed().as_secs_f64() * 10000.0).round() / 10.0, "results": results })
    }

    /// The absolute path of an indexed file (only indexed files may be opened).
    pub fn lookup(&self, root_label: &str, rel: &str) -> Option<PathBuf> {
        let root = self.roots.iter().find(|r| r.label == root_label)?;
        let abs = root
            .path
            .join(rel.replace('\\', "/").trim_start_matches('/'));
        if rel.split(['/', '\\']).any(|p| p == "..") || !abs.starts_with(&root.path) {
            return None;
        }
        self.index.read().by_path.contains_key(&abs).then_some(abs)
    }

    pub fn status(&self) -> Value {
        let s = self.stats.lock().clone();
        let mut v = json!({
            "enabled": self.is_enabled(),
            "indexing": self.indexing.load(Ordering::Acquire),
            "roots": self.roots.iter().map(|r| json!({ "label": r.label, "path": r.path.to_string_lossy() })).collect::<Vec<_>>(),
        });
        if let (Some(o), Ok(Value::Object(st))) = (v.as_object_mut(), serde_json::to_value(s)) {
            o.extend(st);
        }
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizes_names_and_text() {
        assert_eq!(
            name_tokens("TaxReturn_2024-final.pdf"),
            vec!["tax", "return", "2024", "final", "pdf"]
        );
        assert_eq!(
            tokenize("Über die Brücke, über!"),
            vec!["über", "die", "brücke", "über"]
        );
        assert!(tokenize("the and a").is_empty());
    }

    #[test]
    fn snippet_is_char_safe() {
        let t = "ÄÖÜ ".repeat(40) + "irrigation pump " + &"ß".repeat(300);
        let s = snippet(&t, &["irrigation".into()]);
        assert!(s.contains("irrigation pump"));
        assert!(s.starts_with('…') && s.ends_with('…'));
    }
}
