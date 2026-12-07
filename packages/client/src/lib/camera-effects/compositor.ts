'use client';

import type { CameraEffect } from '@/stores/camera-effects-store';

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 aPos;
out vec2 vTexCoord;
void main() {
  vTexCoord = vec2(aPos.x * 0.5 + 0.5, 1.0 - (aPos.y * 0.5 + 0.5));
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// 9-tap separable Gaussian blur shader; step scales continuously with uBlurRadius
const BLUR_FRAGMENT_SRC = `#version 300 es
precision highp float;
in vec2 vTexCoord;
uniform sampler2D uTex;
uniform vec2 uTexelOffset;
uniform float uBlurRadius;
out vec4 fragColor;

void main() {
  // Flip Y when reading from framebuffer vs video
  vec2 uv = vTexCoord;
  float spread = max(0.5, uBlurRadius * 0.25);
  vec2 step = uTexelOffset * spread;

  vec4 sum = texture(uTex, uv) * 0.2270270270;
  sum += texture(uTex, uv + step * 1.3846153846) * 0.3162162162;
  sum += texture(uTex, uv - step * 1.3846153846) * 0.3162162162;
  sum += texture(uTex, uv + step * 3.2307692308) * 0.0702702703;
  sum += texture(uTex, uv - step * 3.2307692308) * 0.0702702703;
  fragColor = sum;
}
`;

// Simple texture copy / pass-through for FBO rendering
const BLIT_VERTEX_SRC = `#version 300 es
in vec2 aPos;
out vec2 vTexCoord;
void main() {
  vTexCoord = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const BLUR_FBO_FRAGMENT_SRC = `#version 300 es
precision highp float;
in vec2 vTexCoord;
uniform sampler2D uTex;
uniform vec2 uTexelOffset;
uniform float uBlurRadius;
out vec4 fragColor;

void main() {
  float spread = max(0.5, uBlurRadius * 0.28);
  vec2 step = uTexelOffset * spread;

  vec4 sum = texture(uTex, vTexCoord) * 0.2270270270;
  sum += texture(uTex, clamp(vTexCoord + step * 1.3846153846, 0.0, 1.0)) * 0.3162162162;
  sum += texture(uTex, clamp(vTexCoord - step * 1.3846153846, 0.0, 1.0)) * 0.3162162162;
  sum += texture(uTex, clamp(vTexCoord + step * 3.2307692308, 0.0, 1.0)) * 0.0702702703;
  sum += texture(uTex, clamp(vTexCoord - step * 3.2307692308, 0.0, 1.0)) * 0.0702702703;
  fragColor = sum;
}
`;

const COMPOSITE_FRAGMENT_SRC = `#version 300 es
precision highp float;
in vec2 vTexCoord;
uniform sampler2D uVideoTex;
uniform sampler2D uMaskTex;
uniform sampler2D uBgTex;
uniform int uMode; // 0 = raw, 1 = blur, 2 = image
uniform vec2 uMaskTexel;
uniform vec2 uOutAspect; // (outW/outH, bgW/bgH)
out vec4 fragColor;

float sampleFeatheredMask(vec2 uv) {
  float c = texture(uMaskTex, uv).r;
  float l = texture(uMaskTex, uv - vec2(uMaskTexel.x, 0.0)).r;
  float r = texture(uMaskTex, uv + vec2(uMaskTexel.x, 0.0)).r;
  float t = texture(uMaskTex, uv - vec2(0.0, uMaskTexel.y)).r;
  float b = texture(uMaskTex, uv + vec2(0.0, uMaskTexel.y)).r;
  float avg = (c * 2.0 + l + r + t + b) / 6.0;
  return smoothstep(0.32, 0.68, avg);
}

vec2 computeCoverUv(vec2 uv, float outAspect, float bgAspect) {
  if (bgAspect <= 0.0 || outAspect <= 0.0) return uv;
  vec2 scaled = uv;
  if (bgAspect > outAspect) {
    float ratio = outAspect / bgAspect;
    scaled.x = (uv.x - 0.5) * ratio + 0.5;
  } else {
    float ratio = bgAspect / outAspect;
    scaled.y = (uv.y - 0.5) * ratio + 0.5;
  }
  return scaled;
}

void main() {
  vec4 fg = texture(uVideoTex, vTexCoord);
  if (uMode == 0) {
    fragColor = fg;
    return;
  }

  float alpha = sampleFeatheredMask(vTexCoord);
  vec4 bg;
  if (uMode == 1) {
    // uBgTex holds the FBO blurred background (flipped Y compared to screen uv)
    bg = texture(uBgTex, vec2(vTexCoord.x, 1.0 - vTexCoord.y));
  } else {
    vec2 bgUv = computeCoverUv(vTexCoord, uOutAspect.x, uOutAspect.y);
    bg = texture(uBgTex, bgUv);
  }
  fragColor = mix(bg, fg, alpha);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL2 shader');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'unknown shader error';
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compile error: ${info}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create WebGL2 program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) ?? 'unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 program link error: ${info}`);
  }
  return prog;
}

