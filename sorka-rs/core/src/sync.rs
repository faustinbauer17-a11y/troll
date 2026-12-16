//! SORKA Sync: a shared folder every device can reach from the dashboard
//! (browse, upload, download, rename, delete-to-trash), with live change events
//! and an optional one-way mirror to a backup disk.

use crate::hub::{mtime_ms, now_ms, Hub};
use base64::Engine;
use bytes::Bytes;
use futures_util::{Stream, StreamExt};
use notify::{RecursiveMode, Watcher};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::cmp::Ordering as CmpOrdering;
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

const TRASH: &str = ".trash";
const PART: &str = ".sorka-part";
const MIRROR_EVERY: Duration = Duration::from_secs(10 * 60);

#[derive(Debug)]
pub struct SyncError {
    pub status: u16,
    pub msg: String,
}

fn err(status: u16, msg: impl Into<String>) -> SyncError {
    SyncError {
        status,
        msg: msg.into(),
    }
}

impl From<std::io::Error> for SyncError {
    fn from(e: std::io::Error) -> Self {
        match e.kind() {
            std::io::ErrorKind::NotFound => err(404, "Not found"),
            std::io::ErrorKind::AlreadyExists => err(409, "Already exists"),
            _ => err(500, e.to_string()),
        }
    }
}

type R<T> = Result<T, SyncError>;

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
}

/// Compare names like a person would: "file 2" before "file 10", case-insensitive.
fn natural_cmp(a: &str, b: &str) -> CmpOrdering {
    let (mut ai, mut bi) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return CmpOrdering::Equal,
            (None, _) => return CmpOrdering::Less,
            (_, None) => return CmpOrdering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let mut na = String::new();
                while let Some(c) = ai.peek().copied().filter(char::is_ascii_digit) {
                    na.push(c);
                    ai.next();
                }
                let mut nb = String::new();
                while let Some(c) = bi.peek().copied().filter(char::is_ascii_digit) {
                    nb.push(c);
                    bi.next();
                }
                let (ta, tb) = (na.trim_start_matches('0'), nb.trim_start_matches('0'));
                let o = ta.len().cmp(&tb.len()).then(ta.cmp(tb));
                if o != CmpOrdering::Equal {
                    return o;
                }
            }
            (Some(x), Some(y)) => {
                let o = x.to_lowercase().cmp(y.to_lowercase());
                if o != CmpOrdering::Equal {
                    return o;
                }
                ai.next();
                bi.next();
            }
        }
    }
}

pub fn check_name(name: &str) -> R<String> {
    let n = name.trim();
    let upper = n.to_ascii_uppercase();
    let stem = upper.split('.').next().unwrap_or("");
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem)
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit());
    if n.is_empty()
        || n.chars().count() > 255
        || n == "."
        || n == ".."
        || n.starts_with('.')
        || n.ends_with(PART)
        || n.ends_with('.')
        || reserved
        || n.chars().any(|c| {
            matches!(c, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*') || c.is_control()
        })
    {
        return Err(err(400, "Invalid name"));
    }
    Ok(n.to_string())
}

#[derive(Default, Clone)]
struct Totals {
    files: u64,
    folders: u64,
    bytes: u64,
    trash: u64,
}

#[derive(Clone)]
struct Mirror {
    running: bool,
    last_run: Option<u64>,
    copied: u64,
    bytes: u64,
    files: u64,
    error: Option<String>,
}

pub struct SyncService {
    pub root: PathBuf,
    real_root: Mutex<PathBuf>,
    pub backup_dir: Option<PathBuf>,
    pub max_upload: u64,
    hub: Arc<Hub>,
    enabled: AtomicBool,
    totals: Mutex<Totals>,
    mirror: Mutex<Mirror>,
    mirror_due: Mutex<Option<Instant>>,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
    tasks: Mutex<Vec<tokio::task::JoinHandle<()>>>,
}

