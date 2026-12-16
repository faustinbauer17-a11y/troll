# SORKA NODE (Rust)

The SORKA NODE desktop app and server, written in Rust. Same dashboards and the same features as the original Node.js/Electron version, in a much smaller and lighter package. The web interface is shared with [`../sorka/public`](../sorka/public) and embedded into the binary.

| | Electron + Node (v1) | Rust + Tauri (v2) |
|---|---|---|
| Installer | 115 MB | see the latest Actions build |
| Server binary | needs Node.js | 2.8 MB, no runtime needed |
| Server RAM at idle (Linux) | — | ~7 MB |
| Windows network & disk stats | not available | ✓ |
| Windows device discovery | not available | ✓ (`arp -a`, any language) |

## Layout

- `core/` — everything behind the dashboard: metrics (`sysinfo`, `netdev`), Ollama client, SORKA Sync, SORKA Search, and the HTTP API + live events (`axum`). Also builds `sorka-node-server`, a headless server for a Raspberry Pi or home server.
- `app/` — the Windows/macOS/Linux desktop app (Tauri 2): native window (WebView2 on Windows), tray icon, Start with Windows, single instance.

## Windows app

GitHub Actions builds the installer on every change. Open the latest **Build SORKA NODE for Windows** run on the repo's Actions tab and download **SORKA-NODE-Setup-Windows** from the Artifacts section.

- **Closing the window** keeps SORKA running in the tray. Right-click the tray icon for **Start with Windows**, **Allow other devices on my network**, **Open Sync folder** and **Quit**.
- **Your Sync folder** is `C:\Users\<you>\SORKA Sync`. Settings live in `%APPDATA%\com.sorka.node`; settings from v1 are copied over on first start.
- **Files from Sync or Search** open in your normal browser.
- **The "Windows protected your PC" warning** appears because the app isn't code-signed. Click **More info → Run anyway**.

## SORKA ID

Click the little person icon (top right) to open SORKA ID:

- **Profile:** your name and colour (the icon then shows your initials), and this node's unique ID (`SORKA-XXXX-XXXX-XXXX`).
- **Password:** once set, phones and other computers must sign in before they can open the dashboard. **This PC never needs to sign in**, so you can't lock yourself out. Only this PC can remove the password; another device needs the current password to change it.
- **Signed-in devices:** see every signed-in phone or computer and sign any of them out. Setting a new password signs out every other device.

Passwords are stored only as Argon2 hashes. Sign-ins last 30 days. After 5 wrong passwords in a minute, sign-in is blocked for that minute.

Separately, the server refuses any change request that didn't come from the SORKA dashboard itself. That stops other websites from sending commands to SORKA through your browser, password or not.

## Build

```bash
npm install                 # Tauri CLI
cargo test -p sorka_core    # unit + integration tests
npm run build               # desktop app + installer (target/release/bundle)
cargo build --release -p sorka_core   # headless server: target/release/sorka-node-server
```

Linux builds of the desktop app need the WebKitGTK development packages (`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`).

## Headless server

```bash
./sorka-node-server                 # http://127.0.0.1:8080
HOST=0.0.0.0 ./sorka-node-server    # reachable from your LAN (no login: trusted networks only)
```

It reads the same settings as the Node server: `PORT`, `HOST`, `OLLAMA_HOST`, `SORKA_SYNC_DIR`, `SORKA_BACKUP_DIR`, `SORKA_SEARCH_DIRS`, `SORKA_VOLUMES`, `SORKA_MAX_UPLOAD_MB`, `SORKA_STATE`. On Windows, `SORKA_SEARCH_DIRS` and `SORKA_VOLUMES` accept drive paths such as `Data:D:\Files`.