class WebGL2CompositorBackend {
  private gl: WebGL2RenderingContext;
  private quadVao: WebGLVertexArrayObject;
  private quadBuf: WebGLBuffer;

  private blurInitProg: WebGLProgram;
  private blurPassProg: WebGLProgram;
  private compositeProg: WebGLProgram;

  private videoTex: WebGLTexture;
  private maskTex: WebGLTexture;
  private bgTex: WebGLTexture;
  private fboTexA: WebGLTexture;
  private fboTexB: WebGLTexture;
  private fboA: WebGLFramebuffer;
  private fboB: WebGLFramebuffer;

  private fboWidth = 0;
  private fboHeight = 0;
  private maskBytes: Uint8Array | null = null;
  private smoothedMask: Float32Array | null = null;
  private bgWidth = 1280;
  private bgHeight = 720;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      desynchronized: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 unavailable');
    }
    this.gl = gl;

    // Full-screen quad
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    if (!vao || !buf) throw new Error('Failed to allocate WebGL2 geometry');
    this.quadVao = vao;
    this.quadBuf = buf;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );

    this.blurInitProg = createProgram(gl, VERTEX_SHADER_SRC, BLUR_FRAGMENT_SRC);
    this.blurPassProg = createProgram(gl, BLIT_VERTEX_SRC, BLUR_FBO_FRAGMENT_SRC);
    this.compositeProg = createProgram(gl, VERTEX_SHADER_SRC, COMPOSITE_FRAGMENT_SRC);

    for (const prog of [this.blurInitProg, this.blurPassProg, this.compositeProg]) {
      const loc = gl.getAttribLocation(prog, 'aPos');
      if (loc >= 0) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      }
    }
    gl.bindVertexArray(null);

    this.videoTex = this.createLinearTexture();
    this.maskTex = this.createLinearTexture();
    this.bgTex = this.createLinearTexture();
    this.fboTexA = this.createLinearTexture();
    this.fboTexB = this.createLinearTexture();

    const fboA = gl.createFramebuffer();
    const fboB = gl.createFramebuffer();
    if (!fboA || !fboB) throw new Error('Failed to create WebGL2 FBOs');
    this.fboA = fboA;
    this.fboB = fboB;
  }

  private createLinearTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error('Failed to create WebGL2 texture');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  private ensureFboSize(outW: number, outH: number) {
    const targetW = Math.max(64, Math.round(outW / 2));
    const targetH = Math.max(64, Math.round(outH / 2));
    if (this.fboWidth === targetW && this.fboHeight === targetH) return;

    this.fboWidth = targetW;
    this.fboHeight = targetH;
    const gl = this.gl;

    for (const [fbo, tex] of [
      [this.fboA, this.fboTexA],
      [this.fboB, this.fboTexB],
    ] as const) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, targetW, targetH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  setBackgroundSource(source: HTMLCanvasElement | HTMLImageElement | null) {
    const gl = this.gl;
    if (!source) return;
    this.bgWidth =
      source instanceof HTMLImageElement ? Math.max(1, source.naturalWidth) : Math.max(1, source.width);
    this.bgHeight =
      source instanceof HTMLImageElement ? Math.max(1, source.naturalHeight) : Math.max(1, source.height);

    gl.bindTexture(gl.TEXTURE_2D, this.bgTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  private uploadMask(mask: Float32Array, width: number, height: number) {
    const gl = this.gl;
    const len = width * height;
    if (!this.smoothedMask || this.smoothedMask.length !== len) {
      this.smoothedMask = new Float32Array(mask);
      this.maskBytes = new Uint8Array(len);
    } else {
      // Temporal exponential smoothing reduces edge shimmer between frames
      const prev = this.smoothedMask;
      for (let i = 0; i < len; i++) {
        prev[i] = prev[i]! * 0.35 + mask[i]! * 0.65;
      }
    }

    const bytes = this.maskBytes!;
    const smoothed = this.smoothedMask;
    for (let i = 0; i < len; i++) {
      const v = smoothed[i]!;
      bytes[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255) | 0;
    }

    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
  }

  renderFrame(
    video: HTMLVideoElement,
    mask: Float32Array | null,
    maskW: number,
    maskH: number,
    effect: CameraEffect,
  ) {
    const gl = this.gl;
    const outW = this.canvas.width;
    const outH = this.canvas.height;

    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

    if (mask && maskW > 0 && maskH > 0) {
      this.uploadMask(mask, maskW, maskH);
    }

    gl.bindVertexArray(this.quadVao);

    let mode = 0;
    if (effect.kind === 'blur' && mask) {
      mode = 1;
      this.ensureFboSize(outW, outH);
      const radius = effect.blurRadius;
      const texelX = 1 / this.fboWidth;
      const texelY = 1 / this.fboHeight;

      gl.viewport(0, 0, this.fboWidth, this.fboHeight);

      // Pass 1: Video -> fboA (Horizontal blur)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboA);
      gl.useProgram(this.blurInitProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
      gl.uniform1i(gl.getUniformLocation(this.blurInitProg, 'uTex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.blurInitProg, 'uTexelOffset'), texelX, 0);
      gl.uniform1f(gl.getUniformLocation(this.blurInitProg, 'uBlurRadius'), radius);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Pass 2: fboA -> fboB (Vertical blur)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboB);
      gl.useProgram(this.blurPassProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fboTexA);
      gl.uniform1i(gl.getUniformLocation(this.blurPassProg, 'uTex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.blurPassProg, 'uTexelOffset'), 0, texelY);
      gl.uniform1f(gl.getUniformLocation(this.blurPassProg, 'uBlurRadius'), radius);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Extra pass for strong blur (>= 14px) to keep bokeh smooth without banding
      if (radius >= 14) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboA);
        gl.bindTexture(gl.TEXTURE_2D, this.fboTexB);
        gl.uniform2f(gl.getUniformLocation(this.blurPassProg, 'uTexelOffset'), texelX, 0);
        gl.uniform1f(gl.getUniformLocation(this.blurPassProg, 'uBlurRadius'), radius * 0.85);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboB);
        gl.bindTexture(gl.TEXTURE_2D, this.fboTexA);
        gl.uniform2f(gl.getUniformLocation(this.blurPassProg, 'uTexelOffset'), 0, texelY);
        gl.uniform1f(gl.getUniformLocation(this.blurPassProg, 'uBlurRadius'), radius * 0.85);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    } else if (effect.kind === 'image' && mask) {
      mode = 2;
    }

    // Final composite pass to output canvas
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(this.compositeProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uVideoTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uMaskTex'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, mode === 1 ? this.fboTexB : this.bgTex);
    gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uBgTex'), 2);

    gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uMode'), mode);
    gl.uniform2f(
      gl.getUniformLocation(this.compositeProg, 'uMaskTexel'),
      maskW > 0 ? 1 / maskW : 1 / 256,
      maskH > 0 ? 1 / maskH : 1 / 144,
    );
    gl.uniform2f(
      gl.getUniformLocation(this.compositeProg, 'uOutAspect'),
      outW / Math.max(1, outH),
      this.bgWidth / Math.max(1, this.bgHeight),
    );

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.blurInitProg);
    gl.deleteProgram(this.blurPassProg);
    gl.deleteProgram(this.compositeProg);
    gl.deleteTexture(this.videoTex);
    gl.deleteTexture(this.maskTex);
    gl.deleteTexture(this.bgTex);
    gl.deleteTexture(this.fboTexA);
    gl.deleteTexture(this.fboTexB);
    gl.deleteFramebuffer(this.fboA);
    gl.deleteFramebuffer(this.fboB);
    gl.deleteBuffer(this.quadBuf);
    gl.deleteVertexArray(this.quadVao);
  }
}

class Canvas2DCompositorBackend {
  private ctx: CanvasRenderingContext2D;
  private maskCanvas: HTMLCanvasElement;
  private maskCtx: CanvasRenderingContext2D;
  private fgCanvas: HTMLCanvasElement;
  private fgCtx: CanvasRenderingContext2D;
  private maskImageData: ImageData | null = null;
  private smoothedMask: Float32Array | null = null;
  private bgSource: HTMLCanvasElement | HTMLImageElement | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;

    this.maskCanvas = document.createElement('canvas');
    const mCtx = this.maskCanvas.getContext('2d');
    if (!mCtx) throw new Error('Mask Canvas 2D unavailable');
    this.maskCtx = mCtx;

    this.fgCanvas = document.createElement('canvas');
    const fCtx = this.fgCanvas.getContext('2d');
    if (!fCtx) throw new Error('Foreground Canvas 2D unavailable');
    this.fgCtx = fCtx;
  }

  setBackgroundSource(source: HTMLCanvasElement | HTMLImageElement | null) {
    this.bgSource = source;
  }

  renderFrame(
    video: HTMLVideoElement,
    mask: Float32Array | null,
    maskW: number,
    maskH: number,
    effect: CameraEffect,
  ) {
    const outW = this.canvas.width;
    const outH = this.canvas.height;
    const ctx = this.ctx;

    if (effect.kind === 'none' || !mask || maskW <= 0 || maskH <= 0) {
      ctx.filter = 'none';
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(video, 0, 0, outW, outH);
      return;
    }

    // Update mask ImageData
    if (this.maskCanvas.width !== maskW || this.maskCanvas.height !== maskH) {
      this.maskCanvas.width = maskW;
      this.maskCanvas.height = maskH;
      this.maskImageData = this.maskCtx.createImageData(maskW, maskH);
    }

    const len = maskW * maskH;
    if (!this.smoothedMask || this.smoothedMask.length !== len) {
      this.smoothedMask = new Float32Array(mask);
    } else {
      for (let i = 0; i < len; i++) {
        this.smoothedMask[i] = this.smoothedMask[i]! * 0.35 + mask[i]! * 0.65;
      }
    }

    const data = this.maskImageData!.data;
    for (let i = 0; i < len; i++) {
      const m = this.smoothedMask[i]!;
      // Smoothstep feathering between 0.32 and 0.68
      const t = Math.max(0, Math.min(1, (m - 0.32) / 0.36));
      const alpha = Math.round(t * t * (3 - 2 * t) * 255);
      const offset = i * 4;
      data[offset] = 255;
      data[offset + 1] = 255;
      data[offset + 2] = 255;
      data[offset + 3] = alpha;
    }
    this.maskCtx.putImageData(this.maskImageData!, 0, 0);

    // Prepare foreground cutout on fgCanvas
    if (this.fgCanvas.width !== outW || this.fgCanvas.height !== outH) {
      this.fgCanvas.width = outW;
      this.fgCanvas.height = outH;
    }
    const fgCtx = this.fgCtx;
    fgCtx.clearRect(0, 0, outW, outH);
    fgCtx.globalCompositeOperation = 'source-over';
    fgCtx.filter = 'blur(1.5px)';
    fgCtx.drawImage(this.maskCanvas, 0, 0, outW, outH);
    fgCtx.filter = 'none';
    fgCtx.globalCompositeOperation = 'source-in';
    fgCtx.drawImage(video, 0, 0, outW, outH);

    // Draw background onto output canvas
    ctx.globalCompositeOperation = 'source-over';
    if (effect.kind === 'blur') {
      ctx.filter = `blur(${effect.blurRadius}px)`;
      ctx.drawImage(video, -effect.blurRadius, -effect.blurRadius, outW + effect.blurRadius * 2, outH + effect.blurRadius * 2);
      ctx.filter = 'none';
    } else if (this.bgSource) {
      const srcW =
        this.bgSource instanceof HTMLImageElement ? this.bgSource.naturalWidth : this.bgSource.width;
      const srcH =
        this.bgSource instanceof HTMLImageElement ? this.bgSource.naturalHeight : this.bgSource.height;
      const srcRatio = srcW / Math.max(1, srcH);
      const dstRatio = outW / Math.max(1, outH);
      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      if (srcRatio > dstRatio) {
        sw = srcH * dstRatio;
        sx = (srcW - sw) / 2;
      } else {
        sh = srcW / dstRatio;
        sy = (srcH - sh) / 2;
      }
      ctx.drawImage(this.bgSource, sx, sy, sw, sh, 0, 0, outW, outH);
    } else {
      ctx.drawImage(video, 0, 0, outW, outH);
    }

    // Composite foreground person over background
    ctx.drawImage(this.fgCanvas, 0, 0, outW, outH);
  }

  dispose() {
    this.maskImageData = null;
    this.smoothedMask = null;
  }
}

export class CameraFrameCompositor {
  private backend: WebGL2CompositorBackend | Canvas2DCompositorBackend;

  constructor(canvas: HTMLCanvasElement) {
    try {
      this.backend = new WebGL2CompositorBackend(canvas);
    } catch {
      this.backend = new Canvas2DCompositorBackend(canvas);
    }
  }

  setBackgroundSource(source: HTMLCanvasElement | HTMLImageElement | null) {
    this.backend.setBackgroundSource(source);
  }

  renderFrame(
    video: HTMLVideoElement,
    mask: Float32Array | null,
    maskW: number,
    maskH: number,
    effect: CameraEffect,
  ) {
    this.backend.renderFrame(video, mask, maskW, maskH, effect);
  }

  dispose() {
    this.backend.dispose();
  }
}
