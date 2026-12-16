// SORKA Search — private, local full-text search over your own folders.
// Indexes file names and the text of text-like files into an in-memory
// inverted index, and keeps it fresh with fs.watch plus a periodic rescan.
'use strict';

const fs = require('fs');
const path = require('path');

const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.rst', '.csv', '.tsv', '.json', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.env.example',
  '.log', '.xml', '.html', '.htm', '.css', '.scss', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte',
  '.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.sh', '.bash', '.zsh',
  '.sql', '.lua', '.r', '.pl', '.tex', '.srt', '.vtt', '.org', '.adoc',
]);
const SKIP_DIRS = new Set(['node_modules', '.git', '.trash', '.cache', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next']);
const MAX_TEXT_BYTES = 1024 * 1024;   // index the text of files up to 1 MB
const MAX_FILES = 100000;
const RESCAN_MS = 5 * 60 * 1000;

const STOP = new Set('the and for are but not you all any can her was one our out his has had how its may new now old see two way who did get let put say she too use that with this from they will have been were what when your which their there than then them into more some such only also just like over very most'.split(' '));

function tokenize(text) {
  const out = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m;
  while ((m = re.exec(text))) {
    const t = m[0].toLowerCase();
    if (t.length < 2 || t.length > 40 || STOP.has(t)) continue;
    out.push(t);
  }
  return out;
}

// Split names like "TaxReturn_2024-final.pdf" into tax, return, 2024, final, pdf.
function nameTokens(name) {
  return tokenize(name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.\-]+/g, ' '));
}

class SearchIndex {
  constructor({ roots, log, onChange }) {
    this.roots = roots;              // [{ label, path }]
    this.log = log || (() => {});
    this.onChange = onChange || (() => {});
    this.docs = new Map();           // id -> { id, root, rel, name, ext, size, mtime, text, terms }
    this.byPath = new Map();         // abs path -> id
    this.postings = new Map();       // term -> Map(id -> weight)
    this.nextId = 1;
    this.enabled = false;
    this.indexing = false;
    this.stats = { files: 0, textFiles: 0, terms: 0, lastIndexed: null, durationMs: 0, truncated: false };
    this.watchers = [];
    this.timer = null;
    this.pending = null;
  }

  setEnabled(on) {
    if (on === this.enabled) return;
    this.enabled = on;
    if (on) {
      this.rebuild();
      this.timer = setInterval(() => this.rebuild(), RESCAN_MS);
      this.watch();
    } else {
      clearInterval(this.timer);
      clearTimeout(this.pending);
      this.watchers.forEach((w) => w.close());
      this.watchers = [];
      this.docs.clear(); this.byPath.clear(); this.postings.clear();
      this.stats = { ...this.stats, files: 0, textFiles: 0, terms: 0 };
    }
    this.onChange();
  }

  watch() {
    for (const r of this.roots) {
      try {
        const w = fs.watch(r.path, { recursive: true }, (_e, file) => {
          if (file && /(^|[\\/])(\.|node_modules)/.test(file)) return;
          this.schedule();
        });
        w.on('error', () => {});
        this.watchers.push(w);
      } catch { /* recursive watch unsupported: periodic rescan covers it */ }
    }
  }

  schedule() {
    clearTimeout(this.pending);
    this.pending = setTimeout(() => this.rebuild(), 1500);
  }

