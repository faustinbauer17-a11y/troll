/* SORKA NODE — live dashboard client.
 * Connects to the SORKA NODE server (server.js) over Server-Sent Events.
 * If no server is reachable (e.g. the file is opened on its own), it runs on
 * simulated demo data and says so in the header. */
'use strict';

// ------------------------------------------------------------------ icons --
const ICONS = {
  logo: '<path d="M12 2.6 20.2 7.3v9.4L12 21.4 3.8 16.7V7.3z"/><path d="M3.8 7.3 12 12l8.2-4.7M12 12v9.4"/><path d="M7.9 5 16.1 9.6v4.6M12 7.3l4.1 2.3"/>',
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" fill="currentColor" stroke="none"/>',
  ai: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4M6 6l2.8 2.8M15.2 15.2 18 18M6 18l2.8-2.8M15.2 8.8 18 6"/><circle cx="12" cy="12" r="2.5"/>',
  storage: '<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M3.5 9h17"/>',
  network: '<path d="M2.5 9.5a14 14 0 0 1 19 0M5.5 12.8a9.5 9.5 0 0 1 13 0M8.6 16a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19" r="1" fill="currentColor"/>',
  services: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><circle cx="12" cy="12" r="3"/><path d="M12 6.5v2.5M12 15v2.5M6.5 12H9M15 12h2.5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>',
  updates: '<path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v3h3M4 13a8 8 0 0 0 14.6 4.5M20 20v-3h-3"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="1.5"/><rect x="9.5" y="9.5" width="5" height="5"/><path d="M9 2.5V6M12 2.5V6M15 2.5V6M9 18v3.5M12 18v3.5M15 18v3.5M2.5 9H6M2.5 12H6M2.5 15H6M18 9h3.5M18 12h3.5M18 15h3.5"/>',
  ram: '<rect x="2.5" y="6" width="19" height="10" rx="1"/><path d="M6 9.5h2.5v3H6zM10.75 9.5h2.5v3h-2.5zM15.5 9.5H18v3h-2.5zM5 16v2.5M9 16v2.5M13 16v2.5M17 16v2.5"/>',
  db: '<ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13M4.5 9.8c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8M4.5 14.2c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z"/>',
  cube: '<path d="M12 2.6 20.2 7.3v9.4L12 21.4 3.8 16.7V7.3z"/><path d="M3.8 7.3 12 12l8.2-4.7M12 12v9.4"/>',
  brain: '<path d="M12 5a3 3 0 0 0-5.6-1.4A3 3 0 0 0 4 8.5a3.5 3.5 0 0 0 0 6A3 3 0 0 0 6.5 19 3 3 0 0 0 12 19.5zM12 5a3 3 0 0 1 5.6-1.4A3 3 0 0 1 20 8.5a3.5 3.5 0 0 1 0 6 3 3 0 0 1-2.5 4.5A3 3 0 0 1 12 19.5z"/><path d="M12 5v14.5M8 9.5a2 2 0 0 0 2 2M16 9.5a2 2 0 0 1-2 2M8 15a2 2 0 0 1 2-2M16 15a2 2 0 0 0-2-2"/>',
  link: '<path d="M9.5 14.5 14.5 9.5"/><path d="M11 7.5l1.4-1.4a4 4 0 0 1 5.6 5.6L16.5 13M13 16.5l-1.4 1.4a4 4 0 0 1-5.6-5.6L7.5 11"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v3h3M4 13a8 8 0 0 0 14.6 4.5M20 20v-3h-3"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  sparkle: '<path d="M12 2.5c.6 4.8 2.7 6.9 7.5 7.5-4.8.6-6.9 2.7-7.5 7.5-.6-4.8-2.7-6.9-7.5-7.5 4.8-.6 6.9-2.7 7.5-7.5z" transform="translate(0 2)"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r=".8" fill="currentColor"/><circle cx="3.5" cy="12" r=".8" fill="currentColor"/><circle cx="3.5" cy="18" r=".8" fill="currentColor"/>',
  monitor: '<rect x="3" y="4" width="18" height="13" rx="1.5"/><path d="M3 14h18M9 20h6"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
  tablet: '<rect x="5" y="2.5" width="14" height="19" rx="2"/><path d="M11 18.5h2"/>',
  laptop: '<rect x="4.5" y="5" width="15" height="10" rx="1"/><path d="M2.5 18.5h19"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  send: '<path d="M7 17 17 7M8 7h9v9"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  wifi: '<path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.6 15.8a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19" r="1" fill="currentColor"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  gauge: '<path d="M4 18a9 9 0 1 1 16 0"/><path d="m12 14 4-5"/><circle cx="12" cy="14" r="1.3"/>',
  dots: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  route: '<circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/><path d="M8.5 19H17a3.5 3.5 0 0 0 0-7H7a3.5 3.5 0 0 1 0-7h8.5"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M8.5 13h7M8.5 17h5"/>',
  folder: '<path d="M3 6.5a1.5 1.5 0 0 1 1.5-1.5h4.4l2 2.5h8.6A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/>',
  server: '<rect x="3.5" y="4" width="17" height="7" rx="1.5"/><rect x="3.5" y="13" width="17" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
  backup: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  wand: '<path d="m4 20 11-11M14 4v3M12.5 5.5h3M19 9v3M17.5 10.5h3M18 3l1 1"/><circle cx="16" cy="8" r="1"/>',
  shield: '<path d="M12 3 4.5 6v6c0 4.5 3.2 7.8 7.5 9 4.3-1.2 7.5-4.5 7.5-9V6z"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.6-.9 1.6-1.6 0-.9-.6-1.2-.6-2.1 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4c0-4.8-4-8.7-9-8.7z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>',
  power: '<path d="M12 3v8M6.3 6.3a8 8 0 1 0 11.4 0"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m4 18 5-5 4 4 3-3 4 4"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10.5 5-3v9l-5-3z"/>',
  code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
  sliders: '<path d="M5 21v-7M5 10V3M12 21v-9M12 8V3M19 21v-5M19 12V3M2 14h6M9 8h6M16 16h6"/>',
};
const icon = (name, cls = '') =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

