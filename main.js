'use strict';

const { app, BrowserWindow, ipcMain, Menu, dialog, protocol, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// Size only — position is never restored, the window always opens centered.
const DEFAULT_STATE = { width: 1280, height: 800 };

const IMAGE_EXTS = new Set(['.jpg','.jpeg','.png','.gif','.webp','.bmp','.svg','.avif']);
// Only containers Chromium decodes — .mkv/.avi (no demuxer) and .ogv (Theora was
// removed in Chrome 123) would otherwise list as tiles that can never play.
const VIDEO_EXTS = new Set(['.mp4','.m4v','.mov','.webm']);
const MEDIA_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS]);
const folderWatchers = new Map(); // path → { watcher, timer, sender }

// Per-folder config (manual image order + future settings) lives inside the
// folder itself so it travels with it. Hidden and non-media, so it never shows
// up in listMediaDir's results.
const GALLERY_FILE = '.img-tile-viewer.json';

// List a directory's media files (images + videos) and subfolders. Files carry
// mtime so the renderer can version URLs (`?v=<mtime>`) and detect same-name swaps.
function listMediaDir(dirPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = entries
    .filter(e => e.isFile() && MEDIA_EXTS.has(path.extname(e.name).toLowerCase()))
    .map(e => {
      const full = path.join(dirPath, e.name);
      let mtime = 0;
      try { mtime = fs.statSync(full).mtimeMs; } catch { /* keep 0 */ }
      return { path: full, mtime };
    });
  const dirs = entries
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => {
      const full = path.join(dirPath, e.name);
      let mtime = 0, birthtime = 0;
      try { const st = fs.statSync(full); mtime = st.mtimeMs; birthtime = st.birthtimeMs; } catch { /* keep 0 */ }
      return { name: e.name, path: full, mtime, birthtime };
    });
  return { files, dirs };
}

function stateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function sidebarStateFile() {
  return path.join(app.getPath('userData'), 'folder-sidebar.json');
}

function loadWindowState() {
  try {
    return { ...DEFAULT_STATE, ...JSON.parse(fs.readFileSync(stateFile(), 'utf8')) };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function saveWindowState(win) {
  if (win.isMaximized() || win.isFullScreen()) return;
  const { width, height } = win.getBounds();
  fs.writeFileSync(stateFile(), JSON.stringify({ width, height }));
}

function createWindow() {
  const state = loadWindowState();

  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    center: true,
    frame: false,
    backgroundColor: '#0e0e0e',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    minWidth: 400,
    minHeight: 300,
  });

  Menu.setApplicationMenu(null);
  win.loadFile('index.html');

  const sendMaximized = () => win.webContents.send('window:maximized', win.isMaximized());
  const sendFullscreen = () => win.webContents.send('window:fullscreened', win.isFullScreen());

  win.on('maximize', sendMaximized);
  win.on('unmaximize', sendMaximized);
  win.on('enter-full-screen', sendFullscreen);
  win.on('leave-full-screen', sendFullscreen);
  win.on('resize', () => saveWindowState(win));
  win.on('move', () => saveWindowState(win));

  return win;
}

