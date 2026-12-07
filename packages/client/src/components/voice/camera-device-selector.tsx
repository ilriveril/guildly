'use client';

import { useEffect } from 'react';
import {
  DEFAULT_CAMERA_DEVICE_ID,
  useCameraEffectsStore,
} from '@/stores/camera-effects-store';

export function CameraDeviceSelector({
  variant = 'compact',
}: {
  variant?: 'compact' | 'card' | 'section';
}) {
  const cameraDeviceId = useCameraEffectsStore((s) => s.cameraDeviceId);
  const cameraDevices = useCameraEffectsStore((s) => s.cameraDevices);
  const cameraDevicesLoaded = useCameraEffectsStore((s) => s.cameraDevicesLoaded);
  const cameraLabelsUnlocked = useCameraEffectsStore((s) => s.cameraLabelsUnlocked);
  const refreshingCameraDevices = useCameraEffectsStore((s) => s.refreshingCameraDevices);
  const cameraDeviceError = useCameraEffectsStore((s) => s.cameraDeviceError);

  const refreshCameraDevices = useCameraEffectsStore((s) => s.refreshCameraDevices);
  const setCameraDeviceId = useCameraEffectsStore((s) => s.setCameraDeviceId);

  useEffect(() => {
    void refreshCameraDevices();
  }, [refreshCameraDevices]);

  const selectedKnown =
    cameraDeviceId === DEFAULT_CAMERA_DEVICE_ID ||
    cameraDevices.some((d) => d.deviceId === cameraDeviceId);

  const selectEl = (
    <div className="flex items-center gap-1.5">
      <select
        aria-label="Camera device"
        value={cameraDeviceId}
        onChange={(e) => setCameraDeviceId(e.target.value)}
        className={`flex-1 min-w-0 rounded-lg border text-white focus:outline-none focus:border-indigo-400 cursor-pointer ${
          variant === 'compact'
            ? 'border-white/10 bg-[#161b28] px-2 py-1 text-[11px]'
            : 'border-[#232a3b] bg-[#161b28] px-2.5 py-1.5 text-xs'
        }`}
      >
        <option value={DEFAULT_CAMERA_DEVICE_ID}>System / Browser Default</option>
        {!selectedKnown && (
          <option value={cameraDeviceId}>Saved Camera (Disconnected)</option>
        )}
        {cameraDevices.map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label}
          </option>
        ))}
      </select>

      <button
        type="button"
        disabled={refreshingCameraDevices}
        onClick={() =>
          void refreshCameraDevices({ requestPermission: !cameraLabelsUnlocked })
        }
        title={
          cameraLabelsUnlocked
            ? 'Refresh camera list'
            : 'Refresh and unlock camera names'
        }
        className={`shrink-0 rounded-lg border transition-colors cursor-pointer disabled:opacity-50 ${
          variant === 'compact'
            ? 'border-white/10 bg-[#161b28] hover:bg-[#1e2536] px-2 py-1 text-[11px] text-[#c2c9d6] hover:text-white'
            : 'border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-2.5 py-1.5 text-xs text-[#c2c9d6] hover:text-white'
        }`}
      >
        {refreshingCameraDevices ? '…' : '↻'}
      </button>
    </div>
  );

  const statusNote = (
    <>
      {!selectedKnown && cameraDevicesLoaded && (
        <div className="text-[10px] text-amber-300">
          Saved camera is not currently connected — Guildly will fall back to your default camera until it reconnects.
        </div>
      )}
      {cameraDevicesLoaded && !cameraLabelsUnlocked && cameraDevices.length === 0 && (
        <div className="flex items-center justify-between gap-2 text-[10px] text-[#8b95a7]">
          <span>Grant camera permission to list all cameras by name.</span>
          <button
            type="button"
            onClick={() => void refreshCameraDevices({ requestPermission: true })}
            className="shrink-0 text-indigo-300 hover:text-indigo-200 underline cursor-pointer"
          >
            Unlock
          </button>
        </div>
      )}
      {cameraDeviceError && (
        <div className="text-[10px] text-rose-400">{cameraDeviceError}</div>
      )}
    </>
  );

  if (variant === 'section') {
    return (
      <section className="rounded-xl border border-[#232a3b] bg-[#0b0d12] p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-white">Camera Input Device</div>
            <div className="text-[11px] text-[#8b95a7] mt-0.5">
              Choose which physical or virtual webcam Guildly uses for video calls and previews.
            </div>
          </div>
          {cameraDeviceId !== DEFAULT_CAMERA_DEVICE_ID && (
            <button
              type="button"
              onClick={() => setCameraDeviceId(DEFAULT_CAMERA_DEVICE_ID)}
              className="shrink-0 rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-2.5 py-1 text-[11px] font-medium text-[#c2c9d6] hover:text-white cursor-pointer"
            >
              Reset to Default
            </button>
          )}
        </div>
        {selectEl}
        {statusNote}
      </section>
    );
  }

  if (variant === 'card') {
    return (
      <div className="rounded-2xl border border-white/10 bg-[#131926] p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
            📹 Camera Device
          </span>
          <span className="text-[11px] text-[#8b95a7]">
            {cameraDevices.length > 0
              ? `${cameraDevices.length} detected`
              : cameraDevicesLoaded
                ? 'Default'
                : 'Scanning…'}
          </span>
        </div>
        {selectEl}
        {statusNote}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-white/10 bg-[#121723] px-2.5 py-2 space-y-1.5">
      <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7]">
        <span>📹 Camera Device</span>
        {cameraDevices.length > 0 && (
          <span className="font-mono text-indigo-300">{cameraDevices.length} found</span>
        )}
      </div>
      {selectEl}
      {statusNote}
    </div>
  );
}
