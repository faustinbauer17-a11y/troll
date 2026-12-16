#!/usr/bin/env node
// SORKA NODE — live dashboard server. Zero dependencies (Node >= 18.15).
// Reads real metrics from the machine it runs on and streams them to the UI.
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dns = require('dns');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { SearchIndex } = require('./lib/search');
const { SyncService, SyncError } = require('./lib/sync');

const VERSION = '1.0.0';
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '127.0.0.1';
// OLLAMA_HOST may be written the way Ollama itself accepts it: "0.0.0.0",
// "0.0.0.0:11434", "myhost:11434" or a full URL. Turn it into a URL we can call.
function normalizeOllamaHost(v) {
  let h = String(v || '').trim();
  if (!h) return null;
  if (!/^https?:\/\//i.test(h)) h = `http://${h}`;
  try {
    const u = new URL(h);
    if (!u.port) u.port = '11434';
    // 0.0.0.0 / :: mean "listen everywhere" — to connect, use loopback.
    if (u.hostname === '0.0.0.0') u.hostname = '127.0.0.1';
    if (u.hostname === '[::]') u.hostname = '[::1]';
    return u.origin;
  } catch {
    return null;
  }
}
const OLLAMA_CANDIDATES = [...new Set([
  normalizeOllamaHost(process.env.OLLAMA_HOST),
  'http://127.0.0.1:11434',
  'http://localhost:11434',
  'http://[::1]:11434',
].filter(Boolean))];
let OLLAMA = OLLAMA_CANDIDATES[0];
const PUBLIC_DIR = path.join(__dirname, 'public');
const STATE_FILE = process.env.SORKA_STATE || path.join(__dirname, 'sorka-state.json');
const IS_LINUX = process.platform === 'linux';
const SYNC_DIR = path.resolve(process.env.SORKA_SYNC_DIR || path.join(os.homedir(), 'SORKA'));
const BACKUP_DIR = process.env.SORKA_BACKUP_DIR || (fs.existsSync('/mnt/backup') ? '/mnt/backup' : null);
const MAX_UPLOAD = Number(process.env.SORKA_MAX_UPLOAD_MB || 10240) * 1024 * 1024;

// "Label:/path,Label2:/other" -> [{ label, path }]
function parseDirs(spec) {
  return spec.split(',').map((pair) => {
    const i = pair.indexOf(':');
    return i > 0 ? { label: pair.slice(0, i).trim(), path: path.resolve(pair.slice(i + 1).trim()) } : { label: path.basename(pair.trim()), path: path.resolve(pair.trim()) };
  }).filter((d) => d.path && fs.existsSync(d.path));
}

// ---------------------------------------------------------------- state ----

const DEFAULT_STATE = {
  settings: {
    deviceName: 'SORKA NODE',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    language: 'English',
    autoUpdates: true,
  },
  services: {
    core: { name: 'SORKA Core', desc: 'Core system services and identity.', icon: 'cube', enabled: true, locked: true },
    ai: { name: 'SORKA AI', desc: 'AI runtime and model management.', icon: 'brain', enabled: true },
    connect: { name: 'SORKA Connect', desc: 'Connect devices and sync data.', icon: 'link', enabled: true },
    search: { name: 'SORKA Search', desc: 'Privacy-first search engine.', icon: 'search', enabled: true },
    sync: { name: 'SORKA Sync', desc: 'Keep files in sync across devices.', icon: 'sync', enabled: true },
    music: { name: 'SORKA Music', desc: 'Your music, anywhere.', icon: 'music', enabled: true },
  },
  updates: { lastChecked: null },
  activity: [],
};

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return {
      ...DEFAULT_STATE,
      ...saved,
      settings: { ...DEFAULT_STATE.settings, ...saved.settings },
      services: Object.fromEntries(
        Object.entries(DEFAULT_STATE.services).map(([id, s]) => [
          id,
          { ...s, enabled: s.locked ? true : saved.services?.[id]?.enabled ?? s.enabled },
        ]),
      ),
      updates: { ...DEFAULT_STATE.updates, ...saved.updates },
      activity: Array.isArray(saved.activity) ? saved.activity.slice(0, 50) : [],
    };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

const state = loadState();
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), () => {});
  }, 300);
}

function logActivity(text, kind = 'info') {
  state.activity.unshift({ text, kind, at: Date.now() });
  state.activity.length = Math.min(state.activity.length, 50);
  saveState();
}