// Resolve the window a renderer IPC message came from (each window is independent).
function senderWindow(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

// IPC handlers are registered once at module scope — registering them per-window
// would throw on duplicate `ipcMain.handle` and double-fire the `ipcMain.on` calls.
function registerIpc() {
  ipcMain.on('window:minimize', (e) => senderWindow(e)?.minimize());
  ipcMain.on('window:maximize', (e) => {
    const win = senderWindow(e);
    if (win) win.isMaximized() ? win.unmaximize() : win.maximize();
  });
  ipcMain.on('window:close', (e) => senderWindow(e)?.close());
  ipcMain.on('window:fullscreen', (e) => {
    const win = senderWindow(e);
    if (win) win.setFullScreen(!win.isFullScreen());
  });
  ipcMain.on('window:new', () => createWindow());

  ipcMain.handle('folder:pick-root', async (e) => {
    const result = await dialog.showOpenDialog(senderWindow(e), {
      properties: ['openDirectory'],
      title: 'Select a folder root',
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const folderPath = result.filePaths[0];
    return { path: folderPath, name: path.basename(folderPath) };
  });

  ipcMain.handle('folder:list-dir', (_event, dirPath) => {
    try {
      return listMediaDir(dirPath);
    } catch {
      return null;
    }
  });

  ipcMain.handle('folder:load-state', () => {
    try {
      return JSON.parse(fs.readFileSync(sidebarStateFile(), 'utf8'));
    } catch {
      return null;
    }
  });

  ipcMain.handle('folder:save-state', (_event, state) => {
    try {
      fs.writeFileSync(sidebarStateFile(), JSON.stringify(state));
    } catch { /* best-effort */ }
  });

  ipcMain.handle('folder:watch', (event, dirPath) => {
    if (folderWatchers.has(dirPath)) return;
    const entry = { watcher: null, timer: null, sender: event.sender };
    entry.watcher = fs.watch(dirPath, { persistent: false }, () => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        if (entry.sender.isDestroyed()) { folderWatchers.delete(dirPath); return; }
        try {
          const { files, dirs } = listMediaDir(dirPath);
          entry.sender.send('folder:changed', { path: dirPath, files, dirs });
        } catch {
          entry.sender.send('folder:changed', { path: dirPath, files: null, dirs: null });
        }
      }, 200);
    });
    entry.watcher.on('error', () => folderWatchers.delete(dirPath));
    folderWatchers.set(dirPath, entry);
  });

  ipcMain.handle('folder:load-gallery', (_event, dirPath) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dirPath, GALLERY_FILE), 'utf8'));
    } catch {
      return null;
    }
  });

  // Merge the patch into any existing config so future keys survive. A null
  // `order` in the patch deletes the key (that's how the renderer resets order).
  ipcMain.handle('folder:save-gallery', (_event, dirPath, patch) => {
    const file = path.join(dirPath, GALLERY_FILE);
    let config = {};
    try { config = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* new file */ }
    config = { version: 1, ...config, ...patch };
    if (patch && patch.order === null) delete config.order;
    try { fs.writeFileSync(file, JSON.stringify(config)); } catch { /* best-effort */ }
  });

  ipcMain.handle('folder:open-in-explorer', async (_event, dirPath) => {
    try {
      if (!fs.statSync(dirPath).isDirectory()) return false;
      const err = await shell.openPath(dirPath); // returns '' on success, message on failure
      return err === '';
    } catch { return false; }
  });

  // Move a media file to the OS trash (Recycle Bin on Windows). Validated here
  // so a mis-wired renderer call can't bin something arbitrary.
  ipcMain.handle('file:trash', async (_event, filePath) => {
    try {
      if (!fs.statSync(filePath).isFile()) return false;
      if (!MEDIA_EXTS.has(path.extname(filePath).toLowerCase())) return false;
      await shell.trashItem(filePath);
      return true;
    } catch { return false; }
  });

  // Move a folder and its contents to the OS trash. The renderer unwatches the
  // folder first — fs.watch holds a directory handle.
  ipcMain.handle('folder:trash', async (_event, dirPath) => {
    try {
      if (!fs.statSync(dirPath).isDirectory()) return false;
      await shell.trashItem(dirPath);
      return true;
    } catch { return false; }
  });

  ipcMain.handle('folder:unwatch', (_event, dirPath) => {
    const entry = folderWatchers.get(dirPath);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.watcher.close();
    folderWatchers.delete(dirPath);
  });

  // Read a file's raw bytes for the renderer. Sidebar images are referenced by
  // the custom `local-file://` scheme, which the renderer can't `fetch()` (not a
  // privileged fetch scheme, and cross-origin from the `file://` page), so byte
  // access for prompt-metadata extraction goes through this handler instead.
  ipcMain.handle('folder:read-file', async (_event, filePath) => {
    const buf = await fs.promises.readFile(filePath);
    // Tightly-sliced ArrayBuffer so the renderer gets exactly this file's bytes.
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });
}

app.whenReady().then(() => {
  // Match the running process to the installer-created shortcut so Windows
  // groups them under one taskbar icon and the pin keeps working.
  app.setAppUserModelId('com.wforsyth.img-tile-viewer');

  const IMAGE_MIME = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
    '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml', '.avif': 'image/avif',
  };

  // Images only. Video goes to the renderer as a plain `file://` URL instead —
  // Chromium's media pipeline rejects custom schemes (MEDIA_ERR_SRC_NOT_SUPPORTED)
  // and its built-in file handler already does ranged, seekable reads.
  protocol.handle('local-file', (request) => {
    try {
      // Strip any cache-busting query (`?v=<mtime>`) before resolving the path —
      // the renderer versions URLs by mtime so Chromium re-reads swapped files.
      let urlPath = request.url.slice('local-file://'.length);
      const q = urlPath.indexOf('?');
      if (q !== -1) urlPath = urlPath.slice(0, q);
      const filePath = decodeURIComponent(urlPath);
      const data = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      return new Response(data, {
        headers: { 'Content-Type': IMAGE_MIME[ext] ?? 'application/octet-stream' },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });

  registerIpc();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
