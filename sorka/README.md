# SORKA NODE — live dashboards

A live control panel for your personal server, in seven screens: Dashboard, AI, Storage, Network, Services, Settings and Updates.
![SORKA NODE dashboard](preview.png)

It's one small Node.js server with **no dependencies**, plus a single-page UI that updates every second.

## Windows app

Download **SORKA-NODE-Setup-x.y.z.exe** from the repo's [Releases](../../releases) page, run it, and SORKA NODE gets a Start-menu and desktop icon. You don't need Node.js or PowerShell. The setup doesn't need administrator rights.

- **Closing the window** keeps SORKA running in the tray (bottom-right, next to the clock), so Sync, Search and phone access stay available. Right-click the tray icon for **Start with Windows**, **Allow other devices on my network**, **Open Sync folder** and **Quit**.
- **Your Sync folder** is `C:\Users\<you>\SORKA Sync`. Settings are kept in `%APPDATA%\SORKA NODE`. Uninstalling (Settings → Apps) leaves both in place.
- **The "Windows protected your PC" warning** appears because the app isn't code-signed. Click **More info → Run anyway**.

There's also a portable `.exe` on the Releases page that runs without installing.

### Building the Windows app

```bash
cd sorka
npm install
npx electron-builder --win dir --x64     # → dist/win-unpacked
makensis build/sorka-installer.nsi             # → dist/SORKA-NODE-Setup-1.0.0.exe (needs NSIS)
npx electron-builder --win portable --x64   # optional single-file portable exe
npm run app                              # run the desktop app from source
```

## Run from source (any OS)

```bash
cd sorka
node server.js            # → http://127.0.0.1:8080
HOST=0.0.0.0 node server.js   # reachable from other devices on your LAN (no login — trusted networks only)
```

Requires Node 18.15+. Metrics are most complete on Linux, which is also what a Raspberry Pi or a home server runs.

## What's live

| Screen | Data |
|---|---|
| CPU / RAM | Real usage, sampled every second (`os.cpus()`, `/proc/meminfo`) |
| Storage | Real disk usage (`statfs`) and disk read/write activity (`/proc/diskstats`) |
| Network | Real throughput (`/proc/net/dev`), interfaces, IP and link speed |
| Connected devices | Devices on your LAN, from the ARP table, named by reverse DNS |
| AI | Your installed and loaded models, plus a working chat, through [Ollama](https://ollama.com) on the same machine |
| **Sync** | A shared folder (`~/SORKA`) that every device can reach from the dashboard: browse, upload (drag and drop), download, rename and delete. Open windows update live, deleted files go to a trash you can restore from, and changed files are copied to a backup disk if you have one |
| **Search** | Private search across your files, by name and by the text inside documents and code. Results appear as you type and stay current as files change. Searches the Sync folder and `~/Documents` by default |
| Network tools | Speed test (from your browser to the node), ping and traceroute |
| Services / Settings / Updates | Toggles and settings are saved in `sorka-state.json`; every change shows up in Recent Activity |

If you open `public/index.html` without the server, the page runs on **simulated demo data** and shows a "Demo data" badge.

## Configuration

| Variable | Default | |
|---|---|---|
| `PORT` | `8080` | |
| `HOST` | `127.0.0.1` | `0.0.0.0` to open it to your LAN |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Local AI runtime |
| `SORKA_VOLUMES` | auto | e.g. `System:/,Data:/srv/data,Backups:/mnt/backup` |
| `SORKA_SYNC_DIR` | `~/SORKA` | The shared Sync folder |
| `SORKA_BACKUP_DIR` | `/mnt/backup` if it exists | Sync copies new and changed files to `<dir>/SORKA` (deletions are not copied, so the backup keeps them) |
| `SORKA_MAX_UPLOAD_MB` | `10240` | Largest single upload |
| `SORKA_SEARCH_DIRS` | Sync folder + `~/Documents` | e.g. `Sync:/home/me/SORKA,Docs:/home/me/Documents` |
| `SORKA_STATE` | `./sorka-state.json` | Where settings and activity are saved |

SORKA Connect and SORKA Music are still placeholders: their toggles are saved, but no real process sits behind them yet. Switching off Sync or Search in Services really stops it, and its API refuses requests until you turn it back on.

Search keeps its index in memory (it is rebuilt when the server starts) and reads the text of text-like files up to 1 MB. It doesn't read inside PDFs or Office documents yet; those match by file name.
