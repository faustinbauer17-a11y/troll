# SORKA NODE — live dashboards

A live control panel for your personal server, in seven screens: Dashboard, AI, Storage, Network, Services, Settings and Updates.
![SORKA NODE dashboard](preview.png)

It's one small Node.js server with **no dependencies**, plus a single-page UI that updates every second.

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
| `SORKA_STATE` | `./sorka-state.json` | Where settings and activity are saved |

The SORKA services (Connect, Search, Sync, Music) are placeholders for now: their toggles are saved, but no real process sits behind them yet.
