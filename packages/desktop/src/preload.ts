import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  DesktopNotificationNavigation,
  DesktopNotificationPayload,
  DesktopPreferences,
  DesktopScreenAudioChunk,
  DesktopScreenAudioInfo,
  DesktopScreenAudioStopped,
  DesktopScreenPickerRequest,
  DesktopServerProbeResult,
  DesktopShortcutConfig,
  DesktopShortcutStatus,
  DesktopVoiceCommand,
  DesktopVoiceStatePayload,
} from './types';

let clientShellMounted = false;
let fallbackBarEl: HTMLElement | null = null;
let fallbackPickerEl: HTMLElement | null = null;

function subscribeChannel<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

function removeFallbackTitlebar(): void {
  if (fallbackBarEl) {
    fallbackBarEl.remove();
    fallbackBarEl = null;
  }
}

function ensureFallbackTitlebar(): void {
  if (clientShellMounted || fallbackBarEl || window.location.protocol === 'file:' || !document.body) {
    return;
  }

  const bar = document.createElement('div');
  bar.id = 'guildly-desktop-fallback-bar';
  bar.style.cssText =
    'position:fixed;top:0;left:0;right:0;height:32px;z-index:99999;background:rgba(7,11,18,0.95);border-bottom:1px solid rgba(34,211,238,0.22);display:flex;align-items:center;justify-content:space-between;padding:0 10px;font-family:"Segoe UI",system-ui,sans-serif;font-size:11px;color:#e6eef8;-webkit-app-region:drag;user-select:none;';

  const left = document.createElement('div');
  left.style.cssText = 'display:flex;align-items:center;gap:8px;';
  left.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="18" height="18" aria-hidden="true" style="display:block;width:18px;height:18px;flex-shrink:0;"><defs><radialGradient id="fbBgGrad" cx="50%" cy="35%" r="65%"><stop offset="0%" stop-color="#161c2e"/><stop offset="60%" stop-color="#0a0d16"/><stop offset="100%" stop-color="#05070b"/></radialGradient><linearGradient id="fbShieldBorder" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#818cf8"/><stop offset="50%" stop-color="#4f46e5"/><stop offset="100%" stop-color="#06b6d4"/></linearGradient><linearGradient id="fbEmblemGrad" x1="20%" y1="0%" x2="80%" y2="100%"><stop offset="0%" stop-color="#a5b4fc"/><stop offset="50%" stop-color="#6366f1"/><stop offset="100%" stop-color="#3b82f6"/></linearGradient><linearGradient id="fbCyanAccent" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#06b6d4"/></linearGradient><filter id="fbGlow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="12" result="blur"/><feComposite in="SourceGraphic" in2="blur" operator="over"/></filter></defs><rect width="512" height="512" rx="108" fill="url(#fbBgGrad)"/><rect x="6" y="6" width="500" height="500" rx="102" fill="none" stroke="url(#fbShieldBorder)" stroke-width="4" stroke-opacity="0.4"/><path d="M 256 70 L 400 135 L 400 270 C 400 365 256 440 256 440 C 256 440 112 365 112 270 L 112 135 Z" fill="#4f46e5" fill-opacity="0.08" stroke="url(#fbShieldBorder)" stroke-width="8" stroke-linejoin="round"/><path d="M 335 175 C 315 155 285 142 256 142 C 195 142 150 190 150 256 C 150 322 195 370 256 370 C 312 370 350 335 358 285 L 256 285 L 256 242 L 398 242 C 400 248 402 258 402 268 C 402 355 340 412 256 412 C 170 412 108 346 108 256 C 108 166 170 100 256 100 C 298 100 338 116 368 145 Z" fill="url(#fbEmblemGrad)" filter="url(#fbGlow)"/><polygon points="256,200 274,235 315,242 284,268 293,310 256,288 219,310 228,268 197,242 238,235" fill="url(#fbCyanAccent)"/></svg><span style="font-weight:600;">Guildly Desktop</span><span style="color:#7f94b0;font-family:monospace;">${window.location.host}</span>`;

  const right = document.createElement('div');
  right.style.cssText = 'display:flex;align-items:center;gap:6px;-webkit-app-region:no-drag;';

  const mkBtn = (label: string, onClick: () => void, isClose = false) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.style.cssText = isClose
      ? 'height:24px;width:30px;border:none;border-radius:4px;background:transparent;color:#9aa3b5;cursor:pointer;font-size:11px;'
      : 'height:24px;padding:0 8px;border:1px solid #232a3b;border-radius:5px;background:#111724;color:#c2c9d6;cursor:pointer;font-size:10px;';
    btn.onmouseenter = () => {
      btn.style.background = isClose ? '#e11d48' : '#1a2235';
      btn.style.color = '#ffffff';
    };
    btn.onmouseleave = () => {
      btn.style.background = isClose ? 'transparent' : '#111724';
      btn.style.color = isClose ? '#9aa3b5' : '#c2c9d6';
    };
    btn.onclick = onClick;
    return btn;
  };

  right.appendChild(mkBtn('⇄ Switch Server', () => void ipcRenderer.invoke('guildly:server:switch')));
  right.appendChild(mkBtn('─', () => void ipcRenderer.invoke('guildly:window:minimize')));
  right.appendChild(mkBtn('□', () => void ipcRenderer.invoke('guildly:window:maximize')));
  right.appendChild(mkBtn('✕', () => void ipcRenderer.invoke('guildly:window:close'), true));

  bar.appendChild(left);
  bar.appendChild(right);
  document.body.style.paddingTop = '32px';
  document.body.appendChild(bar);
  fallbackBarEl = bar;
}

