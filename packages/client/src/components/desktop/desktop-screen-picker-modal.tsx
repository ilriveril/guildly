'use client';

import { useEffect, useState } from 'react';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';
import type { DesktopScreenPickerRequest } from '@/lib/desktop-bridge';

export function DesktopScreenPickerModal({
  request,
  onSelect,
  onCancel,
}: {
  request: DesktopScreenPickerRequest | null;
  onSelect: (
    requestId: string,
    sourceId: string,
    shareAudio: boolean,
    audioSourceId?: string | null,
  ) => void;
  onCancel: (requestId: string) => void;
}) {
  const [prevRequest, setPrevRequest] = useState<DesktopScreenPickerRequest | null>(null);
  const [tab, setTab] = useState<'screen' | 'window'>('window');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [shareAudio, setShareAudio] = useState(true);
  // Optional app-only audio override when sharing a full screen ('all-excl-guildly' or a window sourceId)
  const [screenAudioTarget, setScreenAudioTarget] = useState<string>('all-excl-guildly');

  if (request !== prevRequest) {
    setPrevRequest(request);
    if (request) {
      const screens = request.sources.filter((s) => s.kind === 'screen');
      const windows = request.sources.filter((s) => s.kind === 'window');
      setScreenAudioTarget('all-excl-guildly');
      if (windows.length > 0) {
        setTab('window');
        setSelectedId(windows[0]!.id);
      } else if (screens.length > 0) {
        setTab('screen');
        setSelectedId(screens[0]!.id);
      } else {
        setSelectedId(null);
      }
    }
  }

  useEffect(() => {
    if (!request) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && request) {
        e.preventDefault();
        onCancel(request.requestId);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel, request]);

  if (!request) return null;

  const screens = request.sources.filter((s) => s.kind === 'screen');
  const windows = request.sources.filter((s) => s.kind === 'window');
  const visibleSources = tab === 'screen' ? screens : windows;

  const submitSelection = (sourceId: string) => {
    const isScreen = sourceId.startsWith('screen:');
    const audioSourceId =
      shareAudio && isScreen && screenAudioTarget !== 'all-excl-guildly'
        ? screenAudioTarget
        : null;
    onSelect(request.requestId, sourceId, shareAudio, audioSourceId);
  };

  return (
    <ModalBackdrop
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClose={() => onCancel(request.requestId)}
    >
      <div
        className="w-full max-w-3xl max-h-[85vh] rounded-2xl border border-[#232a3b] bg-[#11141c] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#232a3b] bg-[#0d1017] flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Share Your Screen or Window</h2>
            <p className="text-[11px] text-[#8b95a7] mt-0.5">
              Choose an application window for isolated app-only audio, or share a full display
              (Guildly voice &amp; music are automatically excluded).
            </p>
          </div>
          <button
            type="button"
            onClick={() => onCancel(request.requestId)}
            className="h-7 w-7 rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] text-[#9aa3b5] hover:text-white flex items-center justify-center text-xs cursor-pointer"
            aria-label="Cancel screen share"
          >
            ✕
          </button>
        </div>

        <div className="px-5 pt-3 flex flex-wrap items-center justify-between gap-3 border-b border-[#1c2230] bg-[#0e121a]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setTab('window');
                if (windows[0]) setSelectedId(windows[0].id);
              }}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                tab === 'window'
                  ? 'border-cyan-400 text-cyan-300'
                  : 'border-transparent text-[#8b95a7] hover:text-white'
              }`}
            >
              Applications ({windows.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('screen');
                if (screens[0]) setSelectedId(screens[0].id);
              }}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                tab === 'screen'
                  ? 'border-cyan-400 text-cyan-300'
                  : 'border-transparent text-[#8b95a7] hover:text-white'
              }`}
            >
              Screens ({screens.length})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 pb-2">
            <label
              className="flex items-center gap-2 text-xs text-[#c2c9d6] cursor-pointer select-none"
              title={
                tab === 'window'
                  ? 'Captures audio strictly from the shared application — Guildly voice chat and music are excluded.'
                  : 'Captures screen audio while excluding Guildly voice chat and music (or isolate a single app).'
              }
            >
              <input
                type="checkbox"
                checked={shareAudio}
                onChange={(e) => setShareAudio(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-cyan-500 cursor-pointer"
              />
              <span>
                {tab === 'window' ? 'Share App Audio Only' : 'Share Audio'}
              </span>
            </label>

            {tab === 'screen' && shareAudio && windows.length > 0 && (
              <select
                value={screenAudioTarget}
                onChange={(e) => setScreenAudioTarget(e.target.value)}
                aria-label="Screen share audio source"
                className="max-w-[230px] rounded-lg border border-[#232a3b] bg-[#161a24] px-2 py-1 text-[11px] text-[#e6e9f0] focus:border-cyan-400 focus:outline-none cursor-pointer"
              >
                <option value="all-excl-guildly">All screen audio (excl. Guildly)</option>
                <optgroup label="Isolate single app audio only">
                  {windows.map((win) => (
                    <option key={win.id} value={win.id}>
                      App only: {win.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {visibleSources.length === 0 ? (
            <div className="h-44 flex items-center justify-center text-xs text-[#8b95a7]">
              No {tab === 'screen' ? 'displays' : 'application windows'} available to capture.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {visibleSources.map((src) => {
                const isSelected = selectedId === src.id;
                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => setSelectedId(src.id)}
                    onDoubleClick={() => submitSelection(src.id)}
                    className={`group text-left rounded-xl border p-2 transition-all cursor-pointer flex flex-col gap-2 ${
                      isSelected
                        ? 'border-cyan-400 bg-cyan-950/35 ring-1 ring-cyan-400/50 shadow-[0_0_16px_rgba(34,211,238,0.2)]'
                        : 'border-[#232a3b] bg-[#0b0d12] hover:border-cyan-500/40 hover:bg-[#131823]'
                    }`}
                  >
                    <div className="relative aspect-video w-full rounded-lg overflow-hidden bg-black/60 border border-white/5 flex items-center justify-center">
                      {src.thumbnailDataUrl ? (
                        <img
                          src={src.thumbnailDataUrl}
                          alt={src.name}
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <span className="text-[11px] text-[#6e778c]">No preview</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 min-w-0 px-0.5">
                      {src.appIconDataUrl && (
                        <img
                          src={src.appIconDataUrl}
                          alt=""
                          className="w-4 h-4 rounded-xs shrink-0"
                        />
                      )}
                      <span className="text-[11px] font-medium text-[#e6e9f0] truncate">
                        {src.name}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#232a3b] bg-[#0d1017] flex items-center justify-between gap-3">
          <span className="text-[11px] text-[#8b95a7]">
            {tab === 'window'
              ? 'Audio is isolated to the selected app only — voice chat and music will not echo.'
              : 'Tip: Double-click any preview card to begin sharing immediately.'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onCancel(request.requestId)}
              className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1f2533] px-3.5 py-1.5 text-xs font-medium text-[#c2c9d6] hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!selectedId}
              onClick={() => {
                if (selectedId) submitSelection(selectedId);
              }}
              className="rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-45 px-4 py-1.5 text-xs font-semibold text-white shadow-lg shadow-cyan-500/20 cursor-pointer"
            >
              Go Live
            </button>
          </div>
        </div>
      </div>
    </ModalBackdrop>
  );
}