  // Incremental rebuild: only (re)reads files whose size or mtime changed.
  async rebuild() {
    if (!this.enabled) return;
    if (this.indexing) { this.schedule(); return; }
    this.indexing = true;
    const first = !this.stats.lastIndexed;
    this.onChange();
    const t0 = Date.now();
    const seen = new Set();
    let count = 0, truncated = false, changed = 0;

    const walk = async (root, dir) => {
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (!this.enabled) return;
        if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) await walk(root, abs);
          continue;
        }
        if (!e.isFile()) continue;
        if (++count > MAX_FILES) { truncated = true; return; }
        seen.add(abs);
        let st;
        try { st = await fs.promises.stat(abs); } catch { continue; }
        const id = this.byPath.get(abs);
        const old = id && this.docs.get(id);
        if (old && old.size === st.size && old.mtime === st.mtimeMs) continue;
        if (old) this.remove(abs);
        await this.add(root, abs, st);
        changed++;
      }
    };

    for (const r of this.roots) await walk(r, r.path);
    for (const abs of [...this.byPath.keys()]) if (!seen.has(abs)) { this.remove(abs); changed++; }

    this.stats = {
      files: this.docs.size,
      textFiles: [...this.docs.values()].filter((d) => d.text != null).length,
      terms: this.postings.size,
      lastIndexed: Date.now(),
      durationMs: Date.now() - t0,
      truncated,
    };
    this.indexing = false;
    if (first) this.log(`Search index ready — ${this.stats.files} files in ${this.stats.durationMs} ms`);
    this.onChange();
  }

  async add(root, abs, st) {
    const id = this.nextId++;
    const name = path.basename(abs);
    const ext = path.extname(name).toLowerCase();
    let text = null;
    if ((TEXT_EXT.has(ext) || ext === '') && st.size <= MAX_TEXT_BYTES) {
      try {
        const buf = await fs.promises.readFile(abs);
        if (!buf.subarray(0, 4096).includes(0)) text = buf.toString('utf8');
      } catch { /* unreadable */ }
    }
    const weights = new Map();
    for (const t of nameTokens(name)) weights.set(t, (weights.get(t) || 0) + 5);
    for (const t of nameTokens(path.relative(root.path, path.dirname(abs)))) weights.set(t, (weights.get(t) || 0) + 1.5);
    if (text) for (const t of tokenize(text)) weights.set(t, (weights.get(t) || 0) + 1);
    for (const [t, w] of weights) {
      let p = this.postings.get(t);
      if (!p) this.postings.set(t, (p = new Map()));
      p.set(id, w);
    }
    this.docs.set(id, {
      id, root: root.label, rootPath: root.path, abs, rel: path.relative(root.path, abs),
      name, ext, size: st.size, mtime: st.mtimeMs, text, terms: [...weights.keys()],
    });
    this.byPath.set(abs, id);
  }

  remove(abs) {
    const id = this.byPath.get(abs);
    if (!id) return;
    const doc = this.docs.get(id);
    for (const t of doc.terms) {
      const p = this.postings.get(t);
      if (!p) continue;
      p.delete(id);
      if (!p.size) this.postings.delete(t);
    }
    this.docs.delete(id);
    this.byPath.delete(abs);
  }

  // AND query; the last word matches as a prefix so results update as you type.
  search(q, { limit = 30, type } = {}) {
    const t0 = performance.now();
    const words = tokenize(q);
    if (!words.length) return { query: q, total: 0, results: [], ms: 0 };
    const N = this.docs.size || 1;
    let scores = null;
    words.forEach((w, i) => {
      const isLast = i === words.length - 1;
      const termScores = new Map();
      const addTerm = (term, factor) => {
        const p = this.postings.get(term);
        if (!p) return;
        const idf = Math.log(1 + N / p.size);
        for (const [id, wt] of p) termScores.set(id, Math.max(termScores.get(id) || 0, (1 + Math.log(wt)) * idf * factor));
      };
      addTerm(w, 1);
      if (isLast && w.length >= 2) {
        let n = 0;
        for (const term of this.postings.keys()) {
          if (term !== w && term.startsWith(w)) { addTerm(term, 0.7); if (++n > 200) break; }
        }
      }
      if (scores === null) scores = termScores;
      else for (const id of [...scores.keys()]) {
        if (termScores.has(id)) scores.set(id, scores.get(id) + termScores.get(id));
        else scores.delete(id);
      }
    });

    const phrase = q.trim().toLowerCase();
    let ranked = [...scores.entries()].map(([id, s]) => {
      const d = this.docs.get(id);
      if (d.name.toLowerCase().includes(phrase)) s *= 2;
      return [d, s];
    });
    if (type) ranked = ranked.filter(([d]) => fileKind(d.ext) === type);
    ranked.sort((a, b) => b[1] - a[1] || b[0].mtime - a[0].mtime);

    return {
      query: q,
      total: ranked.length,
      ms: +(performance.now() - t0).toFixed(1),
      results: ranked.slice(0, limit).map(([d, s]) => ({
        root: d.root, path: d.rel, name: d.name, kind: fileKind(d.ext), size: d.size, mtime: d.mtime,
        score: +s.toFixed(2), snippet: d.text ? snippet(d.text, words) : null,
      })),
    };
  }

  status() {
    return { enabled: this.enabled, indexing: this.indexing, roots: this.roots, ...this.stats };
  }
}

function fileKind(ext) {
  if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.svg', '.bmp', '.tiff', '.raw'].includes(ext)) return 'image';
  if (['.mp3', '.flac', '.wav', '.m4a', '.ogg', '.aac', '.opus'].includes(ext)) return 'audio';
  if (['.mp4', '.mkv', '.mov', '.avi', '.webm'].includes(ext)) return 'video';
  if (['.pdf', '.doc', '.docx', '.odt', '.rtf', '.pages', '.txt', '.md', '.markdown', '.rst', '.tex', '.org', '.adoc', '.xls', '.xlsx', '.ods', '.csv', '.ppt', '.pptx', '.key'].includes(ext)) return 'document';
  if (TEXT_EXT.has(ext)) return 'code';
  if (['.zip', '.tar', '.gz', '.7z', '.rar', '.bz2', '.xz'].includes(ext)) return 'archive';
  return 'other';
}

function snippet(text, words) {
  const lower = text.toLowerCase();
  let at = -1;
  for (const w of words) { at = lower.indexOf(w); if (at >= 0) break; }
  if (at < 0) return text.slice(0, 160).replace(/\s+/g, ' ').trim();
  const start = Math.max(0, at - 70);
  const s = text.slice(start, start + 200).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + s + (start + 200 < text.length ? '…' : '');
}

module.exports = { SearchIndex, fileKind, tokenize };