function showFallbackScreenPicker(req: DesktopScreenPickerRequest): void {
  if (fallbackPickerEl) {
    fallbackPickerEl.remove();
    fallbackPickerEl = null;
  }

  const backdrop = document.createElement('div');
  backdrop.style.cssText =
    'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;padding:16px;font-family:"Segoe UI",system-ui,sans-serif;';

  const card = document.createElement('div');
  card.style.cssText =
    'width:100%;max-width:760px;max-height:82vh;background:#11141c;border:1px solid #232a3b;border-radius:16px;display:flex;flex-direction:column;overflow:hidden;color:#e6eef8;';

  const header = document.createElement('div');
  header.style.cssText =
    'padding:14px 18px;border-bottom:1px solid #232a3b;background:#0d1017;display:flex;justify-content:space-between;align-items:center;';
  header.innerHTML =
    '<strong style="font-size:13px;">Choose Screen or Window to Share</strong>';

  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Cancel';
  closeBtn.style.cssText =
    'padding:5px 10px;border-radius:6px;border:1px solid #232a3b;background:#161a24;color:#c2c9d6;cursor:pointer;font-size:11px;';
  closeBtn.onclick = () => {
    backdrop.remove();
    fallbackPickerEl = null;
    void ipcRenderer.invoke('guildly:screen-picker:cancel', req.requestId);
  };
  header.appendChild(closeBtn);

  const grid = document.createElement('div');
  grid.style.cssText =
    'padding:16px;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px;';

  for (const src of req.sources) {
    const item = document.createElement('button');
    item.style.cssText =
      'text-align:left;background:#0b0d12;border:1px solid #232a3b;border-radius:10px;padding:8px;cursor:pointer;color:#e6eef8;display:flex;flex-direction:column;gap:6px;';
    const img = document.createElement('img');
    img.src = src.thumbnailDataUrl;
    img.style.cssText = 'width:100%;aspect-ratio:16/9;object-fit:contain;background:#000;border-radius:6px;';
    const label = document.createElement('div');
    label.textContent = src.name;
    label.style.cssText =
      'font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    item.appendChild(img);
    item.appendChild(label);
    item.onclick = () => {
      backdrop.remove();
      fallbackPickerEl = null;
      void ipcRenderer.invoke('guildly:screen-picker:select', req.requestId, src.id, true);
    };
    grid.appendChild(item);
  }

  card.appendChild(header);
  card.appendChild(grid);
  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
  fallbackPickerEl = backdrop;
}

const appVersionArg = process.argv.find((a) => a.startsWith('--guildly-app-version='));
const appVersion = appVersionArg ? appVersionArg.slice('--guildly-app-version='.length) : '1.0.0';

