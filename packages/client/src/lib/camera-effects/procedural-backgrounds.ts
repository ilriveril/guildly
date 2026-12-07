'use client';

export type PresetBackgroundId =
  | 'cyberpunk-loft'
  | 'nebula-observatory'
  | 'midnight-studio'
  | 'aurora-horizon'
  | 'executive-library'
  | 'minimal-slate';

export interface PresetBackgroundMeta {
  id: PresetBackgroundId;
  name: string;
  tag: string;
  accent: string;
}

export const PRESET_BACKGROUNDS: readonly PresetBackgroundMeta[] = [
  {
    id: 'cyberpunk-loft',
    name: 'Cyberpunk Loft',
    tag: 'Neon Skyline',
    accent: '#22d3ee',
  },
  {
    id: 'nebula-observatory',
    name: 'Nebula Observatory',
    tag: 'Deep Space',
    accent: '#a855f7',
  },
  {
    id: 'midnight-studio',
    name: 'Midnight Studio',
    tag: 'Acoustic Warmth',
    accent: '#f59e0b',
  },
  {
    id: 'aurora-horizon',
    name: 'Aurora Horizon',
    tag: 'Northern Lights',
    accent: '#34d399',
  },
  {
    id: 'executive-library',
    name: 'Executive Library',
    tag: 'Warm Study',
    accent: '#fb923c',
  },
  {
    id: 'minimal-slate',
    name: 'Minimal Slate',
    tag: 'Studio Backdrop',
    accent: '#94a3b8',
  },
] as const;

export function isPresetBackgroundId(id: string): id is PresetBackgroundId {
  return PRESET_BACKGROUNDS.some((b) => b.id === id);
}

const canvasCache = new Map<string, HTMLCanvasElement>();
const thumbCache = new Map<PresetBackgroundId, string>();

