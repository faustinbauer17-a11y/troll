// SORKA NODE desktop app: runs the dashboard server inside the app and shows it
// in its own window, with a tray icon so it can keep running in the background.
'use strict';

const { app, BrowserWindow, Tray, Menu, shell, nativeImage, nativeTheme, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  main();
}

function main() {
  app.setAppUserModelId('com.sorka.node');
  nativeTheme.themeSource = 'dark';

  const userData = app.getPath('userData');
  const prefsFile = path.join(userData, 'app-prefs.json');
  const prefs = { lan: false, trayHintShown: false, ...readJson(prefsFile) };
  const savePrefs = () => fs.writeFileSync(prefsFile, JSON.stringify(prefs, null, 2));

  // App defaults: keep state with the app's data, and use a dedicated sync folder.
  process.env.SORKA_STATE ||= path.join(userData, 'sorka-state.json');
  process.env.SORKA_SYNC_DIR ||= path.join(app.getPath('home'), 'SORKA Sync');

  const iconPath = path.join(__dirname, 'icon.png');
  const trayIconPath = path.join(__dirname, 'tray.png');
  let win = null;
  let tray = null;
  let quitting = false;
  let address = null;
  let sorka = null;

  const startHidden = process.argv.includes('--hidden');
  const url = () => `http://127.0.0.1:${address.port}/`;

  async function startServer() {
    if (sorka.server.listening) {
      await new Promise((resolve) => { sorka.server.closeAllConnections?.(); sorka.server.close(() => resolve()); });
    }
    const host = prefs.lan ? '0.0.0.0' : '127.0.0.1';
    const port = await freePort(host, [8080, 8081, 8082, 8083, 8084, 8085]);
    address = await sorka.listen(port, host);
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1480,
      height: 940,
      minWidth: 900,
      minHeight: 620,
      title: 'SORKA NODE',
      icon: iconPath,
      backgroundColor: '#070707',
      autoHideMenuBar: true,
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    win.removeMenu();
    win.loadURL(url());
    win.once('ready-to-show', () => win.show());

    const own = (u) => u.startsWith(`http://127.0.0.1:${address.port}/`);
    // Files opened from Sync/Search open in their own window; anything else in the browser.
    win.webContents.setWindowOpenHandler(({ url: u }) => {
      if (own(u)) {
        return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: '#070707', icon: iconPath } };
      }
      if (/^https?:/.test(u)) shell.openExternal(u);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, u) => {
      if (!own(u)) { e.preventDefault(); if (/^https?:/.test(u)) shell.openExternal(u); }
    });

    // Closing the window keeps SORKA running in the tray (Sync, Search and phone access stay up).
    win.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      win.hide();
      if (!prefs.trayHintShown && tray) {
        tray.displayBalloon?.({
          title: 'SORKA NODE is still running',
          content: 'It keeps Sync and Search running in the background. Right-click the tray icon to quit.',
          iconType: 'info',
        });
        prefs.trayHintShown = true;
        savePrefs();
      }
    });
  }

  function show() {
    if (!win || win.isDestroyed()) createWindow();
    else {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  }

  function lanAddresses() {
    const out = [];
    for (const addrs of Object.values(require('os').networkInterfaces())) {
      for (const a of addrs) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${address.port}`);
    }
    return out;
  }

  function buildTray() {
    const login = app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
    const lan = prefs.lan ? lanAddresses() : [];
    tray.setToolTip(`SORKA NODE — running on port ${address.port}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open SORKA NODE', click: show },
      { label: 'Open in browser', click: () => shell.openExternal(url()) },
      { label: 'Open Sync folder', click: () => shell.openPath(process.env.SORKA_SYNC_DIR) },
      { type: 'separator' },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        checked: login,
        click: (item) => {
          app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] });
          buildTray();
        },
      },
      {
        label: 'Allow other devices on my network',
        type: 'checkbox',
        checked: prefs.lan,
        click: async (item) => {
          if (item.checked) {
            const { response } = await dialog.showMessageBox({
              type: 'warning',
              buttons: ['Allow', 'Cancel'],
              defaultId: 1,
              cancelId: 1,
              title: 'Allow other devices?',
              message: 'Let phones and computers on your network open SORKA NODE?',
              detail: 'There is no password, so anyone on this network could see your dashboard and your Sync files. Only do this on your home network.',
            });
            if (response !== 0) return buildTray();
          }
          prefs.lan = item.checked;
          savePrefs();
          try {
            await startServer();
            if (win && !win.isDestroyed()) win.loadURL(url());
          } catch (e) {
            dialog.showErrorBox('SORKA NODE', `Could not restart the server: ${e.message}`);
          }
          buildTray();
          if (prefs.lan) {
            const addrs = lanAddresses();
            dialog.showMessageBox({
              type: 'info',
              title: 'SORKA NODE',
              message: 'Open one of these on your phone (same Wi-Fi):',
              detail: addrs.join('\n') || 'No network address found.',
            });
          }
        },
      },
      ...(lan.length ? [{ label: `Phone address: ${lan[0]}`, enabled: false }] : []),
      { type: 'separator' },
      { label: 'Quit SORKA NODE', click: () => { quitting = true; app.quit(); } },
    ]));
  }

  app.on('second-instance', show);
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { /* keep running in the tray */ });

  app.whenReady().then(async () => {
    try {
      sorka = require('../server.js');
      await startServer();
    } catch (e) {
      dialog.showErrorBox('SORKA NODE could not start', e.stack || e.message);
      app.exit(1);
      return;
    }
    tray = new Tray(nativeImage.createFromPath(trayIconPath));
    tray.on('click', show);
    tray.on('double-click', show);
    buildTray();
    if (!startHidden) createWindow();
  });
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

// First port from the list that is free on this host, else any free port.
async function freePort(host, preferred) {
  const tryPort = (port) => new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(null));
    s.listen(port, host, () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  for (const p of preferred) {
    const ok = await tryPort(p);
    if (ok) return ok;
  }
  return tryPort(0);
}
