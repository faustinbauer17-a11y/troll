//! SORKA NODE desktop app (Tauri): runs the Rust core in-process and shows the
//! dashboard in a native window, with a tray icon so it keeps running.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use sorka_core::{http, Config, Node};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

const PORTS: [u16; 6] = [8080, 8081, 8082, 8083, 8084, 8085];
const EXTERNAL: &str = "sorka_external";

struct AppState {
    node: Arc<Node>,
    server: tokio::sync::Mutex<Option<http::ServerHandle>>,
    port: Arc<AtomicU16>,
    prefs: parking_lot::Mutex<Value>,
    prefs_file: PathBuf,
}

impl AppState {
    fn pref(&self, k: &str) -> bool {
        self.prefs.lock()[k].as_bool().unwrap_or(false)
    }
    fn set_pref(&self, k: &str, v: bool) {
        let mut p = self.prefs.lock();
        p[k] = json!(v);
        let _ = std::fs::write(
            &self.prefs_file,
            serde_json::to_string_pretty(&*p).unwrap_or_default(),
        );
    }
    fn url(&self) -> String {
        format!(
            "http://127.0.0.1:{}/?app=1",
            self.port.load(Ordering::Acquire)
        )
    }
    fn host(&self) -> IpAddr {
        if self.pref("lan") {
            [0, 0, 0, 0].into()
        } else {
            [127, 0, 0, 1].into()
        }
    }
}

/// (Re)start the HTTP server on the current host, keeping the port when possible.
async fn start_server(st: &AppState) -> std::io::Result<()> {
    let mut slot = st.server.lock().await;
    if let Some(h) = slot.take() {
        h.shutdown().await;
    }
    let current = st.port.load(Ordering::Acquire);
    let mut ports = vec![current];
    ports.extend(PORTS.iter().copied().filter(|p| *p != current));
    let h = http::bind_preferred(st.node.clone(), st.host(), &ports).await?;
    st.port.store(h.addr.port(), Ordering::Release);
    *slot = Some(h);
    Ok(())
}

fn lan_addresses(port: u16) -> Vec<String> {
    let mut out = vec![];
    for i in netdev::get_interfaces() {
        if i.is_loopback() || !i.is_up() {
            continue;
        }
        for v4 in &i.ipv4 {
            out.push(format!("http://{}:{port}", v4.addr()));
        }
    }
    out
}