const bridge = {
  isDesktop: true as const,
  platform: process.platform,
  appVersion,
  notifyClientShellMounted: () => {
    clientShellMounted = true;
    removeFallbackTitlebar();
    if (document.body && document.body.style.paddingTop === '32px') {
      document.body.style.paddingTop = '';
    }
  },

  minimize: () => ipcRenderer.invoke('guildly:window:minimize') as Promise<void>,
  maximizeOrRestore: () => ipcRenderer.invoke('guildly:window:maximize') as Promise<boolean>,
  close: () => ipcRenderer.invoke('guildly:window:close') as Promise<void>,
  isMaximized: () => ipcRenderer.invoke('guildly:window:is-maximized') as Promise<boolean>,
  onMaximizedChange: (cb: (maximized: boolean) => void) =>
    subscribeChannel<boolean>('guildly:window:maximized-changed', cb),

  getPreferences: () =>
    ipcRenderer.invoke('guildly:prefs:get') as Promise<DesktopPreferences>,
  updatePreferences: (patch: Partial<DesktopPreferences>) =>
    ipcRenderer.invoke('guildly:prefs:update', patch) as Promise<DesktopPreferences>,
  probeServer: (rawUrl: string) =>
    ipcRenderer.invoke('guildly:server:probe', rawUrl) as Promise<DesktopServerProbeResult>,
  connectToServer: (rawUrl: string, serverName?: string) =>
    ipcRenderer.invoke('guildly:server:connect', rawUrl, serverName) as Promise<{
      ok: boolean;
      error?: string;
    }>,
  openServerSwitcher: () => ipcRenderer.invoke('guildly:server:switch') as Promise<void>,
  removeRecentServer: (url: string) =>
    ipcRenderer.invoke('guildly:server:remove-recent', url) as Promise<DesktopPreferences>,

  getShortcutStatus: () =>
    ipcRenderer.invoke('guildly:shortcuts:status') as Promise<DesktopShortcutStatus>,
  setShortcuts: (patch: Partial<DesktopShortcutConfig>) =>
    ipcRenderer.invoke('guildly:shortcuts:set', patch) as Promise<{
      preferences: DesktopPreferences;
      status: DesktopShortcutStatus;
    }>,
  suspendShortcuts: (suspended: boolean) =>
    ipcRenderer.invoke('guildly:shortcuts:suspend', suspended) as Promise<void>,

  getSystemIdleSeconds: () =>
    ipcRenderer.invoke('guildly:idle:get-seconds') as Promise<number>,
  onPowerStateChange: (cb: (state: 'active' | 'idle') => void) =>
    subscribeChannel<'active' | 'idle'>('guildly:power:state', cb),

  updateVoiceState: (state: DesktopVoiceStatePayload) => {
    ipcRenderer.send('guildly:voice:state', state);
  },
  onVoiceCommand: (cb: (command: DesktopVoiceCommand) => void) =>
    subscribeChannel<DesktopVoiceCommand>('guildly:voice:command', cb),

  setUnreadBadge: (count: number) => {
    ipcRenderer.send('guildly:badge:set', count);
  },
  showNativeNotification: (payload: DesktopNotificationPayload) => {
    ipcRenderer.send('guildly:notification:show', payload);
  },
  onNotificationNavigate: (cb: (nav: DesktopNotificationNavigation) => void) =>
    subscribeChannel<DesktopNotificationNavigation>('guildly:notification:navigate', cb),

  onOpenDesktopSettings: (cb: () => void) =>
    subscribeChannel<void>('guildly:desktop-settings:open', cb),

  onScreenPickerRequest: (cb: (req: DesktopScreenPickerRequest) => void) =>
    subscribeChannel<DesktopScreenPickerRequest>('guildly:screen-picker:request', cb),
  selectDesktopSource: (
    requestId: string,
    sourceId: string,
    shareAudio: boolean,
    audioSourceId?: string | null,
  ) =>
    ipcRenderer.invoke(
      'guildly:screen-picker:select',
      requestId,
      sourceId,
      shareAudio,
      audioSourceId ?? null,
    ) as Promise<void>,
  cancelDesktopSource: (requestId: string) =>
    ipcRenderer.invoke('guildly:screen-picker:cancel', requestId) as Promise<void>,

  getActiveDesktopScreenAudio: () =>
    ipcRenderer.invoke('guildly:screen-audio:get-active') as Promise<DesktopScreenAudioInfo | null>,
  stopDesktopScreenAudio: (sessionId?: string) =>
    ipcRenderer.invoke('guildly:screen-audio:stop', sessionId) as Promise<void>,
  onScreenAudioPcm: (cb: (chunk: DesktopScreenAudioChunk) => void) =>
    subscribeChannel<DesktopScreenAudioChunk>('guildly:screen-audio:pcm', cb),
  onScreenAudioStopped: (cb: (info: DesktopScreenAudioStopped) => void) =>
    subscribeChannel<DesktopScreenAudioStopped>('guildly:screen-audio:stopped', cb),
};

contextBridge.exposeInMainWorld('guildlyDesktop', bridge);

// Fallback support if connected to a remote server build that lacks <DesktopShell />
window.addEventListener('DOMContentLoaded', () => {
  if (window.location.protocol === 'file:') return;
  setTimeout(() => {
    if (!clientShellMounted) {
      ensureFallbackTitlebar();
    }
  }, 1500);
});

ipcRenderer.on('guildly:screen-picker:request', (_ev, req: DesktopScreenPickerRequest) => {
  if (!clientShellMounted) {
    showFallbackScreenPicker(req);
  }
});