// -------------------------------------------------------------- helpers --
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function fmtBytes(n, digits = 1) {
  if (n == null || isNaN(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (Math.abs(n) >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(digits)} ${u[i]}`;
}
const fmtGB = (n) => (n == null ? '—' : `${Math.round(n / 1024 ** 3)}`);
const fmtRate = (n) => (n == null ? '—' : `${fmtBytes(n)}/s`);
function fmtUptime(sec) {
  if (sec == null) return '—';
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h ${m}min` : `${h}h ${m}min`;
}
function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
function fmtLink(mbps) {
  if (!mbps) return null;
  return mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)} Gb/s` : `${mbps} Mb/s`;
}
function tz() { return S.snap?.settings?.timezone || undefined; }
function fmtDate(ts, opts) {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: tz(), ...opts }).format(ts); }
  catch { return new Intl.DateTimeFormat('en-US', opts).format(ts); }
}

function toast(msg, action) {
  const el = $('#toast');
  el.textContent = msg;
  if (action) {
    const b = document.createElement('button');
    b.className = 'toast-btn';
    b.textContent = action.label;
    b.onclick = () => { el.hidden = true; action.fn(); };
    el.appendChild(b);
  }
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), action ? 6000 : 2800);
}

// ---------------------------------------------------------------- charts --
// Smooth line through points (Catmull-Rom -> cubic Bézier).
function smoothPath(pts) {
  if (pts.length < 2) return '';
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

let gradId = 0;
/** Draw one or more series into an <svg>. series: [{values, color, fill, width}] */
function drawChart(svg, series, { min, max, minSpan = 4, padTop = 0.18, padBottom = 0.12 } = {}) {
  if (!svg) return;
  const W = 300, H = 100;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  const all = series.flatMap((s) => s.values).filter((v) => v != null);
  if (!all.length) { svg.innerHTML = ''; return; }
  let lo = min ?? Math.min(...all), hi = max ?? Math.max(...all);
  if (hi - lo < minSpan) { const mid = (hi + lo) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
  if (min != null) lo = min;
  const span = hi - lo || 1;
  const y = (v) => H - padBottom * H - ((v - lo) / span) * H * (1 - padTop - padBottom);
  let defs = '', body = '';
  for (const s of series) {
    const n = s.values.length;
    const pts = s.values.map((v, i) => [n === 1 ? W : (i / (n - 1)) * W, y(v ?? lo)]);
    const d = smoothPath(pts);
    if (s.fill) {
      const id = `g${++gradId}`;
      defs += `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.fill}" stop-opacity=".35"/><stop offset="1" stop-color="${s.fill}" stop-opacity="0"/></linearGradient>`;
      body += `<path d="${d} L${W},${H} L0,${H} Z" fill="url(#${id})"/>`;
    }
    body += `<path d="${d}" fill="none" stroke="${s.color || 'var(--line)'}" stroke-width="${s.width || 1.6}" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  }
  svg.innerHTML = `<defs>${defs}</defs>${body}`;
}

// ------------------------------------------------------------- app state --
// Inside the SORKA NODE desktop app (window opened with ?app=1), files and
// links open in the computer's normal browser instead of inside the app.
const EMBEDDED = new URLSearchParams(location.search).has('app') || navigator.userAgent.includes('Electron');
function openExternal(url) {
  const u = new URL(url, location.href);
  if (EMBEDDED && !navigator.userAgent.includes('Electron')) {
    u.searchParams.set('sorka_external', '1');
    location.href = u.href; // the app intercepts this and hands it to the browser
  } else {
    window.open(u.href, '_blank', 'noopener');
  }
}

const S = {
  snap: null,       // full snapshot (settings, services, storage, ...)
  latest: null,     // latest metrics tick
  history: { cpu: [], ram: [], netRx: [], netTx: [], diskR: [], diskW: [] },
  connected: false,
  demo: false,
  view: 'dashboard',
  chat: [],
  model: null,
  settingsTab: 'general',
};
const HIST = 120;

function pushHistory(m) {
  const h = S.history;
  const add = (k, v) => { h[k].push(v); if (h[k].length > HIST) h[k].shift(); };
  add('cpu', +m.cpu.percent.toFixed(1));
  add('ram', +m.mem.percent.toFixed(1));
  add('netRx', m.net ? m.net.rx : 0);
  add('netTx', m.net ? m.net.tx : 0);
  add('diskR', m.disk ? m.disk.read : 0);
  add('diskW', m.disk ? m.disk.write : 0);
}

function onMetrics(m) {
  S.latest = m;
  pushHistory(m);
  refresh();
}
function onState(patch) {
  Object.assign(S.snap, patch);
  refresh(true);
}

// ------------------------------------------------------------ data layer --
async function api(path, body, method = 'POST') {
  if (S.demo) return Demo.api(path, body);
  const res = await fetch(path, {
    method,
    // our own header: the server refuses changes that come from other websites
    headers: { 'X-Sorka-Request': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.login) showLogin();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function connect() {
  try {
    if (location.protocol === 'file:') throw new Error('file');
    const res = await fetch('api/snapshot', { cache: 'no-store' });
    if (res.status === 401) return showLogin(); // a password is set and this device isn't signed in
    if (!res.ok) throw new Error('no api');
    const snap = await res.json();
    if (!snap || !snap.version) throw new Error('bad api');
    S.snap = snap;
    S.history = snap.history;
    S.latest = snap.latest;
  } catch {
    return Demo.start();
  }
  S.connected = true;
  const es = new EventSource('api/stream');
  es.addEventListener('metrics', (e) => onMetrics(JSON.parse(e.data)));
  es.addEventListener('state', (e) => onState(JSON.parse(e.data)));
  es.addEventListener('sync', () => { if (S.view === 'sync') loadFiles(); });
  es.onopen = () => { S.connected = true; updateChrome(); };
  es.onerror = () => { S.connected = false; updateChrome(); };
  render();
}

// ---------------------------------------------------------- demo source --
const Demo = (() => {
  const GB = 1024 ** 3;
  const walk = (v, step, lo, hi) => clamp(v + (Math.random() - 0.5) * step, lo, hi);
  let cpu = 12, ram = 28, rx = 318e3, tx = 642e3, start = Date.now() - (2 * 3600 + 14 * 60) * 1000;
  const now = Date.now();
  const snap = {
    version: '1.0.0', hostname: 'sorka-node', platform: 'Demo', arch: 'arm64', startedAt: start,
    settings: { deviceName: 'SORKA NODE', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, language: 'English', autoUpdates: true },
    services: {
      core: { name: 'SORKA Core', desc: 'Core system services and identity.', icon: 'cube', enabled: true, locked: true },
      ai: { name: 'SORKA AI', desc: 'AI runtime and model management.', icon: 'brain', enabled: true },
      connect: { name: 'SORKA Connect', desc: 'Connect devices and sync data.', icon: 'link', enabled: true },
      search: { name: 'SORKA Search', desc: 'Privacy-first search engine.', icon: 'search', enabled: true },
      sync: { name: 'SORKA Sync', desc: 'Keep files in sync across devices.', icon: 'sync', enabled: true },
      music: { name: 'SORKA Music', desc: 'Your music, anywhere.', icon: 'music', enabled: true },
    },
    updates: { lastChecked: now - 3600e3 },
    activity: [
      { text: 'SORKA AI model loaded', kind: 'ai', at: now - 2 * 60e3 },
      { text: 'New update available (v1.0.1)', kind: 'update', at: now - 7 * 60e3 },
      { text: 'Backup completed', kind: 'system', at: now - 15 * 60e3 },
      { text: 'Device connected: iPhone', kind: 'device', at: now - 3600e3 },
    ],
    storage: {
      volumes: [
        { label: 'System', path: '/', used: 48 * GB, total: 64 * GB },
        { label: 'Data', path: '/srv/data', used: 57 * GB, total: 128 * GB },
        { label: 'Backups', path: '/mnt/backup', used: 0, total: 64 * GB },
      ],
      used: 105 * GB, total: 256 * GB, percent: 41.0,
    },
    network: {
      interfaces: [{ name: 'eth0', ip: '192.168.1.42', type: 'Ethernet', speedMbps: 2500 }],
      primary: { name: 'eth0', ip: '192.168.1.42', type: 'Ethernet', speedMbps: 2500 },
      wifiActive: false,
    },
    devices: [
      { ip: '192.168.1.24', name: 'SORKA ONE', mac: '' },
      { ip: '192.168.1.42', name: 'SORKA TAB', mac: '' },
      { ip: '192.168.1.87', name: 'SORKA BOOK', mac: '' },
    ],
    ai: {
      runtime: true,
      models: [
        { name: 'llama3.1:8b', size: 4.1 * 1e9, active: true, params: '8B' },
        { name: 'gpt-oss:120b', size: 118 * 1e9, active: false, params: '120B' },
        { name: 'qwen2.5:7b', size: 3.9 * 1e9, active: false, params: '7B' },
      ],
      running: [{ name: 'llama3.1:8b', size: 4.9e9, vram: 0.8 * GB }],
    },
    capabilities: { netRates: true, diskRates: true, devices: true },
    identity: { nodeId: 'SORKA-7KQ2-M9XD-4TPA', name: 'Sorka', color: 0, passwordSet: true },
    search: { enabled: true, indexing: false, files: 1284, textFiles: 871, terms: 40211, lastIndexed: now - 4 * 60e3, durationMs: 840, roots: [{ label: 'Sync', path: '/home/sorka/SORKA' }, { label: 'Documents', path: '/home/sorka/Documents' }] },
    sync: { enabled: true, root: '/home/sorka/SORKA', backupDir: '/mnt/backup', files: 342, folders: 18, bytes: 4.2 * GB, trash: 3, mirror: { running: false, lastRun: now - 20 * 60e3, copied: 4, bytes: 0, files: 342, error: null } },
  };
  const DEMO_FILES = {
    '': [['Documents', 'dir'], ['Music', 'dir'], ['Photos', 'dir'], ['garden-plan.md', 'file', 2400], ['taxes-2026.pdf', 'file', 812e3], ['vacation.mp4', 'file', 1.4e9]],
    Documents: [['meeting-notes.txt', 'file', 3100], ['budget.xlsx', 'file', 48e3]],
    Music: [['demo-track.flac', 'file', 31e6]],
    Photos: [['beach.jpg', 'file', 4.1e6], ['sunset.png', 'file', 6.3e6]],
  };
  const DEMO_DOCS = [
    ['Sync', 'garden-plan.md', 'Quarterly budget for the garden project. Tomatoes, basil and a new irrigation pump.'],
    ['Sync', 'Documents/meeting-notes.txt', 'Meeting notes: renew the irrigation contract and plan the spring backup.'],
    ['Sync', 'taxes-2026.pdf', null], ['Sync', 'Photos/beach.jpg', null], ['Sync', 'Photos/sunset.png', null],
    ['Documents', 'recipes/pesto.md', 'Basil, garlic, pine nuts, parmesan and olive oil. Blend until smooth.'],
    ['Sync', 'Music/demo-track.flac', null], ['Sync', 'vacation.mp4', null],
  ];
  function tick() {
    cpu = walk(cpu, 6, 3, 45); ram = walk(ram, 1.2, 22, 40);
    rx = Math.max(20e3, walk(rx, 260e3, 20e3, 1.8e6) * (Math.random() < 0.08 ? 3 : 1));
    tx = Math.max(20e3, walk(tx, 300e3, 40e3, 2.2e6) * (Math.random() < 0.08 ? 2.5 : 1));
    return {
      t: Date.now(),
      cpu: { percent: cpu, ghz: 0.8 + cpu / 40, cores: 8, model: 'Demo CPU' },
      mem: { percent: ram, used: (ram / 100) * 16 * GB, total: 16 * GB },
      net: { rx, tx },
      disk: { read: Math.random() * 6e6 * (Math.random() < 0.2 ? 4 : 1), write: Math.random() * 3e6 },
      uptime: (Date.now() - start) / 1000,
      load: [0.4, 0.5, 0.6],
    };
  }
  return {
    start() {
      S.demo = true;
      S.snap = snap;
      for (let i = 0; i < 60; i++) pushHistory(tick());
      S.latest = tick();
      render();
      setInterval(() => onMetrics(tick()), 1000);
    },
    async get(path) {
      const u = new URL(path, 'http://x/');
      if (u.pathname === '/api/sync/list') {
        const p = u.searchParams.get('path') || '';
        return { path: p, entries: (DEMO_FILES[p] || []).map(([name, type, size]) => ({ name, type, size: size ?? null, mtime: now - Math.random() * 9e8 })) };
      }
      if (u.pathname === '/api/id') {
        return { ...snap.identity, createdAt: now - 30 * 86400e3, you: { local: true, signedIn: false }, sessions: [
          { id: 'a1', device: 'iPhone · Safari', ip: '192.168.1.24', createdAt: now - 5 * 86400e3, lastSeen: now - 2 * 60e3 },
          { id: 'b2', device: 'Windows PC · Edge', ip: '192.168.1.87', createdAt: now - 9 * 86400e3, lastSeen: now - 3 * 3600e3 },
        ] };
      }
      if (u.pathname === '/api/sync/trash') return { items: [{ id: 'x', path: 'old-draft.docx', type: 'file', deletedAt: now - 3600e3, size: 20e3 }] };
      if (u.pathname === '/api/search') {
        const words = (u.searchParams.get('q').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
        const type = u.searchParams.get('type');
        const results = DEMO_DOCS.filter(([, p, text]) => words.every((w) => (p + ' ' + (text || '')).toLowerCase().includes(w)))
          .map(([root, p, text]) => ({ root, path: p, name: p.split('/').pop(), kind: kindOf(p), size: 24e3, mtime: now - 86400e3, snippet: text }))
          .filter((r) => !type || r.kind === type);
        return { query: u.searchParams.get('q'), total: results.length, ms: 0.3, results };
      }
      throw new Error('Not available in demo mode');
    },
    async api(path, body) {
      await new Promise((r) => setTimeout(r, 300));
      const log = (text, kind) => snap.activity.unshift({ text, kind, at: Date.now() });
      if (path === 'api/services') {
        const s = snap.services[body.id];
        if (s.locked) throw new Error(`${s.name} cannot be stopped.`);
        s.enabled = body.enabled; log(`${s.name} ${s.enabled ? 'started' : 'stopped'}`, 'service');
        return { services: snap.services };
      }
      if (path === 'api/settings') { Object.assign(snap.settings, body); log('Settings saved', 'settings'); return { settings: snap.settings }; }
      if (path === 'api/updates/check') { snap.updates.lastChecked = Date.now(); log('Checked for updates — v1.0.0 is the latest', 'update'); return { upToDate: true, version: '1.0.0' }; }
      if (path === 'api/ai/chat') {
        await new Promise((r) => setTimeout(r, 700));
        return { model: 'demo', reply: 'This is a demo preview, so no model is running. Start the SORKA NODE server (node server.js) with Ollama installed and this assistant answers with your local model — nothing leaves your machine.' };
      }
      if (path === 'api/id/profile') {
        Object.assign(snap.identity, { name: body.name.trim(), color: body.color });
        return { identity: snap.identity };
      }
      if (path.startsWith('api/id/')) throw new Error('Needs a live SORKA NODE server');
      if (path.startsWith('api/sync/') || path.startsWith('api/search/')) throw new Error('Needs a live SORKA NODE server');
      if (path.startsWith('api/tools/')) return { ok: true, output: 'Demo mode: network tools run on a live SORKA NODE server.' };
      throw new Error('Not available in demo mode');
    },
  };
})();

// ------------------------------------------------------------- shell UI --
const NAV = [
  ['dashboard', 'Dashboard', 'home'],
  ['ai', 'AI', 'ai'],
  ['storage', 'Storage', 'storage'],
  ['network', 'Network', 'network'],
  ['search', 'Search', 'search'],
  ['sync', 'Sync', 'sync'],
  ['services', 'Services', 'services'],
  ['settings', 'Settings', 'settings'],
  ['updates', 'Updates', 'updates'],
];

function buildNav() {
  $('#nav').innerHTML = NAV.map(([id, label, ic]) =>
    `<a href="#/${id}" data-nav="${id}">${icon(ic)}<span>${label}</span></a>`).join('');
  $$('[data-icon]').forEach((el) => { el.innerHTML = icon(el.dataset.icon); });
}

function updateChrome() {
  const snap = S.snap;
  if (!snap) return;
  updateAvatar();
  const online = S.demo || S.connected;
  $$('[data-bind="onlineDot"]').forEach((d) => { d.className = `dot ${online ? 'live' : 'off'}`; });
  $$('[data-bind="onlineWord"]').forEach((w) => { w.textContent = online ? 'Online' : 'Offline'; w.style.color = online ? '' : 'var(--red)'; });
  $$('[data-bind="deviceName"]').forEach((el) => { el.textContent = snap.settings.deviceName; });
  $$('[data-bind="versionShort"]').forEach((el) => { el.textContent = `v${snap.version}`; });
  $('[data-bind="uptime"]').textContent = `↓ Uptime: ${fmtUptime(S.latest?.uptime)}`;
  $('#mode-badge').hidden = !S.demo;
  drawChart($('[data-chart="sideWave"]'), [{ values: S.history.cpu.slice(-50), color: 'var(--faint)', fill: 'var(--faint)' }], { minSpan: 8 });
  $('#clock').textContent = `${fmtDate(Date.now(), { hour: '2-digit', minute: '2-digit', hour12: false })}  ${fmtDate(Date.now(), { weekday: 'short', month: 'short', day: 'numeric' })}`;
}

// ------------------------------------------------------------- views ----
const set = (k, v) => $$(`[data-k="${k}"]`, $('#view')).forEach((el) => { el.textContent = v; });
const setHTML = (k, v) => $$(`[data-k="${k}"]`, $('#view')).forEach((el) => { if (el.innerHTML !== v) el.innerHTML = v; });
const chart = (k) => $(`[data-chart="${k}"]`, $('#view'));
const SPARK = 60;

function servicesSummary() {
  const svcs = Object.values(S.snap.services);
  const off = svcs.filter((s) => !s.enabled).length;
  return off ? `${off} service${off > 1 ? 's' : ''} stopped` : 'All services operational';
}

function deviceIcon(name = '') {
  if (/phone|iphone|android|pixel|galaxy|one/i.test(name)) return 'phone';
  if (/ipad|tab/i.test(name)) return 'tablet';
  if (/book|laptop|mac|pc|desktop/i.test(name)) return 'laptop';
  return 'monitor';
}

function devicesHTML(limit = 3) {
  const list = S.snap.devices || [];
  if (!list.length) {
    return `<div class="empty">${S.snap.capabilities?.devices ? 'No other devices seen on your network yet.' : 'Device discovery needs Linux (reads the ARP table).'}</div>`;
  }
  return list.slice(0, limit).map((d) => `
    <div class="device">${icon(deviceIcon(d.name))}
      <div><div class="dname"><span class="dot"></span>${esc(d.name || 'Device')}</div>
      <div class="dmeta">Connected · ${esc(d.ip)}</div></div>
    </div>`).join('');
}

function activityHTML(limit = 4) {
  const list = S.snap.activity || [];
  if (!list.length) return '<div class="empty">Nothing yet.</div>';
  return list.slice(0, limit).map((a) => `
    <div class="list-row"><span class="bullet"></span><span class="grow">${esc(a.text)}</span><span class="when">${ago(a.at)}</span></div>`).join('');
}

function aiState() {
  const ai = S.snap.ai;
  if (!S.snap.services.ai.enabled) return { ok: false, word: 'Stopped', note: 'SORKA AI is stopped in Services.' };
  if (!ai.runtime) return { ok: false, word: 'Not connected', note: "Can't reach Ollama on this node." };
  return { ok: true, word: 'Running', note: 'Local AI infrastructure, always ready.' };
}

const VIEWS = {
  // ======================================================= DASHBOARD ==
  dashboard: {
    title: 'Dashboard',
    subtitle: 'Your personal infrastructure. Always on.',
    render: () => `
      <div class="row cols-4">
        <div class="card stat"><div class="label">${icon('cpu')}CPU</div>
          <div class="big" data-k="cpu">—</div><div class="meta">${icon('down', 'i14')}<span data-k="ghz">—</span></div>
          <svg class="chart" data-chart="cpu"></svg></div>
        <div class="card stat"><div class="label">${icon('ram')}RAM</div>
          <div class="big" data-k="ram">—</div><div class="meta"><b data-k="ramUsed">—</b> / <span data-k="ramTotal">—</span></div>
          <svg class="chart" data-chart="ram"></svg></div>
        <div class="card stat"><div class="label">${icon('db')}Storage</div>
          <div class="big" data-k="disk">—</div><div class="meta"><b data-k="diskUsed">—</b> / <span data-k="diskTotal">—</span></div>
          <div class="bar"><i data-k="diskBar" style="width:0"></i></div></div>
        <div class="card stat"><div class="label">${icon('globe')}Network</div>
          <div class="big md">${icon('up', 'i18')}<span data-k="tx">—</span></div>
          <div class="meta">${icon('down', 'i14')}<b data-k="rx">—</b></div>
          <svg class="chart" data-chart="net"></svg></div>
      </div>

      <div class="row split-dash">
        <div class="card">
          <div class="card-head">
            <div class="card-title">${icon('cube')}<div>SORKA Core<span class="sub">System status</span></div></div>
            <a class="btn" href="#/services">Manage ${icon('arrow')}</a>
          </div>
          <div class="status-line"><span class="dot live"></span>Running</div>
          <div class="muted small" data-k="coreSummary"></div>
          <div class="tiles" data-k="tiles"></div>
        </div>
        <div class="card">
          <div class="assistant-glow"></div>
          <div class="card-title">${icon('sparkle')}AI Assistant</div>
          <p class="muted" style="margin:8px 0 0;font-size:16px">Local and private. Always yours.</p>
          <form class="ask" id="dash-ask">
            <input id="dash-input" placeholder="Ask anything..." autocomplete="off" aria-label="Ask the assistant">
            <button class="send" aria-label="Send">${icon('send')}</button>
          </form>
          <div class="chips">
            <button class="btn" data-chip="Summarise: ">Summarise</button>
            <button class="btn" data-chip="Write code to ">Code</button>
            <button class="btn" data-chip="Explain ">Explain</button>
            <button class="btn" data-more>More...</button>
          </div>
        </div>
      </div>

      <div class="row split-bottom">
        <div class="card">
          <div class="card-head"><div class="card-title">${icon('list')}Recent Activity</div>
            <button class="link" data-action="logs">View all ${icon('arrow')}</button></div>
          <div class="list" data-k="activity"></div>
        </div>
        <div class="card">
          <div class="card-head"><div class="card-title">${icon('monitor')}Connected Devices</div>
            <a class="link" href="#/network"><span data-k="devCount"></span> ${icon('arrow')}</a></div>
          <div data-k="devices"></div>
        </div>
        <div class="card">
          <div class="card-head"><div class="card-title">${icon('updates')}System</div><span class="pill">Up to date</span></div>
          <p class="muted small" style="margin:10px 0 30px"><span data-k="sysName"></span> is running the latest version.</p>
          <div style="text-align:center"><button class="btn" data-action="check-updates">Check for updates</button></div>
        </div>
      </div>`,
    mount() {
      const input = $('#dash-input');
      $('#dash-ask').addEventListener('submit', (e) => {
        e.preventDefault();
        const q = input.value.trim();
        if (!q) return input.focus();
        input.value = '';
        openChat(q);
      });
      $$('[data-chip]').forEach((b) => b.addEventListener('click', () => { input.value = b.dataset.chip; input.focus(); }));
      $('[data-more]').addEventListener('click', () => openChat());
    },
    update() {
      const m = S.latest, snap = S.snap, h = S.history;
      if (m) {
        set('cpu', `${Math.round(m.cpu.percent)}%`);
        set('ghz', m.cpu.ghz ? `${m.cpu.ghz.toFixed(1)} GHz` : `${m.cpu.cores} cores`);
        set('ram', `${Math.round(m.mem.percent)}%`);
        set('ramUsed', fmtBytes(m.mem.used).replace(' GB', ''));
        set('ramTotal', fmtBytes(m.mem.total, 0));
        set('tx', fmtRate(m.net?.tx));
        set('rx', fmtRate(m.net?.rx));
      }
      const st = snap.storage;
      set('disk', `${Math.round(st.percent)}%`);
      set('diskUsed', fmtGB(st.used));
      set('diskTotal', `${fmtGB(st.total)} GB`);
      $('[data-k="diskBar"]').style.width = `${st.percent}%`;
      drawChart(chart('cpu'), [{ values: h.cpu.slice(-SPARK) }], { minSpan: 10 });
      drawChart(chart('ram'), [{ values: h.ram.slice(-SPARK) }], { minSpan: 6 });
      drawChart(chart('net'), [{ values: h.netRx.slice(-SPARK).map((v, i) => v + (h.netTx.slice(-SPARK)[i] || 0)), fill: 'var(--line)', width: 1.4 }], { min: 0, padTop: 0.05, padBottom: 0 });
      set('coreSummary', servicesSummary());
      setHTML('tiles', ['ai', 'connect', 'search', 'sync'].map((id) => {
        const s = snap.services[id];
        const extra = s.enabled && id === 'search' ? ` · ${(snap.search.files || 0).toLocaleString()} files`
          : s.enabled && id === 'sync' ? ` · ${(snap.sync.files || 0).toLocaleString()} files` : '';
        const href = id === 'search' || id === 'sync' ? `#/${id}` : id === 'ai' ? '#/ai' : '#/services';
        return `<a class="tile" href="${href}">${icon(s.icon)}<span class="name">${esc(s.name)}</span>
          <span class="state"><span class="dot ${s.enabled ? '' : 'idle'}"></span>${s.enabled ? 'Active' : 'Stopped'}${extra}</span></a>`;
      }).join(''));
      setHTML('activity', activityHTML(4));
      setHTML('devices', devicesHTML(3));
      set('devCount', `${(snap.devices || []).length} online`);
      set('sysName', snap.settings.deviceName);
    },
  },

  // ============================================================== AI ==
  ai: {
    title: 'AI',
    subtitle: 'Manage your local AI models and inference.',
    render: () => `
      <div class="row split-ai">
        <div class="card" style="display:flex;gap:28px;align-items:center">
          ${icon('brain', 'big-ic').replace('<svg', '<svg style="width:64px;height:64px;flex:none"')}
          <div style="flex:1">
            <div style="font-size:22px;font-weight:600">SORKA AI</div>
            <div class="status-line" data-k="aiLine"></div>
            <div class="muted small" style="margin-top:6px" data-k="aiNote"></div>
          </div>
          <button class="btn sm" data-action="chat" style="align-self:flex-end">Open Assistant ${icon('arrow')}</button>
        </div>
        <div class="card">
          <div class="card-title" style="font-size:15px">${icon('gauge')}Performance</div>
          <svg class="chart-md" data-chart="perf" style="margin:4px 0 8px"></svg>
          <div class="trio">
            <div><div class="v" data-k="pCpu">—</div><div class="k"><span class="dot idle"></span>CPU</div></div>
            <div><div class="v" data-k="pRam">—</div><div class="k"><span class="dot idle"></span>RAM</div></div>
            <div><div class="v" data-k="pVram">—</div><div class="k"><span class="dot idle"></span>VRAM</div></div>
          </div>
        </div>
      </div>
      <div class="row split-wide">
        <div class="card">
          <div class="card-head"><div class="card-title" style="font-size:15px">Models</div><span class="muted small" data-k="modelCount"></span></div>
          <div class="models" data-k="models"></div>
        </div>
        <div class="card">
          <div class="card-title" style="font-size:15px;margin-bottom:16px">Quick Actions</div>
          <div class="actions">
            <button class="action" data-action="models">${icon('server')}Manage Models</button>
            <button class="action" data-action="chat">${icon('chat')}Run Local Chat</button>
            <button class="action" data-action="logs">${icon('file')}View Logs</button>
          </div>
        </div>
      </div>`,
    mount() {
      $('[data-k="models"]').addEventListener('click', (e) => {
        const row = e.target.closest('[data-model]');
        if (!row) return;
        S.model = row.dataset.model;
        toast(`Assistant will use ${S.model}`);
        refresh(true);
      });
    },
    update() {
      const ai = S.snap.ai, st = aiState(), m = S.latest;
      setHTML('aiLine', `<span class="dot ${st.ok ? 'live' : 'off'}"></span>${st.word}`);
      $('[data-k="aiLine"]').classList.toggle('bad', !st.ok);
      set('aiNote', st.note);
      if (m) {
        set('pCpu', `${Math.round(m.cpu.percent)}%`);
        set('pRam', `${Math.round(m.mem.percent)}%`);
      }
      const vram = (ai.running || []).reduce((a, r) => a + (r.vram || 0), 0);
      set('pVram', ai.running?.length ? fmtBytes(vram) : '—');
      drawChart(chart('perf'), [{ values: S.history.cpu.slice(-90) }], { minSpan: 10 });
      set('modelCount', ai.runtime ? `${ai.models.length} installed` : 'Not connected');
      const chosen = S.model || ai.running?.[0]?.name || ai.models[0]?.name;
      setHTML('models', ai.models.length ? ai.models.map((md) => `
        <button class="trow" data-model="${esc(md.name)}" style="width:100%;background:none;border-left:0;border-right:0;border-bottom:0;cursor:pointer;text-align:left">
          ${icon('ai')}<span>${esc(md.name)}${md.name === chosen ? ' <span class="muted small">· default</span>' : ''}</span>
          <span class="state-tag ${md.active ? '' : 'off'}"><span class="dot"></span>${md.active ? 'Active' : 'Available'}</span>
          <span class="muted size" style="text-align:right">${fmtBytes(md.size)}</span>${icon('chev', 'chev')}
        </button>`).join('')
        : `<div class="empty">${ai.runtime ? 'No models installed. Run <code>ollama pull llama3.2:3b</code> on this node.'
          : `Can't reach Ollama. Make sure the Ollama app is running on this node — SORKA retries every 15 seconds.${ai.error ? `<br><span class="small">Details: ${esc(ai.error)}</span>` : ''}`}</div>`);
    },
  },

  // ========================================================= STORAGE ==
  storage: {
    title: 'Storage',
    subtitle: 'Manage your storage space and data.',
    render: () => `
      <div class="row split-ai">
        <div class="card"><div class="gauge-wrap">
          <div class="gauge"><svg viewBox="0 0 120 120"><circle class="track" cx="60" cy="60" r="50"/><circle class="val" data-k="ring" cx="60" cy="60" r="50" stroke-dasharray="314.16" stroke-dashoffset="314.16"/></svg><div class="num" data-k="pct">—</div></div>
          <div><div class="muted small">Used</div><div style="font-size:22px;font-weight:600;margin:6px 0" data-k="usedOf">—</div>
          <div class="state-tag" data-k="health"></div></div>
        </div></div>
        <div class="card">
          <div class="card-head"><div class="card-title" style="font-size:15px">Storage Activity</div><span class="muted small">Live · <span data-k="io">—</span></span></div>
          <svg class="chart-lg" data-chart="io"></svg>
        </div>
      </div>
      <div class="row split-wide">
        <div class="card"><div class="card-title" style="font-size:15px;margin-bottom:8px">Storage Locations</div><div class="locations" data-k="locs"></div></div>
        <div class="card"><div class="card-title" style="font-size:15px;margin-bottom:16px">Actions</div>
          <div class="actions">
            <button class="action" data-action="files">${icon('folder')}Manage Files</button>
            <button class="action" data-action="backup">${icon('backup')}Configure Backup</button>
            <button class="action" data-action="optimize">${icon('wand')}Optimize Storage</button>
          </div></div>
      </div>`,
    update() {
      const st = S.snap.storage;
      set('pct', `${Math.round(st.percent)}%`);
      $('[data-k="ring"]').style.strokeDashoffset = 314.16 * (1 - st.percent / 100);
      set('usedOf', `${fmtGB(st.used)} GB / ${fmtGB(st.total)} GB`);
      const healthy = st.percent < 90;
      setHTML('health', `<span class="dot"></span>${healthy ? 'Healthy' : 'Almost full'}`);
      $('[data-k="health"]').classList.toggle('off', !healthy);
      const io = S.history.diskR.map((r, i) => r + (S.history.diskW[i] || 0));
      set('io', S.latest?.disk ? `${fmtRate(S.latest.disk.read)} read · ${fmtRate(S.latest.disk.write)} write` : 'not available on this OS');
      drawChart(chart('io'), [{ values: io.slice(-90), fill: 'var(--line)', width: 1.4 }], { min: 0, padTop: 0.08, padBottom: 0.02 });
      const ics = { System: 'server', Data: 'folder', Backups: 'archive' };
      setHTML('locs', st.volumes.map((v) => `
        <div class="trow" title="${esc(v.path)}">${icon(ics[v.label] || 'storage')}<span>${esc(v.label)}</span>
          <div class="bar"><i style="width:${v.total ? (v.used / v.total) * 100 : 0}%"></i></div>
          <span class="muted size" style="text-align:right">${fmtGB(v.used)} GB / ${fmtGB(v.total)} GB</span>${icon('chev', 'chev')}</div>`).join(''));
    },
  },

  // ========================================================= NETWORK ==
  network: {
    title: 'Network',
    subtitle: 'Configure and monitor your network.',
    render: () => `
      <div class="row split-net">
        <div class="card" style="display:flex;gap:22px;align-items:center">${icon('globe').replace('<svg', '<svg style="width:40px;height:40px;flex:none"')}
          <div><div style="font-size:16px" data-k="connWord">—</div><div class="muted small" data-k="connType"></div><div style="margin-top:4px" data-k="connSpeed"></div></div></div>
        <div class="card" style="display:flex;gap:22px;align-items:center">${icon('wifi').replace('<svg', '<svg style="width:36px;height:36px;flex:none"')}
          <div style="flex:1"><div>Wi-Fi</div><div class="muted small" data-k="wifiWord"></div></div>
          <label class="switch" title="Managed by the operating system"><input type="checkbox" disabled data-k="wifiSw" aria-label="Wi-Fi"><span></span></label></div>
        <div class="card"><div style="font-size:16px">Local IP</div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px">
            <div style="font-size:22px;font-weight:500" data-k="ip">—</div>
            <button class="icon-btn" data-action="copy-ip" aria-label="Copy IP">${icon('copy')}</button></div></div>
      </div>
      <div class="row split-wide">
        <div class="card">
          <div class="card-head"><div class="card-title" style="font-size:15px">Network Activity</div><span class="muted small">Last 2 min</span></div>
          <div class="net-activity"><svg class="chart-lg" data-chart="net"></svg>
            <div class="legend">
              <div class="item"><span class="dot"></span><div>Download<div class="v" data-k="rx">—</div></div></div>
              <div class="item"><span class="dot blue"></span><div>Upload<div class="v" data-k="tx">—</div></div></div>
            </div></div>
        </div>
        <div class="card"><div class="card-title" style="font-size:15px;margin-bottom:16px">Network Tools</div>
          <div class="actions">
            <button class="action" data-action="speed">${icon('gauge')}Speed Test${icon('chev', 'chev')}</button>
            <button class="action" data-action="ping">${icon('globe')}Ping${icon('chev', 'chev')}</button>
            <button class="action" data-action="trace">${icon('route')}Traceroute${icon('chev', 'chev')}</button>
          </div></div>
      </div>
      <div class="card"><div class="card-head"><div class="card-title" style="font-size:15px">${icon('monitor')}Devices on your network</div><span class="muted small" data-k="devCount"></span></div>
        <div data-k="devices"></div></div>`,
    update() {
      const n = S.snap.network, p = n.primary, m = S.latest;
      set('connWord', p ? 'Connected' : 'Offline');
      set('connType', p ? `${p.type} · ${p.name}` : 'No active interface');
      set('connSpeed', p ? fmtLink(p.speedMbps) || 'Link speed unknown' : '');
      set('wifiWord', n.wifiActive ? 'Active' : 'Disabled');
      $('[data-k="wifiSw"]').checked = !!n.wifiActive;
      set('ip', p?.ip || '—');
      set('rx', fmtRate(m?.net?.rx));
      set('tx', fmtRate(m?.net?.tx));
      drawChart(chart('net'), [
        { values: S.history.netRx.slice(-120), color: 'var(--green)', fill: 'var(--green)' },
        { values: S.history.netTx.slice(-120), color: 'var(--blue)', width: 1.2 },
      ], { min: 0, padTop: 0.08, padBottom: 0.02 });
      setHTML('devices', devicesHTML(50));
      set('devCount', `${(S.snap.devices || []).length} online`);
    },
  },

  // ======================================================== SERVICES ==
  services: {
    title: 'Services',
    subtitle: "Manage SORKA's core services.",
    render: () => `<div class="card services-list" data-k="svc"></div>`,
    mount() {
      $('[data-k="svc"]').addEventListener('change', async (e) => {
        const cb = e.target.closest('input[data-svc]');
        if (!cb) return;
        cb.disabled = true;
        try {
          const { services } = await api('api/services', { id: cb.dataset.svc, enabled: cb.checked });
          S.snap.services = services;
          toast(`${services[cb.dataset.svc].name} ${cb.checked ? 'started' : 'stopped'}`);
        } catch (err) {
          cb.checked = !cb.checked;
          toast(err.message);
        }
        refresh(true);
      });
    },
    update() {
      const html = Object.entries(S.snap.services).map(([id, s]) => `
        <div class="trow">${icon(s.icon)}
          <div><div>${esc(s.name)}</div><div class="desc">${esc(s.desc)}</div></div>
          <span class="state-tag ${s.enabled ? '' : 'off'}"><span class="dot"></span>${s.enabled ? 'Running' : 'Stopped'}</span>
          ${['search', 'sync', 'ai'].includes(id) ? `<a href="#/${id}" aria-label="Open ${esc(s.name)}" class="chev-link">${icon('arrow', 'chev')}</a>` : icon('arrow', 'chev')}
          <label class="switch" title="${s.locked ? 'Required — always on' : ''}"><input type="checkbox" data-svc="${id}" ${s.enabled ? 'checked' : ''} ${s.locked ? 'disabled' : ''} aria-label="${esc(s.name)}"><span></span></label>
        </div>`).join('');
      setHTML('svc', html);
    },
  },

  // ======================================================== SETTINGS ==
  settings: {
    title: 'Settings',
    subtitle: 'Customize your NODE experience.',
    render: () => {
      const s = S.snap.settings;
      const zones = (Intl.supportedValuesOf?.('timeZone') || [s.timezone]);
      if (!zones.includes(s.timezone)) zones.unshift(s.timezone);
      const langs = ['English', 'Français', 'Deutsch', 'Español', 'Italiano'];
      const tabs = [['general', 'General', 'settings'], ['security', 'Security', 'shield'], ['appearance', 'Appearance', 'palette'], ['power', 'Power', 'power'], ['advanced', 'Advanced', 'sliders']];
      const panels = {
        general: `
          <div class="card-title" style="font-size:15px;margin-bottom:10px">General Settings</div>
          <form id="settings-form">
            <div class="form-row"><label for="f-name">Device Name</label><input class="input" id="f-name" name="deviceName" value="${esc(s.deviceName)}" maxlength="40"></div>
            <div class="form-row"><label for="f-tz">Timezone</label><select class="input" id="f-tz" name="timezone">${zones.map((z) => `<option ${z === s.timezone ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select></div>
            <div class="form-row"><label for="f-lang">Language</label><select class="input" id="f-lang" name="language">${langs.map((l) => `<option ${l === s.language ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          </form>`,
        security: `
          <div class="card-title" style="font-size:15px;margin-bottom:14px">Security</div>
          <dl class="kv"><dt>Dashboard address</dt><dd>${esc(location.origin)}</dd>
          <dt>Exposure</dt><dd>${/^(localhost|127\.)/.test(location.hostname) ? 'This machine only' : 'Reachable on your network'}</dd>
          <dt>AI data</dt><dd>Stays on this node (local runtime)</dd></dl>
          <p class="muted small" style="margin-top:16px">${EMBEDDED
            ? 'To reach SORKA from your phone, right-click the SORKA icon in the taskbar tray and turn on <b>Allow other devices on my network</b>.'
            : 'Start the server with <code>HOST=0.0.0.0</code> to reach it from other devices.'} There is no login, so only do that on a network you trust.</p>`,
        appearance: `
          <div class="card-title" style="font-size:15px;margin-bottom:10px">Appearance</div>
          <div class="form-row"><span>Light theme</span><label class="switch"><input type="checkbox" id="f-theme" ${document.documentElement.dataset.theme === 'light' ? 'checked' : ''} aria-label="Light theme"><span></span></label></div>`,
        power: `
          <div class="card-title" style="font-size:15px;margin-bottom:14px">Power</div>
          <dl class="kv"><dt>System uptime</dt><dd data-k="pUp">—</dd><dt>Load average (1/5/15 min)</dt><dd data-k="pLoad">—</dd><dt>CPU</dt><dd>${esc(S.latest?.cpu?.model || '—')} · ${S.latest?.cpu?.cores || '—'} cores</dd></dl>`,
        advanced: `
          <div class="card-title" style="font-size:15px;margin-bottom:14px">Advanced</div>
          <dl class="kv"><dt>Hostname</dt><dd>${esc(S.snap.hostname)}</dd><dt>Platform</dt><dd>${esc(S.snap.platform)} (${esc(S.snap.arch)})</dd>
          <dt>AI runtime</dt><dd>${S.snap.ai.runtime ? 'Ollama connected' : 'Not detected'}</dd><dt>Data source</dt><dd>${S.demo ? 'Demo (simulated)' : 'Live from this node'}</dd></dl>`,
      };
      return `
      <div class="row split-settings">
        <div class="card logo-panel">${icon('logo')}<div class="brand-word">SORKA</div></div>
        <div class="card"><div class="tabs">${tabs.map(([id, l, ic]) => `<button data-tab="${id}" class="${S.settingsTab === id ? 'active' : ''}">${icon(ic)}${l}</button>`).join('')}</div></div>
        <div class="card">${panels[S.settingsTab]}</div>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title" style="font-size:15px">About</div>
          ${S.settingsTab === 'general' ? '<button class="btn sm" id="save-settings">Save Changes</button>' : ''}</div>
        <dl class="kv"><dt>Model</dt><dd>SORKA NODE · ${esc(S.snap.hostname)}</dd><dt>Version</dt><dd>v${esc(S.snap.version)}</dd>
        <dt>Running since</dt><dd>${fmtDate(S.snap.startedAt, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</dd></dl>
      </div>`;
    },
    mount() {
      $$('[data-tab]').forEach((b) => b.addEventListener('click', () => { S.settingsTab = b.dataset.tab; render(); }));
      $('#f-theme')?.addEventListener('change', (e) => setTheme(e.target.checked ? 'light' : 'dark'));
      $('#save-settings')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const body = Object.fromEntries(new FormData($('#settings-form')));
        btn.disabled = true;
        try {
          const { settings } = await api('api/settings', body);
          S.snap.settings = settings;
          toast('Settings saved');
          updateChrome();
        } catch (err) { toast(err.message); }
        btn.disabled = false;
      });
    },
    update() {
      if (S.latest) {
        set('pUp', fmtUptime(S.latest.uptime));
        set('pLoad', S.latest.load.map((l) => l.toFixed(2)).join(' · '));
      }
    },
  },

  // ========================================================= UPDATES ==
  updates: {
    title: 'Updates',
    subtitle: 'Keep your NODE up to date.',
    render: () => `
      <div class="row split-ai">
        <div class="card uptodate">
          <div class="check-ring">${icon('check')}</div>
          <div style="font-size:18px;font-weight:500">Your system is up to date.</div>
          <div class="small">Version v${esc(S.snap.version)}</div>
          <div class="muted small" data-k="lastChecked"></div>
          <button class="btn sm" style="margin-top:14px" data-action="check-updates">Check for Updates</button>
        </div>
        <div class="card">
          <div class="card-title" style="font-size:16px;margin-bottom:12px">Update History</div>
          <div class="list">
            ${[['v2.0.0 – Rewritten in Rust: a much smaller, lighter app, and Windows network/disk stats', 'Dec 16, 2026'], ['v1.0.0 – Live dashboards: real metrics, local AI, network tools', 'Dec 16, 2026'], ['v0.9.0 – Improved AI runtime', 'Dec 10, 2026'], ['v0.8.0 – Better mobile support', 'Dec 1, 2026']]
              .map(([t, d]) => `<div class="list-row"><span class="dot"></span><span class="grow">${t}</span><span class="when">${d}</span></div>`).join('')}
          </div>
        </div>
      </div>
      <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:20px">
        <div><div>Automatic Updates</div><div class="muted small" style="margin-top:4px">Automatically install important updates.</div></div>
        <label class="switch"><input type="checkbox" id="auto-upd" ${S.snap.settings.autoUpdates ? 'checked' : ''} aria-label="Automatic updates"><span></span></label>
      </div>`,
    mount() {
      $('#auto-upd').addEventListener('change', async (e) => {
        try {
          const { settings } = await api('api/settings', { autoUpdates: e.target.checked });
          S.snap.settings = settings;
          toast(`Automatic updates ${settings.autoUpdates ? 'on' : 'off'}`);
        } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
      });
    },
    update() {
      const lc = S.snap.updates?.lastChecked;
      set('lastChecked', lc ? `Last checked: ${ago(lc)}, ${fmtDate(lc, { hour: '2-digit', minute: '2-digit', hour12: false })}` : 'Not checked yet');
    },
  },
};

// ----------------------------------------------------- search + sync ----
async function apiGet(path) {
  if (S.demo) return Demo.get(path);
  const res = await fetch(path, { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.login) showLogin();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const KIND_ICON = { image: 'image', audio: 'music', video: 'video', document: 'file', code: 'code', archive: 'archive', other: 'file' };
function kindOf(name) {
  const ext = (name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  if (/^\.(jpe?g|png|gif|webp|heic|svg|bmp|tiff)$/.test(ext)) return 'image';
  if (/^\.(mp3|flac|wav|m4a|ogg|aac|opus)$/.test(ext)) return 'audio';
  if (/^\.(mp4|mkv|mov|avi|webm)$/.test(ext)) return 'video';
  if (/^\.(zip|tar|gz|7z|rar|bz2|xz)$/.test(ext)) return 'archive';
  if (/^\.(js|ts|tsx|jsx|py|rb|go|rs|java|c|h|cpp|cs|php|sh|sql|json|ya?ml|toml|html|css)$/.test(ext)) return 'code';
  if (/^\.(pdf|docx?|odt|rtf|txt|md|xlsx?|csv|pptx?|pages|key)$/.test(ext)) return 'document';
  return 'other';
}

// Escape first, then wrap matches — never build HTML from unescaped text.
function highlight(text, q) {
  const words = (String(q).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length > 1);
  if (!words.length) return esc(text);
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'giu');
  return String(text).split(re).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('');
}

function serviceOff(id, what) {
  const s = S.snap.services[id];
  return `<div class="card off-card">${icon(s.icon)}
    <div style="font-size:18px;font-weight:500">${esc(s.name)} is stopped</div>
    <div class="muted">${what}</div>
    <button class="btn primary" data-start="${id}">Start ${esc(s.name)}</button></div>`;
}

const searchUI = { q: '', type: '', timer: null, seq: 0, last: null };

async function runSearch() {
  const box = $('#results');
  if (!box) return;
  const q = searchUI.q.trim();
  const st = S.snap.search;
  if (!q) {
    searchUI.last = null;
    $('#s-meta').textContent = '';
    box.innerHTML = `<div class="empty">Type to search ${(st.files || 0).toLocaleString()} files by name and by the text inside documents and code. Nothing leaves this node.</div>`;
    return;
  }
  const seq = ++searchUI.seq;
  try {
    const r = await apiGet(`api/search?q=${encodeURIComponent(q)}${searchUI.type ? `&type=${searchUI.type}` : ''}`);
    if (seq !== searchUI.seq) return; // a newer query is in flight
    searchUI.last = r;
    $('#s-meta').textContent = `${r.total.toLocaleString()} result${r.total === 1 ? '' : 's'} · ${r.ms} ms`;
    box.innerHTML = r.results.length ? r.results.map((x) => `
      <button class="result" data-open-root="${esc(x.root)}" data-open-path="${esc(x.path)}">
        ${icon(KIND_ICON[x.kind] || 'file')}
        <div class="r-main"><div class="r-name">${highlight(x.name, q)}</div>
          <div class="r-path">${esc(x.root)} / ${esc(x.path)} · ${fmtBytes(x.size)} · ${fmtDate(x.mtime, { month: 'short', day: 'numeric', year: 'numeric' })}</div>
          ${x.snippet ? `<div class="r-snip">${highlight(x.snippet, q)}</div>` : ''}</div>
      </button>`).join('')
      : `<div class="empty">No files match “${esc(q)}”${searchUI.type ? ' with this filter' : ''}.</div>`;
  } catch (err) {
    if (seq === searchUI.seq) box.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

const syncUI = { path: '', entries: [], loading: false };

async function loadFiles() {
  const box = $('#files');
  if (!box) return;
  try {
    const r = await apiGet(`api/sync/list?path=${encodeURIComponent(syncUI.path)}`);
    syncUI.entries = r.entries;
    syncUI.path = r.path;
  } catch (err) {
    if (syncUI.path) { syncUI.path = ''; return loadFiles(); }
    box.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    return;
  }
  const parts = syncUI.path ? syncUI.path.split('/') : [];
  $('#crumbs').innerHTML = [`<button data-cd="">SORKA</button>`]
    .concat(parts.map((p, i) => `<span>/</span><button data-cd="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`)).join('');
  const join = (n) => (syncUI.path ? `${syncUI.path}/${n}` : n);
  box.innerHTML = syncUI.entries.length ? syncUI.entries.map((e) => {
    const rel = join(e.name);
    return `<div class="frow">
      ${icon(e.type === 'dir' ? 'folder' : KIND_ICON[kindOf(e.name)] || 'file')}
      ${e.type === 'dir'
        ? `<button class="fname" data-cd="${esc(rel)}">${esc(e.name)}</button>`
        : `<a class="fname" href="api/sync/file?path=${encodeURIComponent(rel)}&inline=1" target="_blank" rel="noopener">${esc(e.name)}</a>`}
      <span class="muted fsize">${e.type === 'dir' ? '—' : fmtBytes(e.size)}</span>
      <span class="muted fdate">${fmtDate(e.mtime, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</span>
      <span class="factions">
        ${e.type === 'dir' ? '' : `<a class="icon-btn" href="api/sync/file?path=${encodeURIComponent(rel)}" download aria-label="Download ${esc(e.name)}" title="Download">${icon('download')}</a>`}
        <button class="icon-btn" data-rename="${esc(rel)}" aria-label="Rename ${esc(e.name)}" title="Rename">${icon('edit')}</button>
        <button class="icon-btn" data-del="${esc(rel)}" aria-label="Delete ${esc(e.name)}" title="Move to trash">${icon('trash')}</button>
      </span></div>`;
  }).join('') : `<div class="empty">${syncUI.path ? 'This folder is empty.' : 'Your SORKA folder is empty.'} Drop files here or press Upload — they'll be available on every device.</div>`;
}

function uploadFiles(files) {
  if (S.demo) return toast('Uploading needs a live SORKA NODE server');
  const list = $('#uploads');
  const jobs = [...files].map((file) => new Promise((resolve) => {
    const row = document.createElement('div');
    row.className = 'upl';
    row.innerHTML = `<span class="grow">${esc(file.name)}</span><div class="bar"><i style="width:0"></i></div><span class="muted pct">0%</span>`;
    list.appendChild(row);
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `api/sync/file?dir=${encodeURIComponent(syncUI.path)}&name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('X-Sorka-Request', '1');
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const p = Math.round((e.loaded / e.total) * 100);
      $('i', row).style.width = `${p}%`;
      $('.pct', row).textContent = `${p}%`;
    };
    xhr.onloadend = () => {
      const ok = xhr.status >= 200 && xhr.status < 300;
      if (!ok) {
        let msg = 'failed';
        try { msg = JSON.parse(xhr.responseText).error; } catch { /* keep default */ }
        $('.pct', row).textContent = msg;
        row.classList.add('bad');
        setTimeout(() => row.remove(), 6000);
      } else {
        $('.pct', row).textContent = 'Synced';
        setTimeout(() => row.remove(), 1500);
      }
      resolve(ok);
    };
    xhr.send(file);
  }));
  Promise.all(jobs).then((r) => {
    const n = r.filter(Boolean).length;
    if (n) toast(`${n} file${n > 1 ? 's' : ''} synced`);
    loadFiles();
  });
}

async function openTrash() {
  const body = openModal('Sync Trash', '<div id="trash-list" class="empty">Loading…</div>');
  const draw = async () => {
    const { items } = await apiGet('api/sync/trash');
    $('#trash-list', body).className = '';
    $('#trash-list', body).innerHTML = items.length ? `
      <div class="list">${items.map((t) => `
        <div class="list-row">${icon(t.type === 'dir' ? 'folder' : 'file').replace('<svg', '<svg style="width:20px;height:20px;flex:none"')}
          <span class="grow">${esc(t.path)}</span><span class="when">${ago(t.deletedAt)}</span>
          <button class="btn sm" data-restore="${esc(t.id)}">Restore</button></div>`).join('')}</div>
      <div style="margin-top:18px;text-align:right"><button class="btn sm" id="empty-trash">Empty trash</button></div>`
      : '<div class="empty">Trash is empty.</div>';
    $('#empty-trash', body)?.addEventListener('click', async () => {
      if (!confirm('Permanently delete everything in the trash?')) return;
      await api('api/sync/trash/empty');
      toast('Trash emptied');
      draw();
    });
  };
  body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-restore]');
    if (!b) return;
    b.disabled = true;
    try { const r = await api('api/sync/restore', { id: b.dataset.restore }); toast(`Restored ${r.path}`); } catch (err) { toast(err.message); }
    draw();
    loadFiles();
  });
  draw().catch((err) => { $('#trash-list', body).textContent = err.message; });
}

Object.assign(VIEWS, {
  // ========================================================== SEARCH ==
  search: {
    title: 'Search',
    subtitle: 'Private search across your own files.',
    render: () => {
      VIEWS.search.on = S.snap.search.enabled && S.snap.services.search.enabled;
      if (!VIEWS.search.on) return serviceOff('search', 'Turn it on to index your files and search them from any device.');
      const kinds = [['', 'All'], ['document', 'Documents'], ['code', 'Code'], ['image', 'Images'], ['audio', 'Audio'], ['video', 'Video']];
      return `
      <div class="card">
        <form class="ask" id="search-form" style="margin-top:0" role="search">
          ${icon('search').replace('<svg', '<svg style="width:22px;height:22px;flex:none;color:var(--muted)"')}
          <input id="q" placeholder="Search your files…" value="${esc(searchUI.q)}" autocomplete="off" aria-label="Search your files">
          <kbd>/</kbd>
        </form>
        <div class="chips" id="kinds">${kinds.map(([k, l]) => `<button class="btn sm ${searchUI.type === k ? 'on' : ''}" data-kind="${k}">${l}</button>`).join('')}</div>
      </div>
      <div class="row split-wide">
        <div class="card"><div class="card-head"><div class="card-title" style="font-size:15px">Results</div><span class="muted small" id="s-meta"></span></div><div id="results"></div></div>
        <div class="card">
          <div class="card-head"><div class="card-title" style="font-size:15px">Index</div><span class="state-tag" data-k="idxState"></span></div>
          <div class="trio" style="grid-template-columns:1fr 1fr;row-gap:18px">
            <div><div class="v" data-k="idxFiles">—</div><div class="k">Files</div></div>
            <div><div class="v" data-k="idxText">—</div><div class="k">Full-text</div></div>
            <div><div class="v" data-k="idxTerms">—</div><div class="k">Words</div></div>
            <div><div class="v" data-k="idxTime">—</div><div class="k">Last build</div></div>
          </div>
          <div class="muted small" style="margin:20px 0 8px">Folders</div>
          <div data-k="idxRoots"></div>
          <button class="btn sm" style="margin-top:16px" id="reindex">${icon('updates')}Rebuild index</button>
        </div>
      </div>`;
    },
    mount() {
      if (!VIEWS.search.on) return;
      const input = $('#q');
      input.addEventListener('input', () => {
        searchUI.q = input.value;
        clearTimeout(searchUI.timer);
        searchUI.timer = setTimeout(runSearch, 120);
      });
      $('#search-form').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
      $('#kinds').addEventListener('click', (e) => {
        const b = e.target.closest('[data-kind]');
        if (!b) return;
        searchUI.type = b.dataset.kind;
        $$('[data-kind]').forEach((x) => x.classList.toggle('on', x === b));
        runSearch();
      });
      $('#results').addEventListener('click', (e) => {
        const r = e.target.closest('[data-open-path]');
        if (!r) return;
        if (S.demo) return toast('Opening files needs a live SORKA NODE server');
        openExternal(`api/search/file?root=${encodeURIComponent(r.dataset.openRoot)}&path=${encodeURIComponent(r.dataset.openPath)}&inline=1`);
      });
      $('#reindex').addEventListener('click', async () => {
        try { await api('api/search/reindex'); toast('Rebuilding index…'); } catch (err) { toast(err.message); }
      });
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      runSearch();
    },
    update() {
      const st = S.snap.search;
      if ((st.enabled && S.snap.services.search.enabled) !== VIEWS.search.on) return render();
      if (!VIEWS.search.on) return;
      setHTML('idxState', st.indexing ? '<span class="dot live"></span>Indexing…' : '<span class="dot"></span>Up to date');
      set('idxFiles', (st.files || 0).toLocaleString());
      set('idxText', (st.textFiles || 0).toLocaleString());
      set('idxTerms', (st.terms || 0).toLocaleString());
      set('idxTime', st.lastIndexed ? ago(st.lastIndexed) : '—');
      setHTML('idxRoots', st.roots.map((r) => `<div class="list-row" style="padding:5px 0">${icon('folder').replace('<svg', '<svg style="width:18px;height:18px;flex:none;color:var(--muted)"')}<span>${esc(r.label)}</span><span class="grow muted small" title="${esc(r.path)}">${esc(r.path)}</span></div>`).join(''));
      if (st.truncated) set('idxTime', 'Limit reached');
      if (!searchUI.q && $('#results')) {
        const empty = $('#results .empty');
        if (empty) empty.textContent = `Type to search ${(st.files || 0).toLocaleString()} files by name and by the text inside documents and code. Nothing leaves this node.`;
      }
    },
  },

  // ============================================================ SYNC ==
  sync: {
    title: 'Sync',
    subtitle: 'One folder, on every device.',
    render: () => {
      VIEWS.sync.on = S.snap.sync.enabled && S.snap.services.sync.enabled;
      if (!VIEWS.sync.on) return serviceOff('sync', 'Turn it on to share your SORKA folder with every device on your network.');
      return `
      <div class="row cols-4">
        <div class="card mini">${icon('folder')}<div class="k">Folder</div><div class="v sm ell" data-k="root"></div><div class="muted small">Open this page on any device to reach it</div></div>
        <div class="card mini">${icon('db')}<div class="k">Contents</div><div class="v" data-k="count">—</div><div class="muted small" data-k="countSub"></div></div>
        <div class="card mini">${icon('backup')}<div class="k">Backup mirror</div><div class="v sm" data-k="mirror">—</div>
          <div class="muted small ell" data-k="mirrorSub"></div><div class="mini-foot"><button class="btn sm" id="mirror-now">Back up now</button></div></div>
        <div class="card mini">${icon('trash')}<div class="k">Trash</div><div class="v" data-k="trash">—</div>
          <div class="muted small">Deleted files wait here until you empty it</div><div class="mini-foot"><button class="btn sm" id="open-trash">Open trash</button></div></div>
      </div>
      <div class="card dropzone" id="dropzone">
        <div class="card-head">
          <nav class="crumbs" id="crumbs" aria-label="Folder"></nav>
          <div style="display:flex;gap:10px">
            <button class="btn sm" id="new-folder">${icon('folder')}New folder</button>
            <label class="btn sm primary" tabindex="0">${icon('upload')}Upload<input type="file" multiple id="up-input" hidden></label>
          </div>
        </div>
        <div id="uploads"></div>
        <div class="frow fhead"><span></span><span>Name</span><span class="fsize">Size</span><span class="fdate">Modified</span><span></span></div>
        <div id="files"><div class="empty">Loading…</div></div>
        <div class="drop-hint">${icon('upload')}Drop to sync into ${'SORKA'}</div>
      </div>`;
    },
    mount() {
      if (!VIEWS.sync.on) return;
      const dz = $('#dropzone');
      dz.addEventListener('click', async (e) => {
        const cd = e.target.closest('[data-cd]');
        if (cd) { syncUI.path = cd.dataset.cd; return loadFiles(); }
        const rn = e.target.closest('[data-rename]');
        if (rn) {
          const old = rn.dataset.rename.split('/').pop();
          const name = prompt('Rename to', old);
          if (!name || name === old) return;
          try { await api('api/sync/rename', { path: rn.dataset.rename, name }); loadFiles(); } catch (err) { toast(err.message); }
          return;
        }
        const del = e.target.closest('[data-del]');
        if (del) {
          try {
            const { trashed } = await api('api/sync/delete', { path: del.dataset.del });
            toast(`Moved ${del.dataset.del.split('/').pop()} to trash`, { label: 'Undo', fn: async () => { await api('api/sync/restore', { id: trashed }); loadFiles(); } });
            loadFiles();
          } catch (err) { toast(err.message); }
        }
      });
      $('#up-input').addEventListener('change', (e) => { uploadFiles(e.target.files); e.target.value = ''; });
      $('label[tabindex]', dz).addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#up-input').click(); } });
      $('#new-folder').addEventListener('click', async () => {
        const name = prompt('Folder name', 'New folder');
        if (!name) return;
        try { await api('api/sync/mkdir', { dir: syncUI.path, name }); loadFiles(); } catch (err) { toast(err.message); }
      });
      $('#open-trash').addEventListener('click', openTrash);
      $('#mirror-now').addEventListener('click', async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        try { const r = await api('api/sync/mirror'); toast(r.error ? `Backup failed: ${r.error}` : `Backup done — ${r.copied} file${r.copied === 1 ? '' : 's'} copied`); } catch (err) { toast(err.message); }
        b.disabled = false;
      });
      let depth = 0;
      dz.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { depth++; dz.classList.add('drag'); } });
      dz.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; dz.classList.remove('drag'); } });
      dz.addEventListener('dragover', (e) => e.preventDefault());
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        depth = 0;
        dz.classList.remove('drag');
        const files = [...(e.dataTransfer?.files || [])].filter((f) => f.size || f.type);
        if (files.length) uploadFiles(files);
      });
      loadFiles();
    },
    update() {
      const st = S.snap.sync;
      if ((st.enabled && S.snap.services.sync.enabled) !== VIEWS.sync.on) return render();
      if (!VIEWS.sync.on) return;
      set('root', st.root);
      $('[data-k="root"]').title = st.root;
      set('count', `${(st.files || 0).toLocaleString()} files`);
      set('countSub', `${st.folders || 0} folder${st.folders === 1 ? '' : 's'} · ${fmtBytes(st.bytes || 0)}`);
      const m = st.mirror;
      if (!st.backupDir) { set('mirror', 'Not set up'); set('mirrorSub', 'Set SORKA_BACKUP_DIR'); $('#mirror-now').hidden = true; }
      else {
        set('mirror', m.running ? 'Backing up…' : m.error ? 'Failed' : m.lastRun ? `Done ${ago(m.lastRun)}` : 'Waiting');
        set('mirrorSub', m.error ? m.error : m.lastRun ? `${m.files} files on ${st.backupDir}` : st.backupDir);
        $('[data-k="mirrorSub"]').title = st.backupDir;
      }
      set('trash', `${st.trash || 0} item${st.trash === 1 ? '' : 's'}`);
    },
  },
});

// ------------------------------------------------------------ SORKA ID ----
const ID_COLORS = ['#4ade80', '#60a5fa', '#f472b6', '#fbbf24', '#a78bfa', '#f87171'];
const idUI = { data: null, mode: null }; // mode: null | 'profile' | 'password'

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

function avatarHTML(name, color, cls = '') {
  const ini = initials(name);
  return ini
    ? `<span class="id-avatar ${cls}" style="--c:${ID_COLORS[color % 6] || ID_COLORS[0]}">${esc(ini)}</span>`
    : `<span class="id-avatar empty ${cls}">${icon('user')}</span>`;
}

function updateAvatar() {
  const id = S.snap?.identity;
  const btn = $('#avatar-btn');
  if (!btn || !id) return;
  const html = avatarHTML(id.name, id.color);
  if (btn.dataset.html !== html) { btn.innerHTML = html; btn.dataset.html = html; }
  btn.setAttribute('aria-label', `SORKA ID${id.name ? ` — ${id.name}` : ''}`);
}

function closeIdPopup() {
  $('#id-pop')?.remove();
  idUI.mode = null;
  $('#avatar-btn')?.setAttribute('aria-expanded', 'false');
}

async function openIdPopup() {
  if ($('#id-pop')) return closeIdPopup();
  const pop = document.createElement('div');
  pop.id = 'id-pop';
  pop.className = 'id-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'SORKA ID');
  pop.innerHTML = '<div class="empty">Loading…</div>';
  document.body.appendChild(pop);
  $('#avatar-btn').setAttribute('aria-expanded', 'true');
  pop.addEventListener('click', onIdClick);
  pop.addEventListener('submit', onIdSubmit);
  await loadId();
}

async function loadId() {
  try {
    idUI.data = await apiGet('api/id');
  } catch (err) {
    const pop = $('#id-pop');
    if (pop) pop.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    return;
  }
  drawId();
}

function drawId() {
  const pop = $('#id-pop');
  const d = idUI.data;
  if (!pop || !d) return;
  const you = d.you || {};
  const dev = S.snap.settings.deviceName;
  const sessions = d.sessions || [];
  const profileForm = idUI.mode === 'profile' ? `
    <form class="id-form" data-form="profile">
      <label class="small muted" for="id-name">Your name</label>
      <input class="input" id="id-name" name="name" maxlength="40" value="${esc(d.name)}" placeholder="e.g. Sorka" autocomplete="name">
      <div class="small muted">Colour</div>
      <div class="swatches">${ID_COLORS.map((c, i) => `<button type="button" class="swatch ${i === d.color ? 'on' : ''}" style="--c:${c}" data-color="${i}" aria-label="Colour ${i + 1}"></button>`).join('')}</div>
      <div class="id-actions"><button type="button" class="btn sm" data-id="cancel">Cancel</button><button class="btn sm primary">Save</button></div>
    </form>` : '';
  const pwForm = idUI.mode === 'password' ? `
    <form class="id-form" data-form="password">
      ${d.passwordSet && !you.local ? '<input class="input" type="password" name="current" placeholder="Current password" autocomplete="current-password" required>' : ''}
      <input class="input" type="password" name="new" placeholder="New password (8+ characters)" minlength="8" autocomplete="new-password" required>
      <input class="input" type="password" name="confirm" placeholder="Repeat new password" minlength="8" autocomplete="new-password" required>
      <div class="id-err small" hidden></div>
      <div class="id-actions"><button type="button" class="btn sm" data-id="cancel">Cancel</button><button class="btn sm primary">${d.passwordSet ? 'Change password' : 'Set password'}</button></div>
    </form>` : '';
  pop.innerHTML = `
    <div class="id-head">
      ${avatarHTML(d.name, d.color, 'big')}
      <div class="id-who">
        <div class="id-name">${d.name ? esc(d.name) : '<span class="muted">Add your name</span>'}</div>
        <div class="muted small">Owner of ${esc(dev)}</div>
      </div>
      <button class="icon-btn" data-id="edit" aria-label="Edit profile" title="Edit profile">${icon('edit')}</button>
    </div>
    ${profileForm}
    <div class="id-code">
      <div><div class="muted small">SORKA ID</div><code>${esc(d.nodeId)}</code></div>
      <button class="icon-btn" data-id="copy" aria-label="Copy SORKA ID" title="Copy">${icon('copy')}</button>
    </div>
    <div class="id-sec">
      <div class="id-sec-title">${icon('shield')}Sign-in</div>
      <div class="id-line">
        <span class="state-tag ${d.passwordSet ? '' : 'off'}"><span class="dot"></span>${d.passwordSet ? 'Password on' : 'No password'}</span>
        ${idUI.mode === 'password' ? '' : `<button class="btn sm" data-id="password">${d.passwordSet ? 'Change' : 'Set password'}</button>`}
      </div>
      <p class="muted small">${d.passwordSet
        ? 'Phones and other computers must sign in. This computer never needs to.'
        : 'Anyone on your network can open SORKA when network access is on. Set a password to require sign-in.'}</p>
      ${pwForm}
      ${d.passwordSet && you.local && idUI.mode !== 'password' ? '<button class="link small" data-id="remove-pw">Remove password</button>' : ''}
    </div>
    <div class="id-sec">
      <div class="id-sec-title">${icon('monitor')}Signed-in devices</div>
      ${sessions.length ? sessions.map((s) => `
        <div class="id-dev">
          ${icon(/iPhone|Android phone/.test(s.device) ? 'phone' : /iPad|tablet/.test(s.device) ? 'tablet' : 'laptop')}
          <div class="grow"><div>${esc(s.device)}${s.current ? ' <span class="pill">This device</span>' : ''}</div>
            <div class="muted small">${esc(s.ip)} · active ${ago(s.lastSeen)}</div></div>
          <button class="btn sm" data-revoke="${esc(s.id)}">Sign out</button>
        </div>`).join('')
        : `<div class="muted small">${d.passwordSet ? 'No other devices are signed in.' : 'Devices appear here once a password is set and they sign in.'}</div>`}
    </div>
    <div class="id-foot muted small">
      ${you.signedIn ? '<button class="btn sm" data-id="logout">Sign out of this device</button>' : you.local ? `${icon('check')}You're on the SORKA NODE computer` : ''}
    </div>`;
  pop.querySelector('#id-name')?.focus();
}

async function onIdClick(e) {
  const b = e.target.closest('[data-id], [data-revoke], [data-color]');
  if (!b) return;
  const d = idUI.data;
  if (b.dataset.color != null) {
    $$('.swatch', $('#id-pop')).forEach((s) => s.classList.toggle('on', s === b));
    return;
  }
  if (b.dataset.revoke) {
    try { await api('api/id/sessions/revoke', { id: b.dataset.revoke }); toast('Device signed out'); } catch (err) { toast(err.message); }
    return loadId();
  }
  switch (b.dataset.id) {
    case 'edit': idUI.mode = idUI.mode === 'profile' ? null : 'profile'; return drawId();
    case 'password': idUI.mode = 'password'; drawId(); return $('#id-pop input')?.focus();
    case 'cancel': idUI.mode = null; return drawId();
    case 'copy':
      try { await navigator.clipboard.writeText(d.nodeId); toast('SORKA ID copied'); } catch { toast(d.nodeId); }
      return;
    case 'remove-pw':
      if (!confirm('Remove the password? Every device will be able to open SORKA without signing in.')) return;
      try { await api('api/id/password', { new: '' }); toast('Password removed'); } catch (err) { toast(err.message); }
      return loadId();
    case 'logout':
      await api('api/id/logout').catch(() => {});
      location.reload();
  }
}

async function onIdSubmit(e) {
  e.preventDefault();
  const form = e.target;
  const f = Object.fromEntries(new FormData(form));
  const btn = form.querySelector('.primary');
  btn.disabled = true;
  try {
    if (form.dataset.form === 'profile') {
      const color = Number($('.swatch.on', form)?.dataset.color ?? idUI.data.color);
      const { identity } = await api('api/id/profile', { name: f.name, color });
      S.snap.identity = identity;
      updateAvatar();
      toast('Profile saved');
    } else {
      const err = $('.id-err', form);
      if (f.new !== f.confirm) {
        err.textContent = "The two new passwords don't match.";
        err.hidden = false;
        btn.disabled = false;
        return;
      }
      const { identity } = await api('api/id/password', { current: f.current || '', new: f.new });
      S.snap.identity = identity;
      toast(idUI.data.passwordSet ? 'Password changed — other devices were signed out' : 'Password set — other devices now need to sign in');
    }
    idUI.mode = null;
    await loadId();
  } catch (err) {
    const box = $('.id-err', form);
    if (box) { box.textContent = err.message; box.hidden = false; } else toast(err.message);
    btn.disabled = false;
  }
}

// Sign-in screen for phones/other computers when a password is set.
async function showLogin() {
  if ($('#login')) return;
  let st = {};
  try { st = await (await fetch('api/id/status', { cache: 'no-store' })).json(); } catch { /* offline */ }
  const el = document.createElement('div');
  el.id = 'login';
  el.className = 'login';
  el.innerHTML = `
    <form class="login-card">
      ${icon('logo', 'login-logo')}
      ${st.name ? avatarHTML(st.name, st.color || 0, 'big') : ''}
      <h2>Sign in to ${esc(st.deviceName || 'SORKA NODE')}</h2>
      <p class="muted">Enter the SORKA ID password${st.name ? ` of ${esc(st.name)}` : ''}.</p>
      <input class="input" type="password" name="password" placeholder="Password" autocomplete="current-password" required autofocus aria-label="Password">
      <div class="id-err small" hidden></div>
      <button class="btn primary">Sign in</button>
    </form>`;
  document.body.appendChild(el);
  $('input', el).focus();
  $('form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button', el);
    const err = $('.id-err', el);
    btn.disabled = true;
    try {
      const res = await fetch('api/id/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sorka-Request': '1' },
        body: JSON.stringify({ password: $('input', el).value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Sign-in failed');
      location.reload();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      btn.disabled = false;
      $('input', el).select();
    }
  });
}

// ------------------------------------------------------------ actions ----
function openModal(title, html) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal').hidden = false;
  return $('#modal-body');
}
function closeModal() { $('#modal').hidden = true; }

function renderChat() {
  const box = $('#chat-box');
  if (!box) return;
  box.innerHTML = S.chat.length
    ? S.chat.map((m) => `<div class="msg ${m.role === 'user' ? 'user' : 'bot'} ${m.err ? 'err' : ''} ${m.typing ? 'typing' : ''}">${esc(m.content)}</div>`).join('')
    : '<div class="empty">Ask anything. Answers come from the model running on this node — nothing leaves your network.</div>';
  box.scrollTop = box.scrollHeight;
}

async function sendChat(text) {
  S.chat.push({ role: 'user', content: text });
  const pending = { role: 'assistant', content: 'Thinking…', typing: true };
  S.chat.push(pending);
  renderChat();
  try {
    const history = S.chat.filter((m) => !m.typing && !m.err).map(({ role, content }) => ({ role, content }));
    const { reply, model } = await api('api/ai/chat', { messages: history, model: S.model });
    Object.assign(pending, { content: reply || '(empty reply)', typing: false, model });
  } catch (err) {
    Object.assign(pending, { content: err.message, typing: false, err: true });
  }
  renderChat();
}

function openChat(initial) {
  const model = S.model || S.snap.ai.running?.[0]?.name || S.snap.ai.models[0]?.name;
  const body = openModal(`AI Assistant${model ? ` · ${model}` : ''}`, `
    <div class="chat" id="chat-box"></div>
    <form class="ask" id="chat-form" style="margin-top:14px">
      <input id="chat-input" placeholder="Ask anything..." autocomplete="off" aria-label="Message">
      <button class="send" aria-label="Send">${icon('send')}</button>
    </form>`);
  renderChat();
  const input = $('#chat-input', body);
  $('#chat-form', body).addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    sendChat(q);
  });
  if (initial) sendChat(initial);
  input.focus();
}

function toolModal(kind) {
  const label = kind === 'ping' ? 'Ping' : 'Traceroute';
  const body = openModal(label, `
    <form class="ask" id="tool-form" style="margin:0 0 14px">
      <input id="tool-host" value="1.1.1.1" aria-label="Host" spellcheck="false">
      <button class="btn sm primary">Run</button>
    </form>
    <pre class="out" id="tool-out">Enter a host name or IP address.</pre>`);
  $('#tool-form', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = $('#tool-out', body);
    out.textContent = `Running ${label.toLowerCase()}…`;
    try {
      const r = await api(`api/tools/${kind === 'ping' ? 'ping' : 'traceroute'}`, { host: $('#tool-host', body).value.trim() });
      out.textContent = r.output || '(no output)';
    } catch (err) { out.textContent = err.message; }
  });
}

async function speedTest() {
  const body = openModal('Speed Test', `
    <p class="muted small" style="margin-top:0">Measures the link between this device and your NODE.</p>
    <div class="speed-grid">
      <div class="card"><div class="muted small">Download</div><div class="v" id="sp-down">—</div></div>
      <div class="card"><div class="muted small">Upload</div><div class="v" id="sp-up">—</div></div>
    </div>
    <button class="btn primary" id="sp-run">Start</button>`);
  $('#sp-run', body).addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (S.demo) return toast('Speed test needs a live SORKA NODE server');
    btn.disabled = true;
    const mbps = (bytes, ms) => `${((bytes * 8) / (ms / 1000) / 1e6).toFixed(0)} Mb/s`;
    try {
      $('#sp-down').textContent = 'Testing…';
      let t0 = performance.now();
      const buf = await (await fetch('api/speedtest', { cache: 'no-store' })).arrayBuffer();
      $('#sp-down').textContent = mbps(buf.byteLength, performance.now() - t0);
      $('#sp-up').textContent = 'Testing…';
      const payload = new Uint8Array(8 * 1024 * 1024);
      t0 = performance.now();
      await fetch('api/speedtest', { method: 'POST', body: payload, headers: { 'X-Sorka-Request': '1' } });
      $('#sp-up').textContent = mbps(payload.byteLength, performance.now() - t0);
    } catch (err) { toast(`Speed test failed: ${err.message}`); }
    btn.disabled = false;
    btn.textContent = 'Run again';
  });
}

const ACTIONS = {
  chat: () => openChat(),
  logs: () => openModal('Activity Log', `<div class="list">${activityHTML(50)}</div>`),
  models: () => openModal('Manage Models', `
    <p class="muted" style="margin-top:0">SORKA AI runs models through <b>Ollama</b> on this node${S.snap.ai.runtime ? ' (connected)' : ' (not detected)'}.</p>
    <pre class="out">ollama pull llama3.1:8b     # download a model
ollama list                 # installed models
ollama rm qwen2.5:7b        # remove a model</pre>
    <p class="muted small">New models show up here within 15 seconds. Click a model in the list to make it the assistant's default.</p>`),
  'check-updates': async (btn) => {
    btn.disabled = true;
    try {
      const r = await api('api/updates/check');
      S.snap.updates = { lastChecked: Date.now() };
      toast(`You're on the latest version (v${r.version})`);
    } catch (err) { toast(err.message); }
    btn.disabled = false;
    refresh(true);
  },
  files: () => openModal('Manage Files', `<div class="locations">${S.snap.storage.volumes.map((v) => `
    <div class="trow" style="grid-template-columns:26px 1fr auto">${icon('folder')}<div>${esc(v.label)}<div class="muted small">${esc(v.path)}</div></div><span class="muted small">${fmtBytes(v.total - v.used)} free</span></div>`).join('')}</div>`),
  backup: () => openModal('Configure Backup', `
    <p class="muted" style="margin-top:0">Choose which disks SORKA tracks by starting the server with <code>SORKA_VOLUMES</code>:</p>
    <pre class="out">SORKA_VOLUMES="System:/,Data:/srv/data,Backups:/mnt/backup" node server.js</pre>
    <p class="muted small">By default SORKA shows the system disk, your home folder (if it's a separate disk) and /mnt/backup if it exists.</p>`),
  optimize: () => {
    const st = S.snap.storage;
    toast(st.percent < 80 ? `Nothing to optimize — ${fmtBytes(st.total - st.used)} free` : `${Math.round(st.percent)}% used — consider clearing old backups`);
  },
  'copy-ip': async () => {
    const ip = S.snap.network.primary?.ip;
    if (!ip) return;
    try { await navigator.clipboard.writeText(ip); toast(`Copied ${ip}`); } catch { toast(ip); }
  },
  speed: speedTest,
  ping: () => toolModal('ping'),
  trace: () => toolModal('trace'),
};

// ------------------------------------------------------------- routing ----
function currentRoute() {
  const id = location.hash.replace(/^#\/?/, '');
  return VIEWS[id] ? id : 'dashboard';
}

function render() {
  if (!S.snap) return;
  S.view = currentRoute();
  const v = VIEWS[S.view];
  $('#page-title').textContent = v.title;
  $('#page-subtitle').textContent = v.subtitle;
  document.title = `${v.title} · SORKA NODE`;
  $$('[data-nav]').forEach((a) => {
    const on = a.dataset.nav === S.view;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  $('#view').innerHTML = v.render();
  v.mount?.();
  refresh(true);
}

let lastFull = 0;
function refresh(force) {
  if (!S.snap) return;
  updateChrome();
  // views refresh every metrics tick; cheap list re-renders are diffed in setHTML
  if (force || Date.now() - lastFull > 900) {
    lastFull = Date.now();
    VIEWS[S.view].update?.();
  }
}

function setTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('sorka-theme', t);
  $('#theme-btn').innerHTML = icon(t === 'light' ? 'moon' : 'sun');
}

// --------------------------------------------------------------- boot ----
buildNav();
setTheme(localStorage.getItem('sorka-theme') || 'dark');
$('#theme-btn').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));
window.addEventListener('hashchange', render);
document.addEventListener('click', (e) => {
  if (EMBEDDED && !navigator.userAgent.includes('Electron')) {
    const link = e.target.closest('a[target="_blank"], a[download]');
    if (link) {
      e.preventDefault();
      return openExternal(link.href);
    }
  }
  if (e.target.closest('[data-close]')) return closeModal();
  if (e.target.closest('#avatar-btn')) return openIdPopup();
  // composedPath() still lists the pop-up even if the click redrew its contents
  if ($('#id-pop') && !e.composedPath().some((n) => n.id === 'id-pop')) closeIdPopup();
  const st = e.target.closest('[data-start]');
  if (st) {
    st.disabled = true;
    api('api/services', { id: st.dataset.start, enabled: true })
      .then(({ services }) => { S.snap.services = services; toast(`${services[st.dataset.start].name} started`); setTimeout(render, 400); })
      .catch((err) => { st.disabled = false; toast(err.message); });
    return;
  }
  const a = e.target.closest('[data-action]');
  if (a && ACTIONS[a.dataset.action]) ACTIONS[a.dataset.action](a);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
  if (e.key === 'Escape' && $('#id-pop')) closeIdPopup();
  if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && $('#modal').hidden) {
    e.preventDefault();
    if (S.view === 'search') $('#q')?.focus(); else location.hash = '#/search';
  }
});
setInterval(updateChrome, 15000);
connect();