impl SyncService {
    pub fn new(
        root: PathBuf,
        backup_dir: Option<PathBuf>,
        max_upload: u64,
        hub: Arc<Hub>,
    ) -> Arc<Self> {
        Arc::new(SyncService {
            real_root: Mutex::new(root.clone()),
            root,
            backup_dir,
            max_upload,
            hub,
            enabled: AtomicBool::new(false),
            totals: Mutex::new(Totals::default()),
            mirror: Mutex::new(Mirror {
                running: false,
                last_run: None,
                copied: 0,
                bytes: 0,
                files: 0,
                error: None,
            }),
            mirror_due: Mutex::new(None),
            watcher: Mutex::new(None),
            tasks: Mutex::new(vec![]),
        })
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Acquire)
    }

    fn changed(&self, dirs: Option<Vec<String>>) {
        if let Some(d) = dirs {
            self.hub.emit("sync", json!({ "dirs": d }));
        }
        self.hub.emit_state(json!({ "sync": self.status() }));
    }

    // ------------------------------------------------------------ lifecycle --
    pub fn set_enabled(self: &Arc<Self>, on: bool) {
        if self.enabled.swap(on, Ordering::AcqRel) == on {
            return;
        }
        if on {
            let _ = std::fs::create_dir_all(self.root.join(TRASH));
            if let Ok(r) = std::fs::canonicalize(&self.root) {
                *self.real_root.lock() = r;
            }
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
            let root = self.root.clone();
            let w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                if let Some(ev) = res.ok().filter(|e| crate::hub::is_content_change(&e.kind)) {
                    for p in ev.paths {
                        let Ok(rel) = p.strip_prefix(&root) else {
                            continue;
                        };
                        let rel = rel.to_string_lossy().replace('\\', "/");
                        if rel.starts_with(TRASH) || rel.contains(PART) {
                            continue;
                        }
                        let dir = Path::new(&rel)
                            .parent()
                            .map(|d| d.to_string_lossy().into_owned())
                            .unwrap_or_default();
                        let _ = tx.send(dir);
                    }
                }
            });
            if let Ok(mut w) = w {
                let _ = w.watch(&self.root, RecursiveMode::Recursive);
                *self.watcher.lock() = Some(w);
            }
            let me = self.clone();
            let watch_task = tokio::spawn(async move {
                me.recount().await;
                me.changed(None);
                while let Some(first) = rx.recv().await {
                    let mut dirs: HashSet<String> = HashSet::from([first]);
                    let started = Instant::now();
                    while started.elapsed() < Duration::from_secs(3) {
                        match tokio::time::timeout(Duration::from_millis(300), rx.recv()).await {
                            Ok(Some(d)) => {
                                dirs.insert(d);
                            }
                            _ => break,
                        }
                    }
                    me.recount().await;
                    me.changed(Some(dirs.into_iter().collect()));
                    me.schedule_mirror(Duration::from_secs(15));
                }
            });
            let me = self.clone();
            let mirror_task = tokio::spawn(async move {
                let mut last_periodic = Instant::now();
                loop {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    let due = me.mirror_due.lock().is_some_and(|d| Instant::now() >= d);
                    if due || (me.backup_dir.is_some() && last_periodic.elapsed() >= MIRROR_EVERY) {
                        *me.mirror_due.lock() = None;
                        last_periodic = Instant::now();
                        me.run_mirror().await;
                    }
                }
            });
            *self.tasks.lock() = vec![watch_task, mirror_task];
            self.schedule_mirror(Duration::from_secs(3));
        } else {
            *self.watcher.lock() = None;
            for t in self.tasks.lock().drain(..) {
                t.abort();
            }
        }
        self.changed(None);
    }

    fn assert_on(&self) -> R<()> {
        if self.is_enabled() {
            Ok(())
        } else {
            Err(err(503, "SORKA Sync is stopped. Start it in Services."))
        }
    }

    // ---------------------------------------------------------------- paths --
    /// Resolve a client path inside the sync root; refuses anything that escapes it.
    pub fn resolve(&self, rel: &str, must_exist: bool) -> R<PathBuf> {
        let clean = rel.replace('\\', "/");
        let mut abs = self.root.clone();
        for part in clean.split('/').filter(|p| !p.is_empty() && *p != ".") {
            if part == ".." || part == TRASH || part.ends_with(PART) || part.contains(':') {
                return Err(err(400, "Invalid path"));
            }
            let comp = Path::new(part).components().next();
            if !matches!(comp, Some(Component::Normal(_))) {
                return Err(err(400, "Invalid path"));
            }
            abs.push(part);
        }
        // Follow symlinks on the deepest existing ancestor and make sure we're still inside.
        let mut probe = abs.clone();
        while !probe.exists() {
            match probe.parent() {
                Some(p) => probe = p.to_path_buf(),
                None => return Err(err(400, "Invalid path")),
            }
        }
        let real = std::fs::canonicalize(&probe).map_err(|_| err(400, "Invalid path"))?;
        if !real.starts_with(&*self.real_root.lock()) {
            return Err(err(400, "Invalid path"));
        }
        if must_exist && !abs.exists() {
            return Err(err(404, "Not found"));
        }
        Ok(abs)
    }

    fn rel_of(&self, abs: &Path) -> String {
        abs.strip_prefix(&self.root)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default()
    }

    fn unique_name(dir: &Path, name: &str) -> String {
        if !dir.join(name).exists() {
            return name.to_string();
        }
        let p = Path::new(name);
        let (base, ext) = match (p.file_stem(), p.extension()) {
            (Some(s), Some(e)) => (
                s.to_string_lossy().into_owned(),
                format!(".{}", e.to_string_lossy()),
            ),
            _ => (name.to_string(), String::new()),
        };
        (1..)
            .map(|i| format!("{base} ({i}){ext}"))
            .find(|n| !dir.join(n).exists())
            .unwrap_or_default()
    }

    // ----------------------------------------------------------- operations --
    pub async fn list(&self, rel: &str) -> R<Value> {
        self.assert_on()?;
        let abs = self.resolve(rel, true)?;
        if !tokio::fs::metadata(&abs).await?.is_dir() {
            return Err(err(400, "Not a folder"));
        }
        let mut entries = vec![];
        let mut rd = tokio::fs::read_dir(&abs).await?;
        while let Ok(Some(e)) = rd.next_entry().await {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let Ok(meta) = tokio::fs::metadata(e.path()).await else {
                continue;
            };
            let dir = meta.is_dir();
            entries.push((name, dir, meta.len(), mtime_ms(&meta)));
        }
        entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| natural_cmp(&a.0, &b.0)));
        let entries: Vec<Value> = entries
            .into_iter()
            .map(|(name, dir, size, mtime)| json!({ "name": name, "type": if dir { "dir" } else { "file" }, "size": if dir { Value::Null } else { json!(size) }, "mtime": mtime }))
            .collect();
        Ok(json!({ "path": self.rel_of(&abs), "entries": entries }))
    }

    pub async fn open_file(&self, rel: &str) -> R<PathBuf> {
        self.assert_on()?;
        let abs = self.resolve(rel, true)?;
        if !tokio::fs::metadata(&abs).await?.is_file() {
            return Err(err(400, "Not a file"));
        }
        Ok(abs)
    }

    pub async fn upload<S, E>(
        &self,
        dir_rel: &str,
        name: &str,
        overwrite: bool,
        declared: Option<u64>,
        mut body: S,
    ) -> R<Value>
    where
        S: Stream<Item = Result<Bytes, E>> + Unpin,
        E: std::fmt::Display,
    {
        self.assert_on()?;
        let dir = self.resolve(dir_rel, true)?;
        if !tokio::fs::metadata(&dir).await?.is_dir() {
            return Err(err(400, "Not a folder"));
        }
        let mut file_name = check_name(name)?;
        if declared.is_some_and(|n| n > self.max_upload) {
            return Err(err(413, "File too large"));
        }
        if !overwrite {
            file_name = Self::unique_name(&dir, &file_name);
        }
        let tmp = dir.join(format!(".{file_name}.{}{PART}", now_ms()));
        let result: R<u64> = async {
            let mut f = tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp)
                .await?;
            let mut size = 0u64;
            while let Some(chunk) = body.next().await {
                let chunk = chunk.map_err(|e| err(400, format!("Upload interrupted: {e}")))?;
                size += chunk.len() as u64;
                if size > self.max_upload {
                    return Err(err(413, "File too large"));
                }
                f.write_all(&chunk).await?;
            }
            f.flush().await?;
            drop(f);
            let dest = dir.join(&file_name);
            if overwrite && dest.exists() {
                let _ = tokio::fs::remove_file(&dest).await;
            }
            tokio::fs::rename(&tmp, &dest).await?;
            Ok(size)
        }
        .await;
        match result {
            Ok(size) => {
                let rel = self.rel_of(&dir.join(&file_name));
                self.hub.log(format!("Synced: {rel}"), "sync");
                Ok(json!({ "path": rel, "size": size }))
            }
            Err(e) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                Err(if e.status == 500 {
                    err(500, format!("Upload failed: {}", e.msg))
                } else {
                    e
                })
            }
        }
    }

    pub async fn mkdir(&self, dir_rel: &str, name: &str) -> R<Value> {
        self.assert_on()?;
        let dir = self.resolve(dir_rel, true)?;
        let n = Self::unique_name(&dir, &check_name(name)?);
        tokio::fs::create_dir(dir.join(&n)).await?;
        Ok(json!({ "path": self.rel_of(&dir.join(n)) }))
    }

    pub async fn rename(&self, rel: &str, new_name: &str) -> R<Value> {
        self.assert_on()?;
        let abs = self.resolve(rel, true)?;
        if abs == self.root {
            return Err(err(400, "Cannot rename the root folder"));
        }
        let n = check_name(new_name)?;
        let dest = abs.parent().unwrap_or(&self.root).join(&n);
        if dest.exists() {
            return Err(err(409, format!("\"{n}\" already exists")));
        }
        tokio::fs::rename(&abs, &dest).await?;
        Ok(json!({ "path": self.rel_of(&dest) }))
    }

    /// Deleting moves to .trash so mistakes can be undone from any device.
    pub async fn remove(self: &Arc<Self>, rel: &str) -> R<Value> {
        self.assert_on()?;
        let abs = self.resolve(rel, true)?;
        if abs == self.root {
            return Err(err(400, "Cannot delete the root folder"));
        }
        let rel = self.rel_of(&abs);
        let id = format!("{}__{}", now_ms(), b64().encode(rel.as_bytes()));
        tokio::fs::rename(&abs, self.root.join(TRASH).join(&id)).await?;
        self.hub.log(format!("Moved to trash: {rel}"), "sync");
        let me = self.clone();
        tokio::spawn(async move {
            me.recount().await;
            me.changed(None);
        });
        Ok(json!({ "trashed": id }))
    }

    pub async fn trash_list(&self) -> R<Value> {
        self.assert_on()?;
        let mut out = vec![];
        if let Ok(mut rd) = tokio::fs::read_dir(self.root.join(TRASH)).await {
            while let Ok(Some(e)) = rd.next_entry().await {
                let id = e.file_name().to_string_lossy().into_owned();
                let Some((ts, enc)) = id.split_once("__") else {
                    continue;
                };
                let Ok(path) = b64()
                    .decode(enc)
                    .map(|b| String::from_utf8_lossy(&b).into_owned())
                else {
                    continue;
                };
                let Ok(meta) = e.metadata().await else {
                    continue;
                };
                out.push(json!({
                    "id": id, "path": path, "deletedAt": ts.parse::<u64>().unwrap_or(0),
                    "type": if meta.is_dir() { "dir" } else { "file" },
                    "size": if meta.is_dir() { Value::Null } else { json!(meta.len()) },
                }));
            }
        }
        out.sort_by(|a, b| b["deletedAt"].as_u64().cmp(&a["deletedAt"].as_u64()));
        Ok(json!({ "items": out }))
    }

    pub async fn restore(&self, id: &str) -> R<Value> {
        self.assert_on()?;
        let Some((ts, enc)) = id.split_once("__") else {
            return Err(err(400, "Invalid item"));
        };
        if ts.is_empty()
            || !ts.chars().all(|c| c.is_ascii_digit())
            || enc.is_empty()
            || !enc
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(err(400, "Invalid item"));
        }
        let src = self.root.join(TRASH).join(id);
        if !src.exists() {
            return Err(err(404, "Not in trash"));
        }
        let original = b64()
            .decode(enc)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .map_err(|_| err(400, "Invalid item"))?;
        let target = self.resolve(&original, false)?;
        let parent = target.parent().unwrap_or(&self.root).to_path_buf();
        tokio::fs::create_dir_all(&parent).await?;
        let name = Self::unique_name(
            &parent,
            &target
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
        );
        tokio::fs::rename(&src, parent.join(&name)).await?;
        self.hub.log(format!("Restored: {original}"), "sync");
        Ok(json!({ "path": self.rel_of(&parent.join(name)) }))
    }

    pub async fn empty_trash(self: &Arc<Self>) -> R<Value> {
        self.assert_on()?;
        let dir = self.root.join(TRASH);
        let _ = tokio::fs::remove_dir_all(&dir).await;
        tokio::fs::create_dir_all(&dir).await?;
        self.hub.log("Sync trash emptied", "sync");
        self.recount().await;
        self.changed(None);
        Ok(json!({ "ok": true }))
    }

    // --------------------------------------------------------------- totals --
    async fn recount(&self) {
        let root = self.root.clone();
        let t = tokio::task::spawn_blocking(move || {
            let mut t = Totals::default();
            let mut stack = vec![(root.clone(), 0usize)];
            while let Some((dir, depth)) = stack.pop() {
                let Ok(rd) = std::fs::read_dir(&dir) else {
                    continue;
                };
                for e in rd.flatten() {
                    if e.file_name().to_string_lossy().starts_with('.') {
                        continue;
                    }
                    let Ok(ft) = e.file_type() else { continue };
                    if ft.is_symlink() {
                        continue;
                    }
                    if ft.is_dir() {
                        t.folders += 1;
                        if depth < 64 {
                            stack.push((e.path(), depth + 1));
                        }
                    } else if ft.is_file() {
                        t.files += 1;
                        t.bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                    }
                }
            }
            t.trash = std::fs::read_dir(root.join(TRASH))
                .map(|r| r.count() as u64)
                .unwrap_or(0);
            t
        })
        .await
        .unwrap_or_default();
        *self.totals.lock() = t;
    }

    // --------------------------------------------------------------- mirror --
    fn schedule_mirror(&self, after: Duration) {
        if self.backup_dir.is_some() && self.is_enabled() {
            *self.mirror_due.lock() = Some(Instant::now() + after);
        }
    }

    /// One-way copy of new/changed files to the backup disk. Deletions are not
    /// mirrored, so a file removed by mistake is still on the backup.
    pub async fn run_mirror(&self) -> Value {
        let Some(backup) = self.backup_dir.clone() else {
            return json!({ "skipped": true });
        };
        if !self.is_enabled() {
            return json!({ "skipped": true });
        }
        {
            let mut m = self.mirror.lock();
            if m.running {
                return json!({ "skipped": true });
            }
            m.running = true;
        }
        self.changed(None);
        let root = self.root.clone();
        let (copied, bytes, files, error) = tokio::task::spawn_blocking(move || {
            let dest = backup.join("SORKA");
            let (mut copied, mut bytes, mut files) = (0u64, 0u64, 0u64);
            let mut stack = vec![(root.clone(), dest)];
            let res: std::io::Result<()> = (|| {
                while let Some((src, dst)) = stack.pop() {
                    std::fs::create_dir_all(&dst)?;
                    for e in std::fs::read_dir(&src)?.flatten() {
                        let name = e.file_name();
                        if name.to_string_lossy().starts_with('.') {
                            continue;
                        }
                        let ft = e.file_type()?;
                        if ft.is_symlink() {
                            continue;
                        }
                        let (s, d) = (e.path(), dst.join(&name));
                        if ft.is_dir() {
                            stack.push((s, d));
                            continue;
                        }
                        if !ft.is_file() {
                            continue;
                        }
                        files += 1;
                        let sm = e.metadata()?;
                        if let Ok(dm) = std::fs::metadata(&d) {
                            if dm.len() == sm.len()
                                && (mtime_ms(&dm) - mtime_ms(&sm)).abs() < 1000.0
                            {
                                continue;
                            }
                        }
                        let tmp = d.with_file_name(format!("{}{PART}", name.to_string_lossy()));
                        std::fs::copy(&s, &tmp)?;
                        let mtime = filetime::FileTime::from_last_modification_time(&sm);
                        filetime::set_file_mtime(&tmp, mtime)?;
                        std::fs::rename(&tmp, &d)?;
                        copied += 1;
                        bytes += sm.len();
                    }
                }
                Ok(())
            })();
            (copied, bytes, files, res.err().map(|e| e.to_string()))
        })
        .await
        .unwrap_or((0, 0, 0, Some("mirror task failed".into())));
        *self.mirror.lock() = Mirror {
            running: false,
            last_run: Some(now_ms()),
            copied,
            bytes,
            files,
            error: error.clone(),
        };
        if let Some(e) = &error {
            self.hub.log(format!("Backup mirror failed: {e}"), "sync");
        } else if copied > 0 {
            self.hub.log(
                format!(
                    "Backup mirror: copied {copied} file{}",
                    if copied > 1 { "s" } else { "" }
                ),
                "sync",
            );
        }
        self.changed(None);
        self.mirror_json()
    }

    fn mirror_json(&self) -> Value {
        let m = self.mirror.lock().clone();
        json!({ "running": m.running, "lastRun": m.last_run, "copied": m.copied, "bytes": m.bytes, "files": m.files, "error": m.error })
    }

    pub fn status(&self) -> Value {
        let t = self.totals.lock().clone();
        json!({
            "enabled": self.is_enabled(),
            "root": self.root.to_string_lossy(),
            "backupDir": self.backup_dir.as_ref().map(|b| b.to_string_lossy().into_owned()),
            "maxUpload": self.max_upload,
            "files": t.files, "folders": t.folders, "bytes": t.bytes, "trash": t.trash,
            "mirror": self.mirror_json(),
        })
    }

    pub fn check_on(&self) -> R<()> {
        self.assert_on()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert!(check_name("report.pdf").is_ok());
        assert!(check_name("Über Größe.txt").is_ok());
        for bad in [
            "",
            ".",
            "..",
            ".hidden",
            "a/b",
            "a\\b",
            "CON",
            "con.txt",
            "LPT1",
            "x:y",
            "what?",
            "trailing.",
            "f.sorka-part",
        ] {
            assert!(check_name(bad).is_err(), "{bad} should be rejected");
        }
    }

    #[test]
    fn natural_order() {
        let mut v = vec!["file 10", "File 2", "file 1", "apple"];
        v.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(v, vec!["apple", "file 1", "File 2", "file 10"]);
    }
}