fn open_external(app: &AppHandle, url: &Url) {
    let mut u = url.clone();
    let rest: Vec<(String, String)> = u
        .query_pairs()
        .filter(|(k, _)| k != EXTERNAL)
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if rest.is_empty() {
        u.set_query(None);
    } else {
        u.query_pairs_mut().clear().extend_pairs(rest);
    }
    if matches!(u.scheme(), "http" | "https") {
        let _ = app.opener().open_url(u.as_str(), None::<&str>);
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let st = app.state::<AppState>();
    let url: Url = st.url().parse().expect("valid url");
    let port = st.port.clone();
    let nav_app = app.clone();
    let new_app = app.clone();
    let built = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("SORKA NODE")
        .inner_size(1480.0, 940.0)
        .min_inner_size(900.0, 620.0)
        .background_color(tauri::window::Color(7, 7, 7, 255))
        .theme(Some(tauri::Theme::Dark))
        .on_navigation(move |u| {
            // our own pages stay in the window; files and links open in the browser
            let own =
                u.host_str() == Some("127.0.0.1") && u.port() == Some(port.load(Ordering::Acquire));
            let external = u.query_pairs().any(|(k, _)| k == EXTERNAL);
            if own && !external {
                return true;
            }
            open_external(&nav_app, u);
            false
        })
        .on_new_window(move |u, _| {
            open_external(&new_app, &u);
            NewWindowResponse::Deny
        })
        .build();
    if let Ok(w) = built {
        let app2 = app.clone();
        w.on_window_event(move |e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                // closing hides to the tray: Sync, Search and phone access keep running
                api.prevent_close();
                if let Some(w) = app2.get_webview_window("main") {
                    let _ = w.hide();
                }
                let st = app2.state::<AppState>();
                if !st.pref("trayHintShown") {
                    st.set_pref("trayHintShown", true);
                    app2.dialog()
                        .message("SORKA NODE keeps running in the tray (bottom-right, next to the clock) so Sync and Search stay available.\n\nRight-click the SORKA icon there to quit.")
                        .title("SORKA NODE is still running")
                        .kind(MessageDialogKind::Info)
                        .show(|_| {});
                }
            }
        });
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let st = app.state::<AppState>();
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    let lan = st.pref("lan");
    let port = st.port.load(Ordering::Acquire);
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "open",
        "Open SORKA NODE",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "browser",
        "Open in browser",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "folder",
        "Open Sync folder",
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&CheckMenuItem::with_id(
        app,
        "autostart",
        "Start with Windows",
        true,
        autostart,
        None::<&str>,
    )?)?;
    menu.append(&CheckMenuItem::with_id(
        app,
        "lan",
        "Allow other devices on my network",
        true,
        lan,
        None::<&str>,
    )?)?;
    if lan {
        if let Some(addr) = lan_addresses(port).first() {
            menu.append(&MenuItem::with_id(
                app,
                "phone",
                format!("Phone address: {addr}"),
                false,
                None::<&str>,
            )?)?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "Quit SORKA NODE",
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

fn refresh_tray(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("main"), build_menu(app)) {
        let _ = tray.set_menu(Some(menu));
        let port = app.state::<AppState>().port.load(Ordering::Acquire);
        let _ = tray.set_tooltip(Some(format!("SORKA NODE — running on port {port}")));
    }
}

/// Move the server between "this PC only" and "whole network", then reload the window.
fn set_lan(app: &AppHandle, on: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let st = app.state::<AppState>();
        st.set_pref("lan", on);
        if let Err(e) = start_server(&st).await {
            app.dialog()
                .message(format!("Could not restart the server: {e}"))
                .title("SORKA NODE")
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
        if let (Some(w), Ok(url)) = (app.get_webview_window("main"), st.url().parse::<Url>()) {
            let _ = w.navigate(url);
        }
        refresh_tray(&app);
        if on {
            let addrs = lan_addresses(st.port.load(Ordering::Acquire));
            app.dialog()
                .message(if addrs.is_empty() {
                    "No network address found.".to_string()
                } else {
                    addrs.join("\n")
                })
                .title("Open one of these on your phone (same Wi-Fi)")
                .kind(MessageDialogKind::Info)
                .show(|_| {});
        }
    });
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => show_main(app),
        "browser" => {
            let url = app.state::<AppState>().url().replace("?app=1", "");
            let _ = app.opener().open_url(url, None::<&str>);
        }
        "folder" => {
            let dir = app
                .state::<AppState>()
                .node
                .cfg
                .sync_dir
                .to_string_lossy()
                .into_owned();
            let _ = app.opener().open_path(dir, None::<&str>);
        }
        "autostart" => {
            let al = app.autolaunch();
            let _ = if al.is_enabled().unwrap_or(false) {
                al.disable()
            } else {
                al.enable()
            };
            refresh_tray(app);
        }
        "lan" => {
            if app.state::<AppState>().pref("lan") {
                set_lan(app, false);
            } else {
                let app2 = app.clone();
                app.dialog()
                    .message("Let phones and computers on your network open SORKA NODE?\n\nThere is no password, so anyone on this network could see your dashboard and your Sync files. Only do this on your home network.")
                    .title("Allow other devices?")
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::OkCancelCustom("Allow".into(), "Cancel".into()))
                    .show(move |ok| {
                        if ok { set_lan(&app2, true) } else { refresh_tray(&app2) }
                    });
            }
        }
        "quit" => {
            app.state::<AppState>().node.hub.flush();
            app.exit(0);
        }
        _ => {}
    }
}

fn main() {
    let start_hidden = std::env::args().any(|a| a == "--hidden");
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            let state_file = data.join("sorka-state.json");
            // carry settings over from the earlier (Electron) version
            if !state_file.exists() {
                if let Ok(old) = app
                    .path()
                    .data_dir()
                    .map(|d| d.join("SORKA NODE").join("sorka-state.json"))
                {
                    let _ = std::fs::copy(old, &state_file);
                }
            }
            let home = app.path().home_dir()?;
            let cfg = Config::from_env(state_file, home.join("SORKA Sync"));
            let prefs_file = data.join("app-prefs.json");
            let prefs = std::fs::read_to_string(&prefs_file)
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or_else(|| json!({}));

            let node = tauri::async_runtime::block_on(async { Node::start(cfg) });
            app.manage(AppState {
                node,
                server: tokio::sync::Mutex::new(None),
                port: Arc::new(AtomicU16::new(PORTS[0])),
                prefs: parking_lot::Mutex::new(prefs),
                prefs_file,
            });
            let handle = app.handle().clone();
            tauri::async_runtime::block_on(async {
                start_server(&handle.state::<AppState>()).await
            })?;

            let icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;
            TrayIconBuilder::with_id("main")
                .icon(icon)
                .tooltip("SORKA NODE")
                .menu(&build_menu(&handle)?)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| on_menu(app, e.id().as_ref()))
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = e
                    {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            refresh_tray(&handle);
            if !start_hidden {
                show_main(&handle);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while starting SORKA NODE")
        .run(|app, e| match e {
            // keep running in the tray when the window is closed
            RunEvent::ExitRequested {
                api, code: None, ..
            } => api.prevent_exit(),
            RunEvent::Exit => app.state::<AppState>().node.hub.flush(),
            _ => {}
        });
}
