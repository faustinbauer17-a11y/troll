//! Headless SORKA NODE: the dashboard server without a window, e.g. for a
//! Raspberry Pi or a home server. Configure with PORT, HOST and SORKA_* variables.

use sorka_core::{http, metrics, Config, Node, VERSION};
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    let host: IpAddr = std::env::var("HOST")
        .ok()
        .and_then(|h| h.parse().ok())
        .unwrap_or([127, 0, 0, 1].into());
    let home = metrics::dirs_home().unwrap_or_else(|| PathBuf::from("."));
    let cfg = Config::from_env(PathBuf::from("sorka-state.json"), home.join("SORKA"));
    let node = Node::start(cfg);
    match http::serve(node.clone(), SocketAddr::new(host, port)).await {
        Ok(h) => {
            println!(
                "SORKA NODE v{VERSION} live at http://{}:{}",
                if host.is_unspecified() {
                    "localhost".into()
                } else {
                    host.to_string()
                },
                h.addr.port()
            );
            if host.is_loopback() {
                println!(
                    "Only reachable from this machine. Set HOST=0.0.0.0 to open it to your LAN."
                );
            }
            tokio::signal::ctrl_c().await.ok();
            node.hub.flush();
        }
        Err(e) => {
            eprintln!("Could not listen on {host}:{port}: {e}");
            std::process::exit(1);
        }
    }
}