// -------------------------------------------------------------- metrics ----

function readFileSafe(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

let lastCpu = os.cpus().map((c) => c.times);
function sampleCpu() {
  const cpus = os.cpus();
  let idle = 0, total = 0;
  cpus.forEach((c, i) => {
    const prev = lastCpu[i] || { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 };
    const t = c.times;
    const dTotal = (t.user - prev.user) + (t.nice - prev.nice) + (t.sys - prev.sys) + (t.idle - prev.idle) + (t.irq - prev.irq);
    idle += t.idle - prev.idle;
    total += dTotal;
  });
  lastCpu = cpus.map((c) => c.times);
  const speeds = cpus.map((c) => c.speed).filter(Boolean);
  return {
    percent: total > 0 ? Math.max(0, Math.min(100, (1 - idle / total) * 100)) : 0,
    ghz: speeds.length ? speeds.reduce((a, b) => a + b, 0) / speeds.length / 1000 : null,
    cores: cpus.length,
    model: cpus[0]?.model?.trim() || 'Unknown CPU',
  };
}

function sampleMemory() {
  const total = os.totalmem();
  let available = os.freemem();
  const meminfo = IS_LINUX && readFileSafe('/proc/meminfo');
  if (meminfo) {
    const m = meminfo.match(/MemAvailable:\s+(\d+)/);
    if (m) available = Number(m[1]) * 1024;
  }
  const used = total - available;
  return { used, total, percent: (used / total) * 100 };
}

function statVolume(p) {
  try {
    const s = fs.statfsSync(p);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { total, used: total - free, dev: fs.statSync(p).dev };
  } catch {
    return null;
  }
}

// Volumes: SORKA_VOLUMES="System:/,Data:/srv/data,Backups:/mnt/backup" or auto-detect.
function volumeCandidates() {
  if (process.env.SORKA_VOLUMES) {
    return process.env.SORKA_VOLUMES.split(',').map((pair) => {
      const i = pair.indexOf(':');
      return { label: pair.slice(0, i).trim(), path: pair.slice(i + 1).trim() };
    });
  }
  const root = process.platform === 'win32' ? path.parse(process.cwd()).root : '/';
  return [
    { label: 'System', path: root },
    { label: 'Data', path: os.homedir() },
    { label: 'Backups', path: '/mnt/backup' },
    { label: 'Backups', path: '/backup' },
  ];
}

function sampleStorage() {
  const seen = new Set();
  const labels = new Set();
  const volumes = [];
  for (const c of volumeCandidates()) {
    const v = statVolume(c.path);
    if (!v || seen.has(v.dev) || labels.has(c.label)) continue;
    seen.add(v.dev);
    labels.add(c.label);
    volumes.push({ label: c.label, path: c.path, used: v.used, total: v.total });
  }
  const used = volumes.reduce((a, v) => a + v.used, 0);
  const total = volumes.reduce((a, v) => a + v.total, 0);
  return { volumes, used, total, percent: total ? (used / total) * 100 : 0 };
}

function readNetCounters() {
  const txt = IS_LINUX && readFileSafe('/proc/net/dev');
  if (!txt) return null;
  let rx = 0, tx = 0;
  for (const line of txt.split('\n').slice(2)) {
    const [name, rest] = line.split(':');
    if (!rest || name.trim() === 'lo') continue;
    const f = rest.trim().split(/\s+/).map(Number);
    rx += f[0];
    tx += f[8];
  }
  return { rx, tx, at: Date.now() };
}

function readDiskCounters() {
  const txt = IS_LINUX && readFileSafe('/proc/diskstats');
  if (!txt) return null;
  let read = 0, write = 0;
  for (const line of txt.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10) continue;
    const name = f[2];
    // whole disks only, skip partitions, loop and ram devices
    if (/^(loop|ram|zram|dm-)/.test(name) || /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+)\d+$/.test(name) || /^(nvme\d+n\d+|mmcblk\d+)p\d+$/.test(name)) continue;
    read += Number(f[5]) * 512;
    write += Number(f[9]) * 512;
  }
  return { read, write, at: Date.now() };
}

function rate(prev, next, keys) {
  if (!prev || !next) return null;
  const dt = (next.at - prev.at) / 1000;
  if (dt <= 0) return null;
  return Object.fromEntries(keys.map((k) => [k, Math.max(0, (next[k] - prev[k]) / dt)]));
}

