import {
  app,
  BrowserWindow,
  ipcMain,
  nativeImage,
  Notification,
  powerMonitor,
  session,
  shell,
  type NativeImage,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveAssetPath, resolveUiPath } from './paths';
import { DesktopScreenShareController } from './screen-share';
import { DesktopShortcutManager } from './shortcuts';
import { DesktopConfigStore, normalizeServerUrl } from './store';
import { DesktopTrayController } from './tray';
import type {
  DesktopNotificationPayload,
  DesktopPreferences,
  DesktopServerProbeResult,
  DesktopShortcutConfig,
  DesktopVoiceCommand,
  DesktopVoiceStatePayload,
} from './types';

const isSmokeTest = process.argv.includes('--smoke-test');

if (process.platform === 'win32') {
  app.setAppUserModelId('com.guildly.desktop');
}

const gotSingleInstanceLock = isSmokeTest ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let store: DesktopConfigStore;
let tray: DesktopTrayController;
let shortcuts: DesktopShortcutManager;
let screenShare: DesktopScreenShareController;
let isQuitting = false;
let pendingMaximize = false;
const badgeCache = new Map<string, NativeImage>();

function applyLaunchOnStartup(enabled: boolean): void {
  if (!app.isPackaged) return;
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      enabled,
      ...(process.platform === 'win32' ? { path: process.execPath, args: [] } : {}),
    });
  } catch (err) {
    console.error('[guildly-desktop] Failed to update login item settings:', err);
  }
}

function getEffectiveLaunchOnStartup(fallback: boolean): boolean {
  if (!app.isPackaged) return fallback;
  if (process.platform !== 'win32' && process.platform !== 'darwin') return fallback;
  try {
    const settings = app.getLoginItemSettings(
      process.platform === 'win32' ? { path: process.execPath, args: [] } : undefined,
    );
    return process.platform === 'win32'
      ? settings.executableWillLaunchAtLogin
      : settings.openAtLogin;
  } catch {
    return fallback;
  }
}

function syncLaunchOnStartupOnBoot(): void {
  if (!app.isPackaged || isSmokeTest) return;
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  const saved = store.getPreferences().launchOnStartup;
  if (!saved) return;
  try {
    const current = app.getLoginItemSettings(
      process.platform === 'win32' ? { path: process.execPath, args: [] } : undefined,
    );
    // Re-register if the Run entry is missing or points to an old install path,
    // without overriding a manual disable in Windows Task Manager (StartupApproved).
    if (!current.openAtLogin) {
      applyLaunchOnStartup(true);
    }
  } catch (err) {
    console.error('[guildly-desktop] Failed to sync login item settings on boot:', err);
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (pendingMaximize) {
    pendingMaximize = false;
    mainWindow.maximize();
  }
  mainWindow.show();
  mainWindow.focus();
  mainWindow.flashFrame(false);
}

function getBadgeOverlayIcon(count: number): NativeImage | null {
  if (count <= 0) return null;
  const fileName = count > 9 ? 'badge-9plus.png' : `badge-${count}.png`;
  const cached = badgeCache.get(fileName);
  if (cached) return cached;

  const fullPath = resolveAssetPath(fileName);
  if (!fs.existsSync(fullPath)) return null;
  const img = nativeImage.createFromPath(fullPath);
  if (img.isEmpty()) return null;
  badgeCache.set(fileName, img);
  return img;
}

function updateTaskbarBadge(count: number): void {
  const normalized = Math.max(0, Math.floor(count));
  tray?.updateUnreadCount(normalized);
  if (!mainWindow || mainWindow.isDestroyed() || process.platform !== 'win32') return;
  const overlay = getBadgeOverlayIcon(normalized);
  mainWindow.setOverlayIcon(overlay, normalized > 0 ? `${normalized} unread notifications` : '');
}

function sendVoiceCommand(cmd: DesktopVoiceCommand): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('guildly:voice:command', cmd);
}

function loadConnectScreen(
  params?: { error?: string; failedUrl?: string },
  targetWin: BrowserWindow | null = mainWindow,
): void {
  if (!targetWin || targetWin.isDestroyed()) return;
  const connectPath = resolveUiPath('connect.html');
  const fileUrl = pathToFileURL(connectPath);
  if (params?.error) {
    fileUrl.searchParams.set('error', params.error);
  }
  if (params?.failedUrl) {
    fileUrl.searchParams.set('failedUrl', params.failedUrl);
  }
  void targetWin.loadURL(fileUrl.toString());
}

