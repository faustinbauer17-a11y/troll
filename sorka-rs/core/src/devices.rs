//! Devices on the local network (from the OS neighbour/ARP table) and the
//! ping / traceroute tools. Works on Linux, Windows and macOS.

use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;
use std::time::Duration;
use tokio::process::Command;

#[derive(Clone)]
pub struct Device {
    pub ip: Ipv4Addr,
    pub mac: String,
}

fn no_window(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: don't flash a console window from the desktop app
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// Run a command and return its output (or why it couldn't run).
pub async fn run_tool(cmd: &str, args: &[&str], timeout: Duration) -> (bool, String) {
    let mut c = Command::new(cmd);
    c.args(args).kill_on_drop(true);
    no_window(&mut c);
    match tokio::time::timeout(timeout, c.output()).await {
        Err(_) => (
            false,
            format!("{cmd} timed out after {}s", timeout.as_secs()),
        ),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            (false, format!("{cmd} is not installed on this node."))
        }
        Ok(Err(e)) => (false, e.to_string()),
        Ok(Ok(out)) => {
            let mut s = String::from_utf8_lossy(&out.stdout).into_owned();
            s.push_str(&String::from_utf8_lossy(&out.stderr));
            (out.status.success(), s)
        }
    }
}

fn parse_mac(tok: &str) -> Option<String> {
    let parts: Vec<&str> = tok.split([':', '-']).collect();
    if parts.len() != 6
        || !parts
            .iter()
            .all(|p| !p.is_empty() && p.len() <= 2 && p.chars().all(|c| c.is_ascii_hexdigit()))
    {
        return None;
    }
    let mac = parts
        .iter()
        .map(|p| format!("{:0>2}", p.to_ascii_lowercase()))
        .collect::<Vec<_>>()
        .join(":");
    // skip incomplete, broadcast and multicast entries
    if mac == "00:00:00:00:00:00"
        || mac == "ff:ff:ff:ff:ff:ff"
        || mac.starts_with("01:00:5e")
        || mac.starts_with("33:33")
    {
        return None;
    }
    Some(mac)
}

/// Parse any of: /proc/net/arp, Windows `arp -a` (any language), macOS/BSD `arp -an`.
pub fn parse_neighbours(text: &str) -> Vec<Device> {
    let mut out = vec![];
    let mut seen = HashSet::new();
    for line in text.lines() {
        let toks: Vec<&str> = line.split_whitespace().collect();
        let ip = toks.iter().find_map(|t| {
            t.trim_matches(|c| c == '(' || c == ')')
                .parse::<Ipv4Addr>()
                .ok()
        });
        let mac = toks.iter().find_map(|t| parse_mac(t));
        if let (Some(ip), Some(mac)) = (ip, mac) {
            if ip.is_multicast()
                || ip.is_broadcast()
                || ip.octets()[3] == 255
                || ip.is_unspecified()
            {
                continue;
            }
            if seen.insert(ip) {
                out.push(Device { ip, mac });
            }
        }
    }
    out
}

async fn read_neighbours() -> Option<Vec<Device>> {
    if cfg!(target_os = "linux") {
        return std::fs::read_to_string("/proc/net/arp")
            .ok()
            .map(|t| parse_neighbours(&t));
    }
    let args: &[&str] = if cfg!(windows) { &["-a"] } else { &["-an"] };
    let (_, out) = run_tool("arp", args, Duration::from_secs(10)).await;
    Some(parse_neighbours(&out))
}

pub struct DeviceTracker {
    names: Mutex<HashMap<Ipv4Addr, Option<String>>>,
    known: Mutex<HashSet<String>>,
    pub list: Mutex<Vec<Device>>,
    pub supported: bool,
}

impl DeviceTracker {
    pub fn new() -> Arc<Self> {
        Arc::new(DeviceTracker {
            names: Mutex::new(HashMap::new()),
            known: Mutex::new(HashSet::new()),
            list: Mutex::new(vec![]),
            supported: cfg!(any(target_os = "linux", windows, target_os = "macos")),
        })
    }

    /// Refresh the list; returns IPs of devices that newly appeared (after the first scan).
    pub async fn refresh(self: &Arc<Self>) -> Vec<Ipv4Addr> {
        let Some(found) = read_neighbours().await else {
            return vec![];
        };
        let mut new = vec![];
        {
            let mut known = self.known.lock();
            let first_scan = known.is_empty() && self.list.lock().is_empty();
            for d in &found {
                if known.insert(d.mac.clone()) && !first_scan {
                    new.push(d.ip);
                }
            }
        }
        for d in &found {
            let need = !self.names.lock().contains_key(&d.ip);
            if need {
                self.names.lock().insert(d.ip, None);
                let me = self.clone();
                let ip = d.ip;
                tokio::task::spawn_blocking(move || {
                    if let Ok(name) = dns_lookup::lookup_addr(&IpAddr::V4(ip)) {
                        let lower = name.to_ascii_lowercase();
                        let clean = ["local", "lan", "home", "fritz.box", "localdomain"]
                            .iter()
                            .find_map(|s| {
                                lower
                                    .strip_suffix(&format!(".{s}"))
                                    .map(|_| name[..name.len() - s.len() - 1].to_string())
                            })
                            .unwrap_or(name.clone());
                        if clean != ip.to_string() {
                            me.names.lock().insert(ip, Some(clean));
                        }
                    }
                });
            }
        }
        *self.list.lock() = found;
        new
    }

    pub fn json(&self) -> Value {
        let names = self.names.lock();
        json!(self
            .list
            .lock()
            .iter()
            .map(|d| json!({ "ip": d.ip.to_string(), "mac": d.mac, "name": names.get(&d.ip).cloned().flatten() }))
            .collect::<Vec<_>>())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_linux_proc_arp() {
        let t = "IP address       HW type     Flags       HW address            Mask     Device\n\
                 192.168.1.1      0x1         0x2         aa:bb:cc:dd:ee:01     *        eth0\n\
                 192.168.1.9      0x1         0x0         00:00:00:00:00:00     *        eth0\n";
        let d = parse_neighbours(t);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].ip.to_string(), "192.168.1.1");
    }

    #[test]
    fn parses_windows_arp_german() {
        let t = "\nSchnittstelle: 192.168.178.20 --- 0x12\n  Internetadresse       Physische Adresse     Typ\n  \
                 192.168.178.1         3c-a6-2f-11-22-33     dynamisch\n  192.168.178.255       ff-ff-ff-ff-ff-ff     statisch\n  \
                 224.0.0.22            01-00-5e-00-00-16     statisch\n";
        let d = parse_neighbours(t);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].mac, "3c:a6:2f:11:22:33");
    }

    #[test]
    fn parses_macos_arp() {
        let t = "? (192.168.0.10) at 4:5a:9b:1:2:3 on en0 ifscope [ethernet]\n";
        let d = parse_neighbours(t);
        assert_eq!(d[0].mac, "04:5a:9b:01:02:03");
    }
}