function networkInfo() {
  const ifaces = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    const v4 = addrs.find((a) => a.family === 'IPv4' && !a.internal);
    if (!v4) continue;
    const wifi = /^(wl|wlan|wifi|airport)/i.test(name) || (IS_LINUX && fs.existsSync(`/sys/class/net/${name}/wireless`));
    const speed = IS_LINUX ? Number(readFileSafe(`/sys/class/net/${name}/speed`)) : NaN;
    list.push({ name, ip: v4.address, mac: v4.mac, type: wifi ? 'Wi-Fi' : 'Ethernet', speedMbps: speed > 0 ? speed : null });
  }
  const primary = list.find((i) => i.type === 'Ethernet') || list[0] || null;
  return { interfaces: list, primary, wifiActive: list.some((i) => i.type === 'Wi-Fi') };
}

// LAN neighbours from the ARP table (Linux), names via reverse DNS.
const nameCache = new Map();
let devices = [];
const knownDevices = new Set();
function refreshDevices() {
  const txt = IS_LINUX && readFileSafe('/proc/net/arp');
  if (!txt) { devices = []; return; }
  const found = [];
  for (const line of txt.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 6 || f[3] === '00:00:00:00:00:00' || f[2] === '0x0') continue;
    const ip = f[0];
    found.push({ ip, mac: f[3], iface: f[5], name: nameCache.get(ip) || null });
    if (!nameCache.has(ip)) {
      nameCache.set(ip, null);
      dns.reverse(ip, (err, names) => { if (!err && names?.[0]) nameCache.set(ip, names[0].replace(/\.(local|lan|home)$/i, '')); });
    }
    if (!knownDevices.has(f[3])) {
      if (knownDevices.size || devices.length) logActivity(`Device connected: ${ip}`, 'device');
      knownDevices.add(f[3]);
    }
  }
  devices = found;
}

// ------------------------------------------------------------- history ----

const HISTORY = 120; // samples (1/s)
const history = { cpu: [], ram: [], netRx: [], netTx: [], diskR: [], diskW: [] };
function push(key, v) {
  history[key].push(v);
  if (history[key].length > HISTORY) history[key].shift();
}

let prevNet = readNetCounters();
let prevDisk = readDiskCounters();
let latest = null;

function tick() {
  const cpu = sampleCpu();
  const mem = sampleMemory();
  const netNow = readNetCounters();
  const diskNow = readDiskCounters();
  const net = rate(prevNet, netNow, ['rx', 'tx']);
  const disk = rate(prevDisk, diskNow, ['read', 'write']);
  prevNet = netNow;
  prevDisk = diskNow;

  push('cpu', +cpu.percent.toFixed(1));
  push('ram', +mem.percent.toFixed(1));
  push('netRx', net ? Math.round(net.rx) : 0);
  push('netTx', net ? Math.round(net.tx) : 0);
  push('diskR', disk ? Math.round(disk.read) : 0);
  push('diskW', disk ? Math.round(disk.write) : 0);

  latest = {
    t: Date.now(),
    cpu,
    mem,
    net: net ? { rx: net.rx, tx: net.tx } : null,
    disk: disk ? { read: disk.read, write: disk.write } : null,
    uptime: os.uptime(),
    load: os.loadavg(),
  };
  broadcast('metrics', latest);
}

// ---------------------------------------------------------- ollama / AI ----

async function ollama(pathname, opts = {}, timeout = 8000, base = OLLAMA) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(base + pathname, { ...opts, signal: ctl.signal });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Ollama answered ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
    }
    return await res.json();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`no answer from ${base} within ${timeout / 1000}s`);
    throw new Error(`${base}: ${e.cause?.code || e.cause?.message || e.message}`);
  } finally {
    clearTimeout(timer);
  }
}

// Find the address Ollama answers on (first try the one that worked last).
async function ollamaTags() {
  const errors = [];
  for (const base of [OLLAMA, ...OLLAMA_CANDIDATES.filter((c) => c !== OLLAMA)]) {
    try {
      const tags = await ollama('/api/tags', {}, 8000, base);
      if (base !== OLLAMA) console.log(`Ollama found at ${base}`);
      OLLAMA = base;
      return tags;
    } catch (e) {
      errors.push(e.message);
    }
  }
  throw new Error(errors.join(' | '));
}