async function probeGuildlyServer(rawUrl: string): Promise<DesktopServerProbeResult> {
  const normalized = normalizeServerUrl(rawUrl);
  if (!normalized) {
    return {
      ok: false,
      url: rawUrl.trim(),
      error: 'Enter a valid http:// or https:// server address.',
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${normalized}/api/instance`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return {
        ok: false,
        url: normalized,
        error: `Server returned HTTP ${res.status} (${res.statusText || 'Error'}).`,
      };
    }
    const data = (await res.json()) as { guildName?: unknown; needsSetup?: unknown };
    if (typeof data?.guildName !== 'string' && typeof data?.needsSetup !== 'boolean') {
      return {
        ok: false,
        url: normalized,
        error: 'The endpoint did not respond with a valid Guildly instance manifest.',
      };
    }

    return {
      ok: true,
      url: normalized,
      guildName: typeof data.guildName === 'string' ? data.guildName : 'Guildly Server',
      needsSetup: Boolean(data.needsSetup),
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Connection timed out after 8 seconds.'
        : err instanceof Error
          ? err.message
          : 'Unable to reach Guildly server.';
    return {
      ok: false,
      url: normalized,
      error: msg,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function isOriginAllowedForPermissions(requestOrigin: string): boolean {
  if (!requestOrigin) return false;
  if (requestOrigin.startsWith('file://')) return true;
  const activeUrl = store.getPreferences().activeServerUrl;
  if (!activeUrl) return false;
  try {
    return new URL(requestOrigin).origin === new URL(activeUrl).origin;
  } catch {
    return false;
  }
}

function setupPermissions(): void {
  const allowedPermissions = new Set([
    'media',
    'mediaKeySystem',
    'display-capture',
    'speaker-selection',
    'notifications',
    'clipboard-sanitized-write',
    'clipboard-read',
    'fullscreen',
    'pointerLock',
  ]);

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    callback(allowedPermissions.has(permission) && isOriginAllowedForPermissions(url));
  });

  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    return allowedPermissions.has(permission) && isOriginAllowedForPermissions(requestingOrigin);
  });
}

function saveWindowBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (pendingMaximize && !mainWindow.isVisible()) return;
  const isMaximized = mainWindow.isMaximized();
  const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
  store.setWindowBounds({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    isMaximized,
  });
}

function createMainWindow(): BrowserWindow {
  const bounds = store.getWindowBounds();
  const prefs = store.getPreferences();
  const icoPath = resolveAssetPath('icon.ico');
  const pngPath = resolveAssetPath('icon.png');
  const iconPath =
    process.platform === 'win32' && fs.existsSync(icoPath)
      ? icoPath
      : fs.existsSync(pngPath)
        ? pngPath
        : undefined;
  const preloadPath = path.join(__dirname, 'preload.js');

  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 960,
    minHeight: 600,
    frame: false,
    show: false,
    alwaysOnTop: prefs.alwaysOnTop,
    backgroundColor: '#070b12',
    icon: iconPath,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      additionalArguments: [`--guildly-app-version=${app.getVersion()}`],
    },
  });

  mainWindow = win;
  pendingMaximize = Boolean(bounds.isMaximized && !isSmokeTest);

  win.once('ready-to-show', () => {
    if (isSmokeTest) return;
    if (!store.getPreferences().startMinimized) {
      if (pendingMaximize) {
        pendingMaximize = false;
        win.maximize();
      }
      win.show();
    }
  });

  win.on('maximize', () => {
    win.webContents.send('guildly:window:maximized-changed', true);
    saveWindowBounds();
  });
  win.on('unmaximize', () => {
    win.webContents.send('guildly:window:maximized-changed', false);
    saveWindowBounds();
  });
  win.on('resized', () => saveWindowBounds());
  win.on('moved', () => saveWindowBounds());
  win.on('focus', () => win.flashFrame(false));

  win.on('close', (e) => {
    saveWindowBounds();
    if (!isQuitting && !isSmokeTest && store.getPreferences().closeToTray) {
      e.preventDefault();
      win.hide();
    } else {
      screenShare?.cancelAll();
    }
  });

  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      screenShare?.cancelAll();
    }
  });

  // Keep same-origin navigation inside Guildly; open external HTTP links in default Windows browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      const active = store.getPreferences().activeServerUrl;
      try {
        if (active && new URL(url).origin === new URL(active).origin) {
          return { action: 'allow' };
        }
      } catch {
        // fallback to external browser
      }
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (validatedURL.startsWith('file://')) return;
    loadConnectScreen({
      error: `Failed to connect to ${validatedURL}: ${errorDescription} (${errorCode})`,
      failedUrl: validatedURL,
    });
  });

  if (isSmokeTest) {
    win.webContents.once('did-finish-load', () => {
      console.log('[guildly-desktop] Smoke test passed: connect UI loaded, tray & shortcuts initialized.');
      isQuitting = true;
      shortcuts.dispose();
      tray.destroy();
      app.exit(0);
    });
    setTimeout(() => {
      console.error('[guildly-desktop] Smoke test timed out.');
      app.exit(1);
    }, 10000);
  }

  if (prefs.activeServerUrl && !isSmokeTest) {
    void win.loadURL(prefs.activeServerUrl);
  } else {
    loadConnectScreen(undefined, win);
  }

  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle('guildly:window:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('guildly:window:maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });

  ipcMain.handle('guildly:window:close', () => {
    mainWindow?.close();
  });

  ipcMain.handle('guildly:window:is-maximized', () => {
    return mainWindow ? mainWindow.isMaximized() : false;
  });

  ipcMain.handle('guildly:prefs:get', () => {
    const prefs = store.getPreferences();
    return {
      ...prefs,
      launchOnStartup: getEffectiveLaunchOnStartup(prefs.launchOnStartup),
    };
  });

  ipcMain.handle('guildly:prefs:update', (_event, patch: Partial<DesktopPreferences>) => {
    const updated = store.updatePreferences(patch);
    if (typeof patch.launchOnStartup === 'boolean') {
      applyLaunchOnStartup(updated.launchOnStartup);
    }
    if (typeof patch.alwaysOnTop === 'boolean' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(updated.alwaysOnTop);
    }
    if (patch.shortcuts) {
      shortcuts.applyConfig(updated.shortcuts);
    }
    return {
      ...updated,
      launchOnStartup: getEffectiveLaunchOnStartup(updated.launchOnStartup),
    };
  });

  ipcMain.handle('guildly:server:probe', async (_event, rawUrl: string) => {
    return probeGuildlyServer(rawUrl);
  });

  ipcMain.handle('guildly:server:connect', async (_event, rawUrl: string, serverName?: string) => {
    const normalized = normalizeServerUrl(rawUrl);
    if (!normalized) {
      return { ok: false, error: 'Please enter a valid server URL.' };
    }
    const probe = await probeGuildlyServer(normalized);
    if (!probe.ok) {
      return { ok: false, error: probe.error ?? 'Server is unreachable.' };
    }

    store.recordServerConnection(probe.url, serverName || probe.guildName);
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(probe.url);
      showMainWindow();
    }
    return { ok: true };
  });

  ipcMain.handle('guildly:server:switch', () => {
    loadConnectScreen();
    showMainWindow();
  });

  ipcMain.handle('guildly:server:remove-recent', (_event, url: string) => {
    return store.removeRecentServer(url);
  });

  ipcMain.handle('guildly:shortcuts:status', () => {
    return shortcuts.getStatus();
  });

  ipcMain.handle('guildly:shortcuts:set', (_event, patch: Partial<DesktopShortcutConfig>) => {
    const preferences = store.updateShortcuts(patch);
    const status = shortcuts.applyConfig(preferences.shortcuts);
    return { preferences, status };
  });

  ipcMain.handle('guildly:shortcuts:suspend', (_event, suspended: boolean) => {
    shortcuts.setSuspended(Boolean(suspended));
  });

  ipcMain.handle('guildly:idle:get-seconds', () => {
    return powerMonitor.getSystemIdleTime();
  });

  ipcMain.on('guildly:voice:state', (_event, state: DesktopVoiceStatePayload) => {
    tray.updateVoiceState(state);
  });

  ipcMain.on('guildly:badge:set', (_event, count: number) => {
    updateTaskbarBadge(typeof count === 'number' ? count : 0);
  });

  ipcMain.on('guildly:notification:show', (_event, payload: DesktopNotificationPayload) => {
    if (!Notification.isSupported()) return;
    const iconPath = resolveAssetPath('icon.png');
    const notif = new Notification({
      title: payload.title,
      body: payload.body,
      icon: fs.existsSync(iconPath) ? iconPath : undefined,
      silent: payload.silent ?? false,
    });

    notif.on('click', () => {
      showMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('guildly:notification:navigate', {
          channelId: payload.channelId,
          messageId: payload.messageId,
        });
      }
    });

    notif.show();
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
      mainWindow.flashFrame(true);
    }
  });
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    shortcuts?.dispose();
    screenShare?.cancelAll();
    tray?.destroy();
  });

  app.on('window-all-closed', () => {
    if (isQuitting || isSmokeTest || !store?.getPreferences().closeToTray) {
      app.quit();
    }
  });

  void app.whenReady().then(async () => {
    store = new DesktopConfigStore();
    syncLaunchOnStartupOnBoot();
    setupPermissions();

    tray = new DesktopTrayController({
      onShowWindow: () => showMainWindow(),
      onVoiceCommand: (cmd) => sendVoiceCommand(cmd),
      onSwitchServer: () => {
        loadConnectScreen();
        showMainWindow();
      },
      onOpenSettings: () => {
        showMainWindow();
        mainWindow?.webContents.send('guildly:desktop-settings:open');
      },
      onQuit: () => {
        isQuitting = true;
        app.quit();
      },
    });
    tray.init();

    shortcuts = new DesktopShortcutManager((cmd) => sendVoiceCommand(cmd));
    shortcuts.applyConfig(store.getPreferences().shortcuts);

    screenShare = new DesktopScreenShareController(() => mainWindow);
    screenShare.register();

    registerIpcHandlers();

    const sendPowerState = (state: 'active' | 'idle') => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('guildly:power:state', state);
      }
    };
    powerMonitor.on('lock-screen', () => sendPowerState('idle'));
    powerMonitor.on('suspend', () => sendPowerState('idle'));
    powerMonitor.on('unlock-screen', () => sendPowerState('active'));
    powerMonitor.on('resume', () => sendPowerState('active'));

    mainWindow = createMainWindow();
  });
}
