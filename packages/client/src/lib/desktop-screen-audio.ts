'use client';

import type { DesktopScreenAudioInfo, GuildlyDesktopBridge } from './desktop-bridge';

const WORKLET_PROCESSOR_NAME = 'guildly-desktop-pcm-ring';

const WORKLET_SOURCE = `
class GuildlyDesktopPcmRingProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const sr = (options && options.processorOptions && options.processorOptions.sampleRate) || 48000;
    this.capacity = 16384; // ~341ms @ 48kHz
    this.maxBuffered = Math.max(1024, Math.floor(sr * 0.12)); // cap drift at ~120ms
    this.trimTarget = Math.max(512, Math.floor(sr * 0.04)); // trim back to ~40ms
    this.left = new Float32Array(this.capacity);
    this.right = new Float32Array(this.capacity);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.available = 0;
    this.stopped = false;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg === 'stop') {
        this.stopped = true;
        return;
      }
      if (msg instanceof Float32Array) {
        const frames = Math.floor(msg.length / 2);
        for (let i = 0; i < frames; i++) {
          this.left[this.writeIdx] = msg[i * 2];
          this.right[this.writeIdx] = msg[i * 2 + 1];
          this.writeIdx = (this.writeIdx + 1) % this.capacity;
          if (this.available < this.capacity) {
            this.available++;
          } else {
            this.readIdx = (this.readIdx + 1) % this.capacity;
          }
        }
        if (this.available > this.maxBuffered) {
          const drop = this.available - this.trimTarget;
          this.readIdx = (this.readIdx + drop) % this.capacity;
          this.available -= drop;
        }
      }
    };
  }

  process(_inputs, outputs) {
    if (this.stopped) return false;
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outL = output[0];
    const outR = output[1] || output[0];
    const len = outL.length;

    const toRead = Math.min(len, this.available);
    for (let i = 0; i < toRead; i++) {
      outL[i] = this.left[this.readIdx];
      if (outR !== outL) {
        outR[i] = this.right[this.readIdx];
      }
      this.readIdx = (this.readIdx + 1) % this.capacity;
    }
    this.available -= toRead;

    for (let i = toRead; i < len; i++) {
      outL[i] = 0;
      if (outR !== outL) {
        outR[i] = 0;
      }
    }
    return true;
  }
}

registerProcessor('${WORKLET_PROCESSOR_NAME}', GuildlyDesktopPcmRingProcessor);
`;

export interface DesktopScreenAudioPipeline {
  sessionId: string;
  track: MediaStreamTrack;
  stop: () => void;
}

function pcmBytesToFloat32Copy(pcm: Uint8Array): Float32Array {
  const floatCount = Math.floor(pcm.byteLength / 4);
  const copy = new Float32Array(floatCount);
  if (pcm.byteOffset % 4 === 0) {
    copy.set(new Float32Array(pcm.buffer, pcm.byteOffset, floatCount));
  } else {
    const aligned = new Uint8Array(floatCount * 4);
    aligned.set(pcm.subarray(0, floatCount * 4));
    copy.set(new Float32Array(aligned.buffer));
  }
  return copy;
}

/**
 * Turns isolated WASAPI Process Loopback PCM chunks streamed from Guildly Desktop's
 * native helper over IPC into a WebRTC-ready stereo MediaStreamTrack.
 */