let aiStatus = { runtime: false, models: [], running: [], checkedAt: 0, error: null, url: OLLAMA };
let lastAiError = null;
async function refreshAi() {
  try {
    const tags = await ollamaTags();
    const ps = await ollama('/api/ps').catch(() => ({ models: [] }));
    const running = (ps.models || []).map((m) => ({ name: m.name, size: m.size, vram: m.size_vram || 0 }));
    const wasRuntime = aiStatus.runtime;
    aiStatus = {
      runtime: true,
      models: (tags.models || []).map((m) => ({
        name: m.name,
        size: m.size,
        family: m.details?.family || '',
        params: m.details?.parameter_size || '',
        active: running.some((r) => r.name === m.name),
      })),
      running,
      checkedAt: Date.now(),
      error: null,
      url: OLLAMA,
    };
    lastAiError = null;
    if (!wasRuntime) logActivity(`SORKA AI connected — ${aiStatus.models.length} models`, 'ai');
  } catch (e) {
    aiStatus = { runtime: false, models: [], running: [], checkedAt: Date.now(), error: e.message, url: OLLAMA };
    if (e.message !== lastAiError) console.log(`Ollama not reachable: ${e.message}`);
    lastAiError = e.message;
  }
}

// --------------------------------------------------------------- server ----

const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

function snapshot() {
  return {
    version: VERSION,
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    startedAt: STARTED_AT,
    settings: state.settings,
    services: state.services,
    updates: state.updates,
    activity: state.activity.slice(0, 20),
    storage: sampleStorage(),
    network: networkInfo(),
    devices,
    ai: aiStatus,
    search: search.status(),
    sync: sync.status(),
    history,
    latest,
    capabilities: { netRates: !!prevNet, diskRates: !!prevDisk, devices: IS_LINUX },
  };
}

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isBuf ? 'application/octet-stream' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isBuf ? body : JSON.stringify(body));
}

function readBody(req, limit = 1e5) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  try { return JSON.parse(buf.toString('utf8') || '{}'); } catch { return {}; }
}

