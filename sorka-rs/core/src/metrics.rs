//! Live system metrics. Unlike the Node version, these work on Windows too:
//! network throughput and disk activity come from sysinfo on every OS.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::time::Instant;
use sysinfo::{CpuRefreshKind, Disks, Networks, System};

pub const HISTORY: usize = 120;

#[derive(Default, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub cpu: VecDeque<f64>,
    pub ram: VecDeque<f64>,
    pub net_rx: VecDeque<u64>,
    pub net_tx: VecDeque<u64>,
    pub disk_r: VecDeque<u64>,
    pub disk_w: VecDeque<u64>,
}

fn push<T>(q: &mut VecDeque<T>, v: T) {
    q.push_back(v);
    while q.len() > HISTORY {
        q.pop_front();
    }
}

#[allow(clippy::new_without_default)]
pub struct Sampler {
    sys: System,
    nets: Option<Networks>,
    disks: Option<Disks>,
    last: Instant,
    pub history: History,
    pub latest: Value,
}

fn is_loopback(name: &str) -> bool {
    name == "lo" || name.to_ascii_lowercase().contains("loopback")
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

impl Default for Sampler {
    fn default() -> Self {
        Self::new()
    }
}

impl Sampler {
    pub fn new() -> Self {
        let mut sys = System::new().expect("system information is not available");
        sys.refresh_cpu_specifics(CpuRefreshKind::everything());
        sys.refresh_memory();
        Sampler {
            sys,
            nets: Networks::new_with_refreshed_list().ok(),
            disks: Disks::new_with_refreshed_list().ok(),
            last: Instant::now(),
            history: History::default(),
            latest: Value::Null,
        }
    }

    pub fn has_net(&self) -> bool {
        self.nets.is_some()
    }
    pub fn has_disk(&self) -> bool {
        self.disks.is_some()
    }

    /// Take one sample (call about once a second).
    pub fn tick(&mut self) -> Value {
        let dt = self.last.elapsed().as_secs_f64().max(0.001);
        self.last = Instant::now();

        self.sys.refresh_cpu_specifics(CpuRefreshKind::everything());
        self.sys.refresh_memory();
        let cpus = self.sys.cpus();
        let cpu_pct = (self.sys.global_cpu_usage() as f64).clamp(0.0, 100.0);
        let freqs: Vec<u64> = cpus
            .iter()
            .map(|c| c.frequency())
            .filter(|f| *f > 0)
            .collect();
        let ghz = if freqs.is_empty() {
            Value::Null
        } else {
            json!(freqs.iter().sum::<u64>() as f64 / freqs.len() as f64 / 1000.0)
        };
        let model = cpus
            .first()
            .map(|c| c.brand().trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Unknown CPU".into());

        let total = self.sys.total_memory();
        let used = total.saturating_sub(self.sys.available_memory());
        let mem_pct = if total > 0 {
            used as f64 / total as f64 * 100.0
        } else {
            0.0
        };

        let net = self.nets.as_mut().map(|n| {
            n.refresh(true);
            let (mut rx, mut tx) = (0u64, 0u64);
            for (name, d) in n.iter() {
                if is_loopback(&name.to_string_lossy()) {
                    continue;
                }
                rx += d.received();
                tx += d.transmitted();
            }
            (rx as f64 / dt, tx as f64 / dt)
        });

        let disk = self.disks.as_mut().map(|d| {
            d.refresh(true);
            let mut seen = HashSet::new();
            let (mut r, mut w) = (0u64, 0u64);
            for disk in d.iter() {
                // a device mounted in several places is counted once
                if !seen.insert(disk.name().to_os_string()) {
                    continue;
                }
                let u = disk.usage();
                r += u.read_bytes;
                w += u.written_bytes;
            }
            (r as f64 / dt, w as f64 / dt)
        });

        let h = &mut self.history;
        push(&mut h.cpu, round1(cpu_pct));
        push(&mut h.ram, round1(mem_pct));
        push(&mut h.net_rx, net.map(|n| n.0.round() as u64).unwrap_or(0));
        push(&mut h.net_tx, net.map(|n| n.1.round() as u64).unwrap_or(0));
        push(&mut h.disk_r, disk.map(|d| d.0.round() as u64).unwrap_or(0));
        push(&mut h.disk_w, disk.map(|d| d.1.round() as u64).unwrap_or(0));

        let load = System::load_average()
            .map(|l| vec![l.one, l.five, l.fifteen])
            .unwrap_or_else(|_| vec![0.0, 0.0, 0.0]);
        self.latest = json!({
            "t": crate::hub::now_ms(),
            "cpu": { "percent": cpu_pct, "ghz": ghz, "cores": cpus.len(), "model": model },
            "mem": { "used": used, "total": total, "percent": mem_pct },
            "net": net.map(|(rx, tx)| json!({ "rx": rx, "tx": tx })),
            "disk": disk.map(|(r, w)| json!({ "read": r, "write": w })),
            "uptime": System::uptime().unwrap_or(0),
            "load": load,
        });
        self.latest.clone()
    }

    /// Disk space for the Storage page. `custom` comes from SORKA_VOLUMES.
    pub fn storage(&mut self, custom: &Option<Vec<(String, PathBuf)>>) -> Value {
        let Some(disks) = self.disks.as_ref() else {
            return json!({ "volumes": [], "used": 0, "total": 0, "percent": 0 });
        };
        let list: Vec<(PathBuf, u64, u64, bool)> = disks
            .iter()
            .map(|d| {
                (
                    d.mount_point().to_path_buf(),
                    d.total_space(),
                    d.available_space(),
                    d.is_removable(),
                )
            })
            .filter(|d| d.1 > 0)
            .collect();
        // The disk a path lives on = the one with the longest matching mount point.
        let disk_for = |p: &Path| -> Option<&(PathBuf, u64, u64, bool)> {
            list.iter()
                .filter(|d| p.starts_with(&d.0))
                .max_by_key(|d| d.0.as_os_str().len())
        };

        let mut wanted: Vec<(String, PathBuf)> = vec![];
        if let Some(c) = custom {
            wanted = c.clone();
        } else if cfg!(windows) {
            let sys_drive = std::env::var("SystemDrive")
                .unwrap_or_else(|_| "C:".into())
                .to_ascii_uppercase();
            let mut fixed: Vec<_> = list.iter().filter(|d| !d.3).collect();
            fixed.sort_by(|a, b| a.0.cmp(&b.0));
            for d in fixed {
                let mount =
                    d.0.to_string_lossy()
                        .trim_end_matches('\\')
                        .to_ascii_uppercase();
                let label = if mount == sys_drive {
                    "System".to_string()
                } else {
                    format!("Data ({mount})")
                };
                wanted.push((label, d.0.clone()));
            }
        } else {
            wanted.push(("System".into(), "/".into()));
            if let Some(home) = dirs_home() {
                wanted.push(("Data".into(), home));
            }
            wanted.push(("Backups".into(), "/mnt/backup".into()));
            wanted.push(("Backups".into(), "/backup".into()));
        }

        let mut seen_mounts = HashSet::new();
        let mut seen_labels = HashSet::new();
        let mut vols = vec![];
        let (mut used_all, mut total_all) = (0u64, 0u64);
        for (label, p) in wanted {
            if !p.exists() || seen_labels.contains(&label) {
                continue;
            }
            let Some(d) = disk_for(&p) else { continue };
            if !seen_mounts.insert(d.0.clone()) {
                continue;
            }
            seen_labels.insert(label.clone());
            let used = d.1.saturating_sub(d.2);
            used_all += used;
            total_all += d.1;
            vols.push(
                json!({ "label": label, "path": p.to_string_lossy(), "used": used, "total": d.1 }),
            );
        }
        json!({
            "volumes": vols,
            "used": used_all,
            "total": total_all,
            "percent": if total_all > 0 { used_all as f64 / total_all as f64 * 100.0 } else { 0.0 },
        })
    }
}

pub fn dirs_home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Interfaces for the Network page.
pub fn network_info() -> Value {
    let default_idx = netdev::get_default_interface().ok().map(|i| i.index);
    let mut list = vec![];
    let mut primary: Option<Value> = None;
    for i in netdev::get_interfaces() {
        if i.is_loopback() || !i.is_up() {
            continue;
        }
        let Some(v4) = i.ipv4.first() else { continue };
        let wifi = matches!(i.if_type, netdev::prelude::InterfaceType::Wireless80211) || {
            let n = i.name.to_ascii_lowercase();
            n.starts_with("wl") || n.contains("wi-fi") || n.contains("wifi") || n.contains("wlan")
        };
        let name = i.friendly_name.clone().unwrap_or_else(|| i.name.clone());
        let speed = i
            .transmit_speed
            .or(i.receive_speed)
            .map(|b| b / 1_000_000)
            .filter(|m| *m > 0);
        let item = json!({
            "name": name,
            "ip": v4.addr().to_string(),
            "mac": i.mac_addr.map(|m| m.to_string()).unwrap_or_default(),
            "type": if wifi { "Wi-Fi" } else { "Ethernet" },
            "speedMbps": speed,
        });
        if Some(i.index) == default_idx {
            primary = Some(item.clone());
        }
        list.push(item);
    }
    let primary = primary
        .or_else(|| list.iter().find(|i| i["type"] == "Ethernet").cloned())
        .or_else(|| list.first().cloned());
    let wifi = list.iter().any(|i| i["type"] == "Wi-Fi");
    json!({ "interfaces": list, "primary": primary, "wifiActive": wifi })
}
