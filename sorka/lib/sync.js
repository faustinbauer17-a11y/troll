// SORKA Sync — a shared folder on the node that every device can reach from the
// dashboard (browse, upload, download, rename, delete-to-trash), with live change
// events for open devices and an optional one-way mirror to a backup disk.
'use strict';

const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');

const TRASH = '.trash';
const PART = '.sorka-part';
const MIRROR_EVERY_MS = 10 * 60 * 1000;

class SyncError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

class SyncService {
  constructor({ root, backupDir, maxUpload, log, onChange }) {
    this.root = path.resolve(root);
    this.backupDir = backupDir ? path.resolve(backupDir) : null;
    this.maxUpload = maxUpload;
    this.log = log || (() => {});
    this.onChange = onChange || (() => {});
    this.enabled = false;
    this.watcher = null;
    this.timer = null;
    this.mirrorPending = null;
    this.changeTimer = null;
    this.changedDirs = new Set();
    this.totals = { files: 0, folders: 0, bytes: 0, trash: 0 };
    this.mirror = { running: false, lastRun: null, copied: 0, bytes: 0, files: 0, error: null };
  }

  // ------------------------------------------------------------ lifecycle --
  setEnabled(on) {
    if (on === this.enabled) return;
    this.enabled = on;
    if (on) {
      fs.mkdirSync(path.join(this.root, TRASH), { recursive: true });
      this.realRoot = fs.realpathSync(this.root);
      try {
        this.watcher = fs.watch(this.root, { recursive: true }, (_e, file) => this.changed(file));
        this.watcher.on('error', () => {});
      } catch {
        this.watcher = null; // no recursive watch on this platform: poll instead
        this.poll = setInterval(() => this.changed(''), 5000);
      }
      if (this.backupDir) this.timer = setInterval(() => this.runMirror(), MIRROR_EVERY_MS);
      this.recount();
      this.scheduleMirror(3000);
    } else {
      this.watcher?.close();
      clearInterval(this.poll);
      clearInterval(this.timer);
      clearTimeout(this.mirrorPending);
      this.watcher = null;
    }
    this.onChange({ status: true });
  }