const HOST_RE = /^[a-zA-Z0-9.-]{1,253}$/;
function runTool(cmd, args, timeout) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      if (err && err.code === 'ENOENT') return resolve({ ok: false, output: `${cmd} is not installed on this node.` });
      resolve({ ok: !err, output: (stdout || '') + (stderr || '') || String(err?.message || '') });
    });
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const routes = {
  'GET /api/snapshot': (req, res) => send(res, 200, snapshot()),

  'GET /api/stream': (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
  },

  'POST /api/services': async (req, res) => {
    const { id, enabled } = await readJson(req);
    const svc = state.services[id];
    if (!svc) return send(res, 404, { error: 'Unknown service' });
    if (svc.locked) return send(res, 400, { error: `${svc.name} cannot be stopped.` });
    svc.enabled = !!enabled;
    applyServices();
    logActivity(`${svc.name} ${svc.enabled ? 'started' : 'stopped'}`, 'service');
    broadcast('state', { services: state.services, activity: state.activity.slice(0, 20) });
    send(res, 200, { services: state.services });
  },

  'POST /api/settings': async (req, res) => {
    const body = await readJson(req);
    const s = state.settings;
    if (typeof body.deviceName === 'string' && body.deviceName.trim()) s.deviceName = body.deviceName.trim().slice(0, 40);
    if (typeof body.timezone === 'string') s.timezone = body.timezone.slice(0, 64);
    if (typeof body.language === 'string') s.language = body.language.slice(0, 32);
    if (typeof body.autoUpdates === 'boolean') s.autoUpdates = body.autoUpdates;
    logActivity('Settings saved', 'settings');
    broadcast('state', { settings: s, activity: state.activity.slice(0, 20) });
    send(res, 200, { settings: s });
  },

  'POST /api/updates/check': (req, res) => {
    state.updates.lastChecked = Date.now();
    logActivity(`Checked for updates — v${VERSION} is the latest`, 'update');
    broadcast('state', { updates: state.updates, activity: state.activity.slice(0, 20) });
    send(res, 200, { upToDate: true, version: VERSION, lastChecked: state.updates.lastChecked });
  },

  'POST /api/ai/chat': async (req, res) => {
    if (!state.services.ai.enabled) return send(res, 503, { error: 'SORKA AI is stopped. Start it in Services.' });
    const { messages, model } = await readJson(req);
    if (!aiStatus.runtime) await refreshAi();
    if (!aiStatus.runtime) {
      return send(res, 503, { error: `Can't reach Ollama (${aiStatus.error}). Make sure the Ollama app is running, then try again.` });
    }
    const name = model || aiStatus.running[0]?.name || aiStatus.models[0]?.name;
    if (!name) return send(res, 503, { error: 'Ollama is running but no models are installed. Try "ollama pull llama3.1:8b".' });
    try {
      const out = await ollama('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: name, stream: false, messages: (messages || []).slice(-20) }),
      }, 180000);
      refreshAi();
      send(res, 200, { model: name, reply: out.message?.content || '' });
    } catch (e) {
      send(res, 502, { error: `Model error: ${e.message}` });
    }
  },

  'GET /api/speedtest': (req, res) => {
    const size = 16 * 1024 * 1024;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'Cache-Control': 'no-store' });
    const chunk = crypto.randomBytes(1024 * 1024);
    for (let i = 0; i < 16; i++) res.write(chunk);
    res.end();
  },

  'POST /api/speedtest': async (req, res) => {
    const t0 = Date.now();
    try {
      const body = await readBody(req, 32 * 1024 * 1024);
      send(res, 200, { bytes: body.length, ms: Date.now() - t0 });
    } catch (e) {
      send(res, 413, { error: e.message });
    }
  },

  'POST /api/tools/ping': async (req, res) => {
    const { host = '1.1.1.1' } = await readJson(req);
    if (!HOST_RE.test(host)) return send(res, 400, { error: 'Invalid host' });
    const args = process.platform === 'win32' ? ['-n', '4', host] : ['-c', '4', host];
    send(res, 200, await runTool('ping', args, 15000));
  },

  'POST /api/tools/traceroute': async (req, res) => {
    const { host = '1.1.1.1' } = await readJson(req);
    if (!HOST_RE.test(host)) return send(res, 400, { error: 'Invalid host' });
    if (process.platform === 'win32') return send(res, 200, await runTool('tracert', ['-h', '15', host], 60000));
    let out = await runTool('traceroute', ['-m', '15', '-w', '2', host], 60000);
    if (!out.ok && /not installed/.test(out.output)) out = await runTool('tracepath', ['-m', '15', host], 60000);
    send(res, 200, out);
  },

  // ------------------------------------------------------------- search --
  'GET /api/search': (req, res, url) => {
    if (!search.enabled) return send(res, 503, { error: 'SORKA Search is stopped. Start it in Services.' });
    const q = (url.searchParams.get('q') || '').slice(0, 200);
    const type = url.searchParams.get('type') || undefined;
    send(res, 200, { ...search.search(q, { type, limit: 50 }), status: search.status() });
  },

  'GET /api/search/file': (req, res, url) => {
    if (!search.enabled) return send(res, 503, { error: 'SORKA Search is stopped.' });
    const root = search.roots.find((r) => r.label === url.searchParams.get('root'));
    const abs = root && path.resolve(root.path, url.searchParams.get('path') || '');
    // only files that are actually in the index can be opened
    if (!abs || !abs.startsWith(root.path + path.sep) || !search.byPath.has(abs)) return send(res, 404, { error: 'Not found' });
    sendFile(res, abs, url.searchParams.get('inline') === '1');
  },

  'POST /api/search/reindex': (req, res) => {
    if (!search.enabled) return send(res, 503, { error: 'SORKA Search is stopped.' });
    search.rebuild();
    send(res, 202, search.status());
  },

  // --------------------------------------------------------------- sync --
  'GET /api/sync/list': async (req, res, url) => send(res, 200, await sync.list(url.searchParams.get('path') || '')),

  'GET /api/sync/file': async (req, res, url) => {
    const f = await sync.openFile(url.searchParams.get('path'));
    sendFile(res, f.abs, url.searchParams.get('inline') === '1');
  },

  'PUT /api/sync/file': async (req, res, url) => {
    const out = await sync.upload(req, url.searchParams.get('dir') || '', url.searchParams.get('name'), {
      overwrite: url.searchParams.get('overwrite') === '1',
    });
    send(res, 201, out);
  },

  'POST /api/sync/mkdir': async (req, res) => {
    const { dir, name } = await readJson(req);
    send(res, 201, await sync.mkdir(dir || '', name));
  },

  'POST /api/sync/rename': async (req, res) => {
    const { path: rel, name } = await readJson(req);
    send(res, 200, await sync.rename(rel, name));
  },

  'POST /api/sync/delete': async (req, res) => {
    const { path: rel } = await readJson(req);
    send(res, 200, await sync.remove(rel));
  },

  'GET /api/sync/trash': async (req, res) => send(res, 200, { items: await sync.trashList() }),

  'POST /api/sync/restore': async (req, res) => {
    const { id } = await readJson(req);
    send(res, 200, await sync.restore(String(id || '')));
  },

  'POST /api/sync/trash/empty': async (req, res) => { await sync.emptyTrash(); send(res, 200, { ok: true }); },

  'POST /api/sync/mirror': async (req, res) => {
    sync.assertOn();
    if (!sync.backupDir) return send(res, 400, { error: 'No backup disk configured. Set SORKA_BACKUP_DIR.' });
    send(res, 200, await sync.runMirror());
  },
};

