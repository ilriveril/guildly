import { desktopCapturer, ipcMain, session, type BrowserWindow } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { resolveAssetPath } from './paths';
import type {
  DesktopCaptureSource,
  DesktopScreenAudioInfo,
} from './types';

interface PendingDisplayRequest {
  callback: (streams: { video?: Electron.DesktopCapturerSource; audio?: 'loopback' }) => void;
  sources: Map<string, Electron.DesktopCapturerSource>;
}

interface ActiveAudioCapture {
  sessionId: string;
  child: ChildProcessWithoutNullStreams;
  info: DesktopScreenAudioInfo;
}

type HelperStartResult =
  | { status: 'ready'; capture: ActiveAudioCapture }
  | { status: 'self-window' }
  | { status: 'unavailable'; error: string };

const BYTES_PER_STEREO_F32_FRAME = 8; // 2 channels * 4 bytes (Float32LE)
const MIN_IPC_PCM_BYTES = 3840; // 10ms @ 48kHz stereo float32

function parseWindowHwnd(sourceId: string | null | undefined): number | null {
  if (!sourceId || !sourceId.startsWith('window:')) return null;
  const parts = sourceId.split(':');
  const raw = parts[1];
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export class DesktopScreenShareController {
  private pending = new Map<string, PendingDisplayRequest>();
  private activeAudio: ActiveAudioCapture | null = null;
  private initialized = false;

  constructor(private getWindow: () => BrowserWindow | null) {}

  register(): void {
    if (this.initialized) return;
    this.initialized = true;

    ipcMain.handle(
      'guildly:screen-picker:select',
      async (
        _event,
        requestId: string,
        sourceId: string,
        shareAudio: boolean,
        audioSourceId?: string | null,
      ) => {
        const entry = this.pending.get(requestId);
        if (!entry) return;
        this.pending.delete(requestId);

        // Always stop any previous per-app audio capture session before starting a new share
        this.stopAudioCapture('replaced');

        const chosen = entry.sources.get(sourceId);
        if (!chosen) {
          entry.callback({});
          return;
        }

        if (shareAudio && process.platform === 'win32') {
          const isWindowShare = chosen.id.startsWith('window:');
          const targetHwnd = isWindowShare
            ? parseWindowHwnd(chosen.id)
            : parseWindowHwnd(audioSourceId);

          const startRes = await this.startProcessAudioCapture(targetHwnd);
          if (startRes.status === 'ready') {
            this.activeAudio = startRes.capture;
            // Deliver video-only from Electron; isolated per-app (or Guildly-excluded)
            // audio streams directly from guildly-audio-helper.exe into WebRTC.
            entry.callback({ video: chosen });
            return;
          }

          if (startRes.status === 'self-window') {
            // Sharing Guildly's own window — skip audio to avoid instant voice feedback echo.
            entry.callback({ video: chosen });
            return;
          }

          console.warn(
            '[guildly-desktop] Isolated WASAPI process loopback unavailable:',
            startRes.error,
          );
          // Do not fall back to system-wide loopback for window shares or when unavailable,
          // so remote users never hear themselves or Guildly's music player.
          entry.callback({ video: chosen });
          return;
        }

        entry.callback({ video: chosen });
      },
    );

    ipcMain.handle('guildly:screen-picker:cancel', (_event, requestId: string) => {
      const entry = this.pending.get(requestId);
      if (!entry) return;
      this.pending.delete(requestId);
      entry.callback({});
    });

    ipcMain.handle('guildly:screen-audio:get-active', () => {
      return this.activeAudio ? this.activeAudio.info : null;
    });

    ipcMain.handle('guildly:screen-audio:stop', (_event, sessionId?: string) => {
      if (!this.activeAudio) return;
      if (sessionId && this.activeAudio.sessionId !== sessionId) return;
      this.stopAudioCapture('stopped-by-renderer');
    });

    session.defaultSession.setDisplayMediaRequestHandler(
      async (_request, callback) => {
        const win = this.getWindow();
        if (!win || win.isDestroyed()) {
          callback({});
          return;
        }

        try {
          const rawSources = await desktopCapturer.getSources({
            types: ['screen', 'window'],
            thumbnailSize: { width: 420, height: 236 },
            fetchWindowIcons: true,
          });

          if (rawSources.length === 0) {
            callback({});
            return;
          }

          const requestId = crypto.randomUUID();
          const sourceMap = new Map<string, Electron.DesktopCapturerSource>();
          const payloadSources: DesktopCaptureSource[] = [];

          for (const src of rawSources) {
            sourceMap.set(src.id, src);
            const appIcon = src.appIcon && !src.appIcon.isEmpty() ? src.appIcon.toDataURL() : null;
            payloadSources.push({
              id: src.id,
              name: src.name,
              kind: src.id.startsWith('screen:') ? 'screen' : 'window',
              thumbnailDataUrl: src.thumbnail.isEmpty() ? '' : src.thumbnail.toDataURL(),
              appIconDataUrl: appIcon,
            });
          }

          this.pending.set(requestId, { callback, sources: sourceMap });
          win.webContents.send('guildly:screen-picker:request', {
            requestId,
            sources: payloadSources,
          });
        } catch {
          callback({});
        }
      },
      { useSystemPicker: false },
    );
  }

  private startProcessAudioCapture(targetHwnd: number | null): Promise<HelperStartResult> {
    const helperPath = resolveAssetPath('guildly-audio-helper.exe');
    if (!fs.existsSync(helperPath)) {
      return Promise.resolve({
        status: 'unavailable',
        error: `Helper binary not found at ${helperPath}`,
      });
    }

    const mode: 'app' | 'screen-exclude-self' = targetHwnd !== null ? 'app' : 'screen-exclude-self';
    const args =
      targetHwnd !== null
        ? ['--include-hwnd', String(targetHwnd), '--self-pid', String(process.pid)]
        : ['--exclude-pid', String(process.pid)];

    return new Promise((resolve) => {
      let settled = false;
      let child: ChildProcessWithoutNullStreams;

      try {
        child = spawn(helperPath, args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (err) {
        resolve({
          status: 'unavailable',
          error: err instanceof Error ? err.message : 'Failed to spawn audio helper',
        });
        return;
      }

      const sessionId = crypto.randomUUID();
      let stderrBuf = '';
      let carryBuf: Buffer = Buffer.alloc(0);

      const finish = (result: HelperStartResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        resolve(result);
      };

      const startupTimer = setTimeout(() => {
        if (!settled) {
          try {
            child.stdin.end();
            child.kill();
          } catch {
            // ignore
          }
          finish({ status: 'unavailable', error: 'Timed out waiting for WASAPI helper startup' });
        }
      }, 2000);

      const flushPcm = (chunk: Buffer) => {
        if (!this.activeAudio || this.activeAudio.sessionId !== sessionId) return;
        const win = this.getWindow();
        if (!win || win.isDestroyed()) {
          this.stopAudioCapture('window-closed');
          return;
        }

        const combined = carryBuf.length > 0 ? Buffer.concat([carryBuf, chunk]) : chunk;
        const usableLen =
          Math.floor(combined.length / BYTES_PER_STEREO_F32_FRAME) * BYTES_PER_STEREO_F32_FRAME;

        if (usableLen < MIN_IPC_PCM_BYTES) {
          carryBuf = combined;
          return;
        }

        const payload = combined.subarray(0, usableLen);
        carryBuf = usableLen < combined.length ? Buffer.from(combined.subarray(usableLen)) : Buffer.alloc(0);

        win.webContents.send('guildly:screen-audio:pcm', {
          sessionId,
          pcm: new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength),
        });
      };

      child.stdout.on('data', (chunk: Buffer) => {
        flushPcm(chunk);
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
        let nl = stderrBuf.indexOf('\n');
        while (nl !== -1) {
          const line = stderrBuf.slice(0, nl).trim();
          stderrBuf = stderrBuf.slice(nl + 1);
          nl = stderrBuf.indexOf('\n');

          if (line.startsWith('READY ')) {
            const parts = line.split(/\s+/);
            const sampleRate = Number.parseInt(parts[1] ?? '48000', 10) || 48000;
            const channels = Number.parseInt(parts[2] ?? '2', 10) || 2;
            const targetPid = Number.parseInt(parts[3] ?? '0', 10) || 0;
            finish({
              status: 'ready',
              capture: {
                sessionId,
                child,
                info: {
                  sessionId,
                  sampleRate,
                  channels,
                  mode,
                  targetPid,
                },
              },
            });
          } else if (line === 'SELF_WINDOW') {
            finish({ status: 'self-window' });
          } else if (line.startsWith('ERROR ')) {
            finish({ status: 'unavailable', error: line.slice(6).trim() });
          }
        }
      });

      child.on('error', (err) => {
        finish({ status: 'unavailable', error: err.message });
      });

      child.on('exit', (code) => {
        if (!settled) {
          if (code === 3) {
            finish({ status: 'self-window' });
          } else {
            finish({
              status: 'unavailable',
              error: stderrBuf.trim() || `Audio helper exited early (code ${code ?? 'unknown'})`,
            });
          }
        }

        if (this.activeAudio?.sessionId === sessionId) {
          this.activeAudio = null;
          const win = this.getWindow();
          if (win && !win.isDestroyed()) {
            win.webContents.send('guildly:screen-audio:stopped', {
              sessionId,
              reason: 'helper-exited',
            });
          }
        }
      });
    });
  }

  stopAudioCapture(reason = 'stopped'): void {
    const active = this.activeAudio;
    if (!active) return;
    this.activeAudio = null;

    try {
      active.child.stdin.end();
    } catch {
      // ignore
    }
    try {
      active.child.kill();
    } catch {
      // ignore
    }

    const win = this.getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('guildly:screen-audio:stopped', {
        sessionId: active.sessionId,
        reason,
      });
    }
  }

  cancelAll(): void {
    this.stopAudioCapture('cancelled');
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      try {
        entry.callback({});
      } catch {
        // Ignore
      }
    }
  }
}