  changed(file) {
    if (file && (file.includes(PART) || file.startsWith(TRASH))) return;
    const dir = file ? path.dirname(file.split(path.sep).join('/')) : '.';
    this.changedDirs.add(dir === '.' ? '' : dir);
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      const dirs = [...this.changedDirs];
      this.changedDirs.clear();
      this.recount().then(() => this.onChange({ dirs, status: true }));
      this.scheduleMirror(15000);
    }, 300);
  }

  assertOn() {
    if (!this.enabled) throw new SyncError(503, 'SORKA Sync is stopped. Start it in Services.');
  }

  // --------------------------------------------------------------- paths --
  // Resolve a client path inside the sync root; refuses anything that escapes it.
  resolve(rel = '', { mustExist = true } = {}) {
    const clean = String(rel).replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean.split('/').some((p) => p === '..' || p === TRASH || p.endsWith(PART))) throw new SyncError(400, 'Invalid path');
    const abs = path.resolve(this.root, clean);
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) throw new SyncError(400, 'Invalid path');
    // Follow symlinks on the deepest existing ancestor and make sure we're still inside.
    let probe = abs;
    while (!fs.existsSync(probe)) probe = path.dirname(probe);
    const real = fs.realpathSync(probe);
    if (real !== this.realRoot && !real.startsWith(this.realRoot + path.sep)) throw new SyncError(400, 'Invalid path');
    if (mustExist && !fs.existsSync(abs)) throw new SyncError(404, 'Not found');
    return abs;
  }

  relOf(abs) { return path.relative(this.root, abs).split(path.sep).join('/'); }

  static checkName(name) {
    const n = String(name || '').trim();
    if (!n || n.length > 255 || /[\\/\0]/.test(n) || n === '.' || n === '..' || n.startsWith('.') || n.endsWith(PART)) {
      throw new SyncError(400, 'Invalid name');
    }
    return n;
  }

  uniqueName(dir, name) {
    if (!fs.existsSync(path.join(dir, name))) return name;
    const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
    for (let i = 1; ; i++) {
      const n = `${base} (${i})${ext}`;
      if (!fs.existsSync(path.join(dir, n))) return n;
    }
  }

  // ---------------------------------------------------------- operations --
  async list(rel) {
    this.assertOn();
    const abs = this.resolve(rel);
    if (!(await fs.promises.stat(abs)).isDirectory()) throw new SyncError(400, 'Not a folder');
    const entries = [];
    for (const e of await fs.promises.readdir(abs, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      try {
        const st = await fs.promises.stat(path.join(abs, e.name));
        entries.push({ name: e.name, type: st.isDirectory() ? 'dir' : 'file', size: st.isDirectory() ? null : st.size, mtime: st.mtimeMs });
      } catch { /* vanished */ }
    }
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'dir' ? -1 : 1));
    return { path: this.relOf(abs), entries };
  }

  async openFile(rel) {
    this.assertOn();
    const abs = this.resolve(rel);
    const st = await fs.promises.stat(abs);
    if (!st.isFile()) throw new SyncError(400, 'Not a file');
    return { abs, size: st.size, name: path.basename(abs), mtime: st.mtimeMs };
  }

  async upload(req, dirRel, name, { overwrite = false } = {}) {
    this.assertOn();
    const dir = this.resolve(dirRel);
    if (!(await fs.promises.stat(dir)).isDirectory()) throw new SyncError(400, 'Not a folder');
    let fileName = SyncService.checkName(name);
    const declared = Number(req.headers['content-length']);
    if (declared > this.maxUpload) throw new SyncError(413, 'File too large');
    if (!overwrite) fileName = this.uniqueName(dir, fileName);
    const tmp = path.join(dir, `.${fileName}.${Date.now()}${PART}`);
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > this.maxUpload) req.destroy(new SyncError(413, 'File too large'));
    });
    try {
      await pipeline(req, fs.createWriteStream(tmp, { flags: 'wx' }));
      await fs.promises.rename(tmp, path.join(dir, fileName));
    } catch (e) {
      await fs.promises.rm(tmp, { force: true });
      throw e instanceof SyncError ? e : new SyncError(500, `Upload failed: ${e.message}`);
    }
    const rel = this.relOf(path.join(dir, fileName));
    this.log(`Synced: ${rel}`);
    return { path: rel, size };
  }

  async mkdir(dirRel, name) {
    this.assertOn();
    const dir = this.resolve(dirRel);
    const n = this.uniqueName(dir, SyncService.checkName(name));
    await fs.promises.mkdir(path.join(dir, n));
    return { path: this.relOf(path.join(dir, n)) };
  }

  async rename(rel, newName) {
    this.assertOn();
    const abs = this.resolve(rel);
    if (abs === this.root) throw new SyncError(400, 'Cannot rename the root folder');
    const n = SyncService.checkName(newName);
    const dest = path.join(path.dirname(abs), n);
    if (fs.existsSync(dest)) throw new SyncError(409, `"${n}" already exists`);
    await fs.promises.rename(abs, dest);
    return { path: this.relOf(dest) };
  }

  // Deleting moves to .trash so mistakes can be undone from any device.
  async remove(rel) {
    this.assertOn();
    const abs = this.resolve(rel);
    if (abs === this.root) throw new SyncError(400, 'Cannot delete the root folder');
    const id = `${Date.now()}__${Buffer.from(this.relOf(abs)).toString('base64url')}`;
    await fs.promises.rename(abs, path.join(this.root, TRASH, id));
    this.log(`Moved to trash: ${this.relOf(abs)}`);
    this.recount().then(() => this.onChange({ status: true }));
    return { trashed: id };
  }

  async trashList() {
    this.assertOn();
    const dir = path.join(this.root, TRASH);
    const out = [];
    for (const id of await fs.promises.readdir(dir).catch(() => [])) {
      const [ts, enc] = id.split('__');
      if (!enc) continue;
      const st = await fs.promises.stat(path.join(dir, id)).catch(() => null);
      if (!st) continue;
      out.push({ id, path: Buffer.from(enc, 'base64url').toString(), deletedAt: Number(ts), type: st.isDirectory() ? 'dir' : 'file', size: st.isDirectory() ? null : st.size });
    }
    return out.sort((a, b) => b.deletedAt - a.deletedAt);
  }

  async restore(id) {
    this.assertOn();
    if (!/^\d+__[A-Za-z0-9_-]+$/.test(id)) throw new SyncError(400, 'Invalid item');
    const src = path.join(this.root, TRASH, id);
    if (!fs.existsSync(src)) throw new SyncError(404, 'Not in trash');
    const original = Buffer.from(id.split('__')[1], 'base64url').toString();
    const target = this.resolve(original, { mustExist: false });
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const name = this.uniqueName(path.dirname(target), path.basename(target));
    await fs.promises.rename(src, path.join(path.dirname(target), name));
    this.log(`Restored: ${original}`);
    return { path: this.relOf(path.join(path.dirname(target), name)) };
  }

  async emptyTrash() {
    this.assertOn();
    const dir = path.join(this.root, TRASH);
    await fs.promises.rm(dir, { recursive: true, force: true });
    await fs.promises.mkdir(dir, { recursive: true });
    this.log('Sync trash emptied');
    this.recount().then(() => this.onChange({ status: true }));
  }

  // -------------------------------------------------------------- totals --
  async recount() {
    const t = { files: 0, folders: 0, bytes: 0, trash: 0 };
    const walk = async (dir, depth) => {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) { t.folders++; if (depth < 64) await walk(abs, depth + 1); }
        else if (e.isFile()) { t.files++; t.bytes += (await fs.promises.stat(abs).catch(() => ({ size: 0 }))).size; }
      }
    };
    await walk(this.root, 0);
    t.trash = (await fs.promises.readdir(path.join(this.root, TRASH)).catch(() => [])).length;
    this.totals = t;
  }

  // -------------------------------------------------------------- mirror --
  scheduleMirror(ms) {
    if (!this.backupDir || !this.enabled) return;
    clearTimeout(this.mirrorPending);
    this.mirrorPending = setTimeout(() => this.runMirror(), ms);
  }

  // One-way copy of new/changed files to the backup disk. Deletions are not
  // mirrored, so a file removed by mistake is still on the backup.
  async runMirror() {
    if (!this.backupDir || !this.enabled) return { skipped: true };
    if (this.mirror.running) { this.scheduleMirror(10000); return { skipped: true }; }
    this.mirror.running = true;
    this.onChange({ status: true });
    const dest = path.join(this.backupDir, 'SORKA');
    let copied = 0, bytes = 0, files = 0, error = null;
    const walk = async (src, dst) => {
      const entries = await fs.promises.readdir(src, { withFileTypes: true });
      await fs.promises.mkdir(dst, { recursive: true });
      for (const e of entries) {
        if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
        const s = path.join(src, e.name), d = path.join(dst, e.name);
        if (e.isDirectory()) { await walk(s, d); continue; }
        if (!e.isFile()) continue;
        files++;
        const ss = await fs.promises.stat(s);
        const ds = await fs.promises.stat(d).catch(() => null);
        if (ds && ds.size === ss.size && Math.abs(ds.mtimeMs - ss.mtimeMs) < 1000) continue;
        const tmp = `${d}${PART}`;
        await fs.promises.copyFile(s, tmp);
        await fs.promises.utimes(tmp, ss.atime, ss.mtime);
        await fs.promises.rename(tmp, d);
        copied++; bytes += ss.size;
      }
    };
    try { await walk(this.root, dest); } catch (e) { error = e.message; }
    this.mirror = { running: false, lastRun: Date.now(), copied, bytes, files, error };
    if (error) this.log(`Backup mirror failed: ${error}`);
    else if (copied) this.log(`Backup mirror: copied ${copied} file${copied > 1 ? 's' : ''}`);
    this.onChange({ status: true });
    return this.mirror;
  }

  status() {
    return { enabled: this.enabled, root: this.root, backupDir: this.backupDir, maxUpload: this.maxUpload, ...this.totals, mirror: this.mirror };
  }
}

module.exports = { SyncService, SyncError };