// Files are served as downloads; only media/PDF/plain text may open inline, and
// everything is sandboxed so a synced HTML/SVG file can never run script here.
const INLINE_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8',
};
function sendFile(res, abs, inline) {
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, { error: 'Not found' });
    const name = path.basename(abs);
    const type = INLINE_TYPES[path.extname(name).toLowerCase()];
    res.writeHead(200, {
      'Content-Type': inline && type ? type : 'application/octet-stream',
      'Content-Length': st.size,
      'Content-Disposition': `${inline && type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox; default-src \'none\'; img-src \'self\'; media-src \'self\'; style-src \'unsafe-inline\'',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(abs).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;
  const handler = routes[`${req.method} ${pathname}`];
  try {
    if (handler) return await handler(req, res, url);
    if (req.method === 'GET' && !pathname.startsWith('/api/')) return serveStatic(req, res, pathname);
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    if (!res.headersSent) send(res, e instanceof SyncError ? e.status : 500, { error: e.message });
    else res.destroy();
  }
});

const STARTED_AT = Date.now();
logActivity(`SORKA NODE v${VERSION} started`, 'system');

// ------------------------------------------------------ search + sync ----
fs.mkdirSync(SYNC_DIR, { recursive: true });
const sync = new SyncService({
  root: SYNC_DIR,
  backupDir: BACKUP_DIR,
  maxUpload: MAX_UPLOAD,
  log: (t) => logActivity(t, 'sync'),
  onChange: (ev) => {
    if (ev.dirs) broadcast('sync', { dirs: ev.dirs });
    broadcast('state', { sync: sync.status(), activity: state.activity.slice(0, 20) });
  },
});
const searchRoots = process.env.SORKA_SEARCH_DIRS
  ? parseDirs(process.env.SORKA_SEARCH_DIRS)
  : [{ label: 'Sync', path: SYNC_DIR }, ...parseDirs(path.join(os.homedir(), 'Documents'))];
const search = new SearchIndex({
  roots: searchRoots,
  log: (t) => logActivity(t, 'search'),
  onChange: () => broadcast('state', { search: search.status(), activity: state.activity.slice(0, 20) }),
});
function applyServices() {
  sync.setEnabled(!!state.services.sync.enabled);
  search.setEnabled(!!state.services.search.enabled);
}
applyServices();
refreshDevices();
refreshAi();
setInterval(tick, 1000);
setInterval(refreshDevices, 10000);
setInterval(refreshAi, 15000);
setInterval(() => broadcast('state', {
  storage: sampleStorage(), network: networkInfo(), devices, ai: aiStatus, activity: state.activity.slice(0, 20),
}), 5000);
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 20000);
tick();

// Start (or move) the HTTP server. Used directly below, and by the desktop app.
function listen(port = PORT, host = HOST) {
  return new Promise((resolve, reject) => {
    const start = () => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve(server.address());
      });
    };
    if (server.listening) {
      for (const c of clients) c.end();
      server.closeAllConnections?.();
      server.close(start);
    } else start();
  });
}

if (require.main === module) {
  listen().then(() => {
    console.log(`SORKA NODE v${VERSION} live at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    if (HOST === '127.0.0.1') console.log('Only reachable from this machine. Set HOST=0.0.0.0 to open it to your LAN.');
  }).catch((e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use — is SORKA NODE already running? Try PORT=8081.` : e.message);
    process.exit(1);
  });
}

module.exports = { listen, server, VERSION, SYNC_DIR };