export async function createDesktopScreenAudioPipeline(
  bridge: GuildlyDesktopBridge,
  info: DesktopScreenAudioInfo,
  onStopped?: () => void,
): Promise<DesktopScreenAudioPipeline | null> {
  if (!bridge.onScreenAudioPcm || typeof window === 'undefined') {
    return null;
  }

  const AudioContextCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextCtor) return null;

  const ctx = new AudioContextCtor({ sampleRate: info.sampleRate });
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => undefined);
  }

  const dest = ctx.createMediaStreamDestination();
  dest.channelCount = 2;
  dest.channelCountMode = 'explicit';
  const track = dest.stream.getAudioTracks()[0];
  if (!track) {
    await ctx.close().catch(() => undefined);
    return null;
  }

  let disposed = false;
  let unsubPcm: (() => void) | null = null;
  let unsubStopped: (() => void) | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let scriptNode: ScriptProcessorNode | null = null;
  let workletBlobUrl: string | null = null;

  const stop = (notifyMain = true) => {
    if (disposed) return;
    disposed = true;

    unsubPcm?.();
    unsubPcm = null;
    unsubStopped?.();
    unsubStopped = null;

    if (workletNode) {
      try {
        workletNode.port.postMessage('stop');
        workletNode.disconnect();
      } catch {
        // ignore
      }
      workletNode = null;
    }

    if (scriptNode) {
      try {
        scriptNode.onaudioprocess = null;
        scriptNode.disconnect();
      } catch {
        // ignore
      }
      scriptNode = null;
    }

    if (workletBlobUrl) {
      URL.revokeObjectURL(workletBlobUrl);
      workletBlobUrl = null;
    }

    try {
      track.stop();
    } catch {
      // ignore
    }

    void ctx.close().catch(() => undefined);

    if (notifyMain) {
      void bridge.stopDesktopScreenAudio?.(info.sessionId).catch(() => undefined);
    }
  };

  let attachedWorklet = false;
  if (ctx.audioWorklet && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
    try {
      const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
      workletBlobUrl = URL.createObjectURL(blob);
      await ctx.audioWorklet.addModule(workletBlobUrl);

      if (disposed) {
        URL.revokeObjectURL(workletBlobUrl);
        workletBlobUrl = null;
        return null;
      }

      const node = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { sampleRate: info.sampleRate },
      });
      node.connect(dest);
      workletNode = node;

      unsubPcm = bridge.onScreenAudioPcm((chunk) => {
        if (disposed || chunk.sessionId !== info.sessionId || !workletNode) return;
        const floats = pcmBytesToFloat32Copy(chunk.pcm);
        if (floats.length >= 2) {
          workletNode.port.postMessage(floats, [floats.buffer]);
        }
      });

      attachedWorklet = true;
    } catch (err) {
      console.warn('[DesktopScreenAudio] AudioWorklet failed, using ScriptProcessor fallback:', err);
      if (workletBlobUrl) {
        URL.revokeObjectURL(workletBlobUrl);
        workletBlobUrl = null;
      }
    }
  }

  if (!attachedWorklet) {
    // Fallback ring buffer via ScriptProcessorNode
    const capacity = 16384;
    const maxBuffered = Math.max(1024, Math.floor(info.sampleRate * 0.12));
    const trimTarget = Math.max(512, Math.floor(info.sampleRate * 0.04));
    const left = new Float32Array(capacity);
    const right = new Float32Array(capacity);
    let readIdx = 0;
    let writeIdx = 0;
    let available = 0;

    const proc = ctx.createScriptProcessor(512, 0, 2);
    proc.onaudioprocess = (ev) => {
      const outL = ev.outputBuffer.getChannelData(0);
      const outR = ev.outputBuffer.getChannelData(1);
      const len = outL.length;
      const toRead = Math.min(len, available);
      for (let i = 0; i < toRead; i++) {
        outL[i] = left[readIdx]!;
        outR[i] = right[readIdx]!;
        readIdx = (readIdx + 1) % capacity;
      }
      available -= toRead;
      for (let i = toRead; i < len; i++) {
        outL[i] = 0;
        outR[i] = 0;
      }
    };
    proc.connect(dest);
    scriptNode = proc;

    unsubPcm = bridge.onScreenAudioPcm((chunk) => {
      if (disposed || chunk.sessionId !== info.sessionId) return;
      const floats = pcmBytesToFloat32Copy(chunk.pcm);
      const frames = Math.floor(floats.length / 2);
      for (let i = 0; i < frames; i++) {
        left[writeIdx] = floats[i * 2]!;
        right[writeIdx] = floats[i * 2 + 1]!;
        writeIdx = (writeIdx + 1) % capacity;
        if (available < capacity) {
          available++;
        } else {
          readIdx = (readIdx + 1) % capacity;
        }
      }
      if (available > maxBuffered) {
        const drop = available - trimTarget;
        readIdx = (readIdx + drop) % capacity;
        available -= drop;
      }
    });
  }

  if (bridge.onScreenAudioStopped) {
    unsubStopped = bridge.onScreenAudioStopped((ev) => {
      if (disposed || ev.sessionId !== info.sessionId) return;
      stop(false);
      onStopped?.();
    });
  }

  return {
    sessionId: info.sessionId,
    track,
    stop: () => stop(true),
  };
}