/** Deterministic pseudo-random generator for reproducible procedural textures. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawCyberpunkLoft(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const rand = mulberry32(101);
  // Night sky gradient
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#04091a');
  sky.addColorStop(0.52, '#0d1033');
  sky.addColorStop(1, '#1a0a2e');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Ambient cyan & magenta city glow
  const glowLeft = ctx.createRadialGradient(w * 0.22, h * 0.45, 20, w * 0.22, h * 0.45, w * 0.45);
  glowLeft.addColorStop(0, 'rgba(6, 182, 212, 0.34)');
  glowLeft.addColorStop(1, 'rgba(6, 182, 212, 0)');
  ctx.fillStyle = glowLeft;
  ctx.fillRect(0, 0, w, h);

  const glowRight = ctx.createRadialGradient(w * 0.78, h * 0.42, 20, w * 0.78, h * 0.42, w * 0.48);
  glowRight.addColorStop(0, 'rgba(236, 72, 153, 0.30)');
  glowRight.addColorStop(1, 'rgba(236, 72, 153, 0)');
  ctx.fillStyle = glowRight;
  ctx.fillRect(0, 0, w, h);

  // Distant skyscraper silhouettes + lit neon windows
  const buildingCount = 22;
  for (let i = 0; i < buildingCount; i++) {
    const bw = w * (0.045 + rand() * 0.055);
    const bx = (i / buildingCount) * w - w * 0.02;
    const bh = h * (0.28 + rand() * 0.44);
    const by = h * 0.74 - bh;
    ctx.fillStyle = i % 2 === 0 ? '#070b1e' : '#0a0e24';
    ctx.fillRect(bx, by, bw, bh + h * 0.26);

    // Roof neon accent strip
    if (rand() > 0.45) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(34, 211, 238, 0.75)' : 'rgba(244, 114, 182, 0.75)';
      ctx.fillRect(bx + 2, by, bw - 4, 3);
    }

    // Lit window grid
    const cols = Math.max(2, Math.floor(bw / 14));
    const rows = Math.max(4, Math.floor(bh / 16));
    for (let r = 1; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (rand() > 0.62) {
          const isCyan = rand() > 0.45;
          ctx.fillStyle = isCyan
            ? `rgba(34, 211, 238, ${0.18 + rand() * 0.45})`
            : `rgba(244, 114, 182, ${0.18 + rand() * 0.4})`;
          ctx.fillRect(bx + 5 + c * ((bw - 10) / cols), by + 8 + r * 14, 5, 6);
        }
      }
    }
  }

  // Loft window mullions & warm interior floor reflection
  const floorGrad = ctx.createLinearGradient(0, h * 0.72, 0, h);
  floorGrad.addColorStop(0, 'rgba(10, 14, 30, 0.92)');
  floorGrad.addColorStop(1, '#05070e');
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, h * 0.72, w, h * 0.28);

  // Subtle holographic perspective grid on floor
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.16)';
  ctx.lineWidth = 1.2;
  for (let i = -8; i <= 8; i++) {
    ctx.beginPath();
    ctx.moveTo(w * 0.5 + i * 38, h * 0.72);
    ctx.lineTo(w * 0.5 + i * 130, h);
    ctx.stroke();
  }
  for (let y = h * 0.75; y < h; y += 22) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Steel loft window framing
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
  ctx.lineWidth = 14;
  ctx.strokeRect(0, 0, w, h * 0.72);
  ctx.lineWidth = 10;
  for (const xFrac of [0.22, 0.78]) {
    ctx.beginPath();
    ctx.moveTo(w * xFrac, 0);
    ctx.lineTo(w * xFrac, h * 0.72);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(0, h * 0.36);
  ctx.lineTo(w, h * 0.36);
  ctx.stroke();
}

function drawNebulaObservatory(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const rand = mulberry32(202);
  const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 40, w * 0.5, h * 0.5, w * 0.7);
  bg.addColorStop(0, '#130b2d');
  bg.addColorStop(0.55, '#09071a');
  bg.addColorStop(1, '#03040b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Layered nebula clouds
  const clouds = [
    { x: 0.28, y: 0.38, r: 0.38, color: 'rgba(168, 85, 247, 0.28)' },
    { x: 0.72, y: 0.35, r: 0.42, color: 'rgba(6, 182, 212, 0.22)' },
    { x: 0.5, y: 0.62, r: 0.36, color: 'rgba(236, 72, 153, 0.16)' },
    { x: 0.18, y: 0.72, r: 0.3, color: 'rgba(59, 130, 246, 0.18)' },
  ];
  for (const c of clouds) {
    const g = ctx.createRadialGradient(w * c.x, h * c.y, 10, w * c.x, h * c.y, w * c.r);
    g.addColorStop(0, c.color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  // Starfield
  for (let i = 0; i < 240; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const r = 0.6 + rand() * 1.9;
    const alpha = 0.25 + rand() * 0.75;
    ctx.fillStyle =
      rand() > 0.82
        ? `rgba(165, 243, 252, ${alpha})`
        : rand() > 0.7
          ? `rgba(216, 180, 254, ${alpha})`
          : `rgba(255, 255, 255, ${alpha})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Distant ringed planet on upper-right
  const px = w * 0.82;
  const py = h * 0.24;
  const pr = h * 0.085;
  const planetGrad = ctx.createLinearGradient(px - pr, py - pr, px + pr, py + pr);
  planetGrad.addColorStop(0, '#67e8f9');
  planetGrad.addColorStop(0.55, '#4338ca');
  planetGrad.addColorStop(1, '#09071a');
  ctx.fillStyle = planetGrad;
  ctx.beginPath();
  ctx.arc(px, py, pr, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(-0.32);
  ctx.strokeStyle = 'rgba(165, 243, 252, 0.38)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.ellipse(0, 0, pr * 1.9, pr * 0.42, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Observatory dome rim vignette
  const rim = ctx.createRadialGradient(w * 0.5, h * 0.5, h * 0.35, w * 0.5, h * 0.5, w * 0.66);
  rim.addColorStop(0, 'rgba(0,0,0,0)');
  rim.addColorStop(1, 'rgba(2, 4, 12, 0.72)');
  ctx.fillStyle = rim;
  ctx.fillRect(0, 0, w, h);
}

function drawMidnightStudio(ctx: CanvasRenderingContext2D, w: number, h: number) {
  // Deep charcoal studio backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#0f1219');
  bg.addColorStop(1, '#07090d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Acoustic wood/charcoal vertical slats on left and right wings
  const slatW = 18;
  const gap = 10;
  for (let x = 0; x < w; x += slatW + gap) {
    const isCenter = x > w * 0.28 && x < w * 0.72;
    ctx.fillStyle = isCenter ? '#11151f' : '#161b26';
    ctx.fillRect(x, 0, slatW, h);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
    ctx.fillRect(x, 0, 2, h);
  }

  // Warm amber architectural LED strip light behind left & right acoustic panels
  for (const xFrac of [0.27, 0.73]) {
    const gx = w * xFrac;
    const ledGlow = ctx.createRadialGradient(gx, h * 0.48, 8, gx, h * 0.48, w * 0.24);
    ledGlow.addColorStop(0, 'rgba(245, 158, 11, 0.32)');
    ledGlow.addColorStop(0.5, 'rgba(217, 119, 6, 0.12)');
    ledGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = ledGlow;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(251, 191, 36, 0.78)';
    ctx.fillRect(gx - 2, h * 0.08, 4, h * 0.84);
  }

  // Subtle cool indigo key glow in upper center
  const indigoGlow = ctx.createRadialGradient(w * 0.5, h * 0.28, 20, w * 0.5, h * 0.28, w * 0.42);
  indigoGlow.addColorStop(0, 'rgba(99, 102, 241, 0.22)');
  indigoGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = indigoGlow;
  ctx.fillRect(0, 0, w, h);
}

function drawAuroraHorizon(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const rand = mulberry32(404);
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#020b16');
  sky.addColorStop(0.6, '#061c2c');
  sky.addColorStop(1, '#04101a');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Stars
  for (let i = 0; i < 160; i++) {
    ctx.fillStyle = `rgba(255, 255, 255, ${0.2 + rand() * 0.65})`;
    ctx.beginPath();
    ctx.arc(rand() * w, rand() * h * 0.68, 0.5 + rand() * 1.3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Aurora ribbons
  const ribbons = [
    { y0: h * 0.34, y1: h * 0.18, c1: 'rgba(16, 185, 129, 0.42)', c2: 'rgba(6, 182, 212, 0.0)' },
    { y0: h * 0.42, y1: h * 0.26, c1: 'rgba(52, 211, 153, 0.34)', c2: 'rgba(139, 92, 246, 0.0)' },
    { y0: h * 0.28, y1: h * 0.12, c1: 'rgba(45, 212, 191, 0.28)', c2: 'rgba(16, 185, 129, 0.0)' },
  ];
  for (const r of ribbons) {
    const grad = ctx.createLinearGradient(0, r.y1, 0, r.y0 + h * 0.2);
    grad.addColorStop(0, r.c2);
    grad.addColorStop(0.45, r.c1);
    grad.addColorStop(1, r.c2);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, r.y0);
    ctx.bezierCurveTo(w * 0.28, r.y1, w * 0.62, r.y0 + 70, w, r.y1 + 20);
    ctx.lineTo(w, r.y0 + h * 0.22);
    ctx.bezierCurveTo(w * 0.62, r.y0 + h * 0.26, w * 0.28, r.y1 + h * 0.18, 0, r.y0 + h * 0.22);
    ctx.closePath();
    ctx.fill();
  }

  // Layered mountain silhouettes
  const layers = [
    { baseY: h * 0.78, amp: h * 0.14, color: '#071c28', seed: 11 },
    { baseY: h * 0.85, amp: h * 0.1, color: '#04121b', seed: 23 },
    { baseY: h * 0.92, amp: h * 0.06, color: '#020a10', seed: 37 },
  ];
  for (const layer of layers) {
    const mRand = mulberry32(layer.seed);
    ctx.fillStyle = layer.color;
    ctx.beginPath();
    ctx.moveTo(0, h);
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const px = (i / steps) * w;
      const py = layer.baseY - mRand() * layer.amp;
      ctx.lineTo(px, py);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  }
}

function drawExecutiveLibrary(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const rand = mulberry32(505);
  // Warm mahogany backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#1e140e');
  bg.addColorStop(0.6, '#140d09');
  bg.addColorStop(1, '#0b0705');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Bookshelf bays + warm wood dividers
  const shelfRows = 4;
  const shelfH = h / shelfRows;
  const bookPalette = ['#5c2b29', '#2b4555', '#4f3a24', '#384b36', '#6b4226', '#332d4a'];

  for (let row = 0; row < shelfRows; row++) {
    const sy = row * shelfH;
    let bx = 24;
    while (bx < w - 36) {
      if (rand() > 0.88) {
        bx += 28 + rand() * 36;
        continue;
      }
      const bw = 14 + rand() * 18;
      const bh = shelfH * (0.58 + rand() * 0.24);
      ctx.fillStyle = bookPalette[Math.floor(rand() * bookPalette.length)]!;
      ctx.fillRect(bx, sy + shelfH - 14 - bh, bw - 2, bh);
      // Subtle gold spine line
      if (rand() > 0.55) {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.28)';
        ctx.fillRect(bx + 2, sy + shelfH - 14 - bh + 12, bw - 6, 2);
      }
      bx += bw;
    }

    // Horizontal wood shelf plank
    ctx.fillStyle = '#2d1c12';
    ctx.fillRect(0, sy + shelfH - 14, w, 14);
    ctx.fillStyle = 'rgba(255, 214, 153, 0.08)';
    ctx.fillRect(0, sy + shelfH - 14, w, 2);
  }

  // Vertical pillars
  for (const xFrac of [0.24, 0.76]) {
    ctx.fillStyle = '#24160e';
    ctx.fillRect(w * xFrac - 10, 0, 20, h);
  }

  // Warm sconce bokeh & soft depth vignette (naturally feels out-of-focus)
  for (const xFrac of [0.16, 0.84]) {
    const lamp = ctx.createRadialGradient(w * xFrac, h * 0.34, 8, w * xFrac, h * 0.34, w * 0.28);
    lamp.addColorStop(0, 'rgba(251, 146, 60, 0.35)');
    lamp.addColorStop(0.5, 'rgba(245, 158, 11, 0.12)');
    lamp.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = lamp;
    ctx.fillRect(0, 0, w, h);
  }

  const vignette = ctx.createRadialGradient(w * 0.5, h * 0.5, h * 0.25, w * 0.5, h * 0.5, w * 0.65);
  vignette.addColorStop(0, 'rgba(10, 6, 4, 0.22)');
  vignette.addColorStop(1, 'rgba(6, 4, 2, 0.78)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);
}

function drawMinimalSlate(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#131822');
  bg.addColorStop(0.5, '#1b2230');
  bg.addColorStop(1, '#0e131c');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Soft studio key light halo
  const halo = ctx.createRadialGradient(w * 0.5, h * 0.42, 20, w * 0.5, h * 0.42, w * 0.52);
  halo.addColorStop(0, 'rgba(148, 163, 184, 0.22)');
  halo.addColorStop(0.55, 'rgba(100, 116, 139, 0.08)');
  halo.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  // Subtle architectural panel seams
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
  ctx.lineWidth = 1.5;
  for (let x = w * 0.16; x < w; x += w * 0.17) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = h * 0.25; y < h; y += h * 0.25) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Soft accent rim curve
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 1.15, h * 0.92, Math.PI * 1.15, Math.PI * 1.85);
  ctx.stroke();
}

function paintProceduralBackground(
  id: PresetBackgroundId,
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
) {
  switch (id) {
    case 'cyberpunk-loft':
      drawCyberpunkLoft(ctx, w, h);
      break;
    case 'nebula-observatory':
      drawNebulaObservatory(ctx, w, h);
      break;
    case 'midnight-studio':
      drawMidnightStudio(ctx, w, h);
      break;
    case 'aurora-horizon':
      drawAuroraHorizon(ctx, w, h);
      break;
    case 'executive-library':
      drawExecutiveLibrary(ctx, w, h);
      break;
    case 'minimal-slate':
      drawMinimalSlate(ctx, w, h);
      break;
  }
}

export function getProceduralBackgroundCanvas(
  id: PresetBackgroundId,
  width = 1280,
  height = 720,
): HTMLCanvasElement {
  const key = `${id}:${width}x${height}`;
  const cached = canvasCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    paintProceduralBackground(id, ctx, width, height);
  }
  canvasCache.set(key, canvas);
  return canvas;
}

export function getProceduralBackgroundThumbnail(id: PresetBackgroundId): string {
  const existing = thumbCache.get(id);
  if (existing) return existing;

  const canvas = getProceduralBackgroundCanvas(id, 320, 180);
  const url = canvas.toDataURL('image/jpeg', 0.85);
  thumbCache.set(id, url);
  return url;
}
