'use client';

import { useEffect, useState } from 'react';
import { getDesktopBridge, type DesktopPreferences } from '@/lib/desktop-bridge';

export function DesktopSettingsTab() {
  const bridge = getDesktopBridge();
  const [prefs, setPrefs] = useState<DesktopPreferences | null>(null);

  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    void bridge.getPreferences().then((p) => {
      if (!cancelled) {
        setPrefs(p);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  if (!bridge) {
    return (
      <div className="flex-1 overflow-y-auto p-5">
        <div className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 text-xs text-[#8b95a7]">
          Desktop window &amp; tray preferences are only available in the Guildly Desktop app.
        </div>
      </div>
    );
  }

  async function handleTogglePreference(
    key: 'launchOnStartup' | 'closeToTray' | 'startMinimized' | 'alwaysOnTop',
    value: boolean,
  ) {
    const next = await bridge!.updatePreferences({ [key]: value });
    setPrefs(next);
  }

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-5">
      {/* Connected Server & Switcher */}
      <section className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-white">Connected Guildly Server</div>
            <div className="text-[11px] font-mono text-cyan-300 truncate mt-0.5">
              {prefs?.activeServerUrl ?? (typeof window !== 'undefined' ? window.location.origin : 'Connected')}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void bridge.openServerSwitcher()}
            className="shrink-0 rounded-lg border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:text-white cursor-pointer"
          >
            ⇄ Switch Server…
          </button>
        </div>

        {prefs && prefs.recentServers.length > 1 && (
          <div className="pt-2.5 border-t border-[#1c2230] space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6e778c]">
              Recent Servers
            </div>
            <div className="space-y-1.5">
              {prefs.recentServers.slice(0, 4).map((srv) => {
                const isCurrent = srv.url === prefs.activeServerUrl;
                return (
                  <div
                    key={srv.url}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#1c2230] bg-[#10141e] px-3 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate">{srv.name}</div>
                      <div className="text-[10px] font-mono text-[#8b95a7] truncate">{srv.url}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isCurrent ? (
                        <span className="rounded bg-emerald-500/20 border border-emerald-500/35 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          Active
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => void bridge.connectToServer(srv.url, srv.name)}
                            className="rounded border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 px-2 py-0.5 text-[10px] font-medium text-indigo-200 cursor-pointer"
                          >
                            Connect
                          </button>
                          <button
                            type="button"
                            onClick={() => void bridge.removeRecentServer(srv.url).then(setPrefs)}
                            className="rounded border border-[#232a3b] bg-[#161a24] hover:text-rose-300 px-1.5 py-0.5 text-[10px] text-[#8b95a7] cursor-pointer"
                            title="Remove from recent servers"
                          >
                            ✕
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* System Tray & Window Integration */}
      <section className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
        <div className="text-xs font-semibold text-white">Windows Tray &amp; Window Behavior</div>

        <label className="flex items-center justify-between gap-3 text-xs cursor-pointer">
          <div>
            <div className="font-medium text-white">Launch on Windows Startup</div>
            <div className="text-[11px] text-[#8b95a7]">
              Automatically start Guildly when you sign in to Windows.
            </div>
          </div>
          <input
            type="checkbox"
            checked={prefs?.launchOnStartup ?? false}
            onChange={(e) => void handleTogglePreference('launchOnStartup', e.target.checked)}
            className="h-4 w-4 rounded accent-cyan-500 cursor-pointer"
          />
        </label>

        <label className="flex items-center justify-between gap-3 text-xs cursor-pointer pt-2 border-t border-[#1c2230]">
          <div>
            <div className="font-medium text-white">Start Minimized to Tray</div>
            <div className="text-[11px] text-[#8b95a7]">
              Start Guildly quietly in the Windows system tray instead of opening the main window.
            </div>
          </div>
          <input
            type="checkbox"
            checked={prefs?.startMinimized ?? false}
            onChange={(e) => void handleTogglePreference('startMinimized', e.target.checked)}
            className="h-4 w-4 rounded accent-cyan-500 cursor-pointer"
          />
        </label>

        <label className="flex items-center justify-between gap-3 text-xs cursor-pointer pt-2 border-t border-[#1c2230]">
          <div>
            <div className="font-medium text-white">Minimize to System Tray on Close</div>
            <div className="text-[11px] text-[#8b95a7]">
              Clicking ✕ hides Guildly to the Windows notification tray so voice &amp; alerts keep running.
            </div>
          </div>
          <input
            type="checkbox"
            checked={prefs?.closeToTray ?? true}
            onChange={(e) => void handleTogglePreference('closeToTray', e.target.checked)}
            className="h-4 w-4 rounded accent-cyan-500 cursor-pointer"
          />
        </label>

        <label className="flex items-center justify-between gap-3 text-xs cursor-pointer pt-2 border-t border-[#1c2230]">
          <div>
            <div className="font-medium text-white">Keep Window Always on Top</div>
            <div className="text-[11px] text-[#8b95a7]">
              Pin the Guildly desktop window above other desktop applications.
            </div>
          </div>
          <input
            type="checkbox"
            checked={prefs?.alwaysOnTop ?? false}
            onChange={(e) => void handleTogglePreference('alwaysOnTop', e.target.checked)}
            className="h-4 w-4 rounded accent-cyan-500 cursor-pointer"
          />
        </label>
      </section>

      <div className="text-[11px] text-[#6e778c] px-1">
        Guildly Desktop for Windows · v{bridge.appVersion}
      </div>
    </div>
  );
}
