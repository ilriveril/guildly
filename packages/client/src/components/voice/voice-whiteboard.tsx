'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_GUILD_LIMITS,
  type WhiteboardStroke,
  type WhiteboardStrokePoint,
  type WhiteboardTextBox,
  type WhiteboardTool,
} from '@guildly/shared';
import { useGuildStore } from '@/stores/guild-store';
import { voiceController } from '@/lib/webrtc-manager';
import { api } from '@/lib/api';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';

const VIRTUAL_WIDTH = 1920;
const VIRTUAL_HEIGHT = 1080;

const PRESET_COLORS = [
  { hex: '#ffffff', name: 'White' },
  { hex: '#ef4444', name: 'Red' },
  { hex: '#f97316', name: 'Orange' },
  { hex: '#eab308', name: 'Yellow' },
  { hex: '#22c55e', name: 'Green' },
  { hex: '#06b6d4', name: 'Cyan' },
  { hex: '#3b82f6', name: 'Blue' },
  { hex: '#a855f7', name: 'Purple' },
  { hex: '#ec4899', name: 'Pink' },
  { hex: '#000000', name: 'Black' },
] as const;

const PRESET_SIZES = [
  { label: 'Fine', size: 2, penPx: 4, pencilStroke: 1.3, highlighterWidth: 3.5, eraserPx: 6 },
  { label: 'Medium', size: 6, penPx: 7, pencilStroke: 2.3, highlighterWidth: 6, eraserPx: 9 },
  { label: 'Thick', size: 14, penPx: 11, pencilStroke: 3.6, highlighterWidth: 9.5, eraserPx: 13 },
  { label: 'Max', size: 28, penPx: 15, pencilStroke: 5.2, highlighterWidth: 13, eraserPx: 17 },
] as const;

const PRESET_FONT_SIZES = [
  { label: 'Small', size: 20, previewPx: 10 },
  { label: 'Medium', size: 32, previewPx: 12 },
  { label: 'Large', size: 48, previewPx: 14 },
  { label: 'Extra Large', size: 72, previewPx: 17 },
] as const;

function getLivePreviewProps(size: number) {
  const t = Math.max(0, Math.min(1, (size - 1) / 44));
  return {
    penPx: Math.round((3 + t * 14) * 10) / 10,
    pencilStroke: Math.round((1.1 + t * 4.5) * 10) / 10,
    highlighterWidth: Math.round((3 + t * 11) * 10) / 10,
    eraserPx: Math.round((5 + t * 14) * 10) / 10,
  };
}

function BrushShapePreview({
  tool,
  color,
  penPx,
  pencilStroke,
  highlighterWidth,
  eraserPx,
}: {
  tool: WhiteboardTool;
  color: string;
  penPx: number;
  pencilStroke: number;
  highlighterWidth: number;
  eraserPx: number;
}) {
  const isBlack = color.toLowerCase() === '#000000';

  if (tool === 'eraser') {
    return (
      <span
        aria-hidden="true"
        className="rounded-full border-[1.5px] border-dashed border-white/85 bg-white/10 shrink-0"
        style={{ width: eraserPx, height: eraserPx }}
      />
    );
  }

  if (tool === 'highlighter') {
    return (
      <svg className="w-4.5 h-4.5 shrink-0" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        {isBlack && (
          <line
            x1="5"
            y1="15"
            x2="15"
            y2="5"
            stroke="rgba(255,255,255,0.45)"
            strokeWidth={highlighterWidth + 2}
            strokeLinecap="square"
          />
        )}
        <line
          x1="5"
          y1="15"
          x2="15"
          y2="5"
          stroke={color}
          strokeOpacity={isBlack ? 0.75 : 0.6}
          strokeWidth={highlighterWidth}
          strokeLinecap="square"
        />
      </svg>
    );
  }

  if (tool === 'pencil') {
    return (
      <svg className="w-4.5 h-4.5 shrink-0" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        {isBlack && (
          <line
            x1="4"
            y1="16"
            x2="16"
            y2="4"
            stroke="rgba(255,255,255,0.45)"
            strokeWidth={pencilStroke + 1.5}
            strokeLinecap="round"
          />
        )}
        <line
          x1="4"
          y1="16"
          x2="16"
          y2="4"
          stroke={color}
          strokeOpacity={0.9}
          strokeWidth={pencilStroke}
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`rounded-full shrink-0 border ${isBlack ? 'border-white/55' : 'border-white/25'}`}
      style={{
        width: penPx,
        height: penPx,
        backgroundColor: color,
      }}
    />
  );
}

const TOOLBAR_TOOLS: Array<{
  id: WhiteboardTool | 'text';
  label: string;
  title: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'pen',
    label: 'Pen',
    title: 'Solid Pen',
    icon: (
      <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m12 19 7-7 3 3-7 7-3-3z" />
        <path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
        <path d="m2 2 7.586 7.586" />
        <circle cx="11" cy="11" r="2" />
      </svg>
    ),
  },
  {
    id: 'pencil',
    label: 'Pencil',
    title: 'Fine Pencil',
    icon: (
      <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
        <path d="m15 5 4 4" />
      </svg>
    ),
  },
  {
    id: 'highlighter',
    label: 'Highlighter',
    title: 'Semi-transparent Highlighter',
    icon: (
      <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m9 11-6 6v3h9l3-3" />
        <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
      </svg>
    ),
  },
  {
    id: 'eraser',
    label: 'Eraser',
    title: 'Eraser',
    icon: (
      <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
        <path d="M22 21H7" />
        <path d="m5 11 9 9" />
      </svg>
    ),
  },
  {
    id: 'text',
    label: 'Text Box',
    title: 'Transparent Text Box',
    icon: (
      <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="4 7 4 4 20 4 20 7" />
        <line x1="9" y1="20" x2="15" y2="20" />
        <line x1="12" y1="4" x2="12" y2="20" />
      </svg>
    ),
  },
];

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function VoiceWhiteboard({ channelId }: { channelId: string }) {
  const self = useGuildStore((s) => s.self);
  const voiceWhiteboards = useGuildStore((s) => s.voiceWhiteboards);
  const whiteboardState = voiceWhiteboards[channelId];

  const strokes = useMemo(() => whiteboardState?.strokes ?? [], [whiteboardState?.strokes]);
  const texts = whiteboardState?.texts ?? [];
  const backgroundUrl = whiteboardState?.backgroundUrl ?? null;

  // Tools & Styling State
  const [tool, setTool] = useState<WhiteboardTool | 'text'>('pen');
  const [color, setColor] = useState<string>('#ffffff');
  const [size, setSize] = useState<number>(6);
  const [fontSize, setFontSize] = useState<number>(32);
  const [uploadingBg, setUploadingBg] = useState(false);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [newTextDraft, setNewTextDraft] = useState<{
    id: string;
    x: number;
    y: number;
    text: string;
    color: string;
    fontSize: number;
  } | null>(null);

  // Clear menu & confirmation modal state
  const [clearMenuOpen, setClearMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState<'drawings' | 'picture' | null>(null);
  const clearMenuRef = useRef<HTMLDivElement | null>(null);

  // Layout & Container measurement
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageAreaRef = useRef<HTMLDivElement | null>(null);
  const [canvasDisplaySize, setCanvasDisplaySize] = useState({ width: 0, height: 0 });

  // References
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bgImageRef = useRef<HTMLImageElement | null>(null);
  const drawingsBufferRef = useRef<HTMLCanvasElement | null>(null);

  // Active & Pending strokes tracking (optimistic storage eliminates eraser/draw flash on pointer release)
  const isDrawingRef = useRef(false);
  const currentPointsRef = useRef<WhiteboardStrokePoint[]>([]);
  const [localActiveStroke, setLocalActiveStroke] = useState<WhiteboardStroke | null>(null);
  const [pendingStrokes, setPendingStrokes] = useState<WhiteboardStroke[]>([]);
  const [pendingTexts, setPendingTexts] = useState<WhiteboardTextBox[]>([]);

  // Dynamic cursor position tracking
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; visible: boolean }>({
    x: 0,
    y: 0,
    visible: false,
  });

  // Fullscreen state
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Close Clear Dropdown on click outside
  useEffect(() => {
    if (!clearMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (clearMenuRef.current && !clearMenuRef.current.contains(e.target as Node)) {
        setClearMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleClickOutside);
    return () => document.removeEventListener('pointerdown', handleClickOutside);
  }, [clearMenuOpen]);

  // Close Confirmation Modal on Escape key
  useEffect(() => {
    if (!confirmClear) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfirmClear(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmClear]);

  // Reconcile pending strokes and texts once confirmed by the server
  useEffect(() => {
    if (!whiteboardState) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const now = Date.now();
      const serverStrokeIds = new Set(whiteboardState.strokes.map((s) => s.id));
      setPendingStrokes((prev) =>
        prev.filter((p) => !serverStrokeIds.has(p.id) && now - p.createdAt < 10000),
      );

      const serverTextIds = new Set(whiteboardState.texts.map((t) => t.id));
      setPendingTexts((prev) =>
        prev.filter((p) => !serverTextIds.has(p.id) && now - p.createdAt < 10000),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [whiteboardState]);

  // Dynamically compute exact 16:9 canvas dimensions matching available space with ZERO letterbox distortion
  useEffect(() => {
    const el = stageAreaRef.current;
    if (!el) return;

    const measure = () => {
      const clientW = el.clientWidth;
      const clientH = el.clientHeight;
      if (clientW <= 0 || clientH <= 0) return;

      const targetRatio = VIRTUAL_WIDTH / VIRTUAL_HEIGHT;
      const currentRatio = clientW / clientH;

      let w: number;
      let h: number;

      if (currentRatio > targetRatio) {
        // Limited by container height
        h = clientH;
        w = Math.floor(clientH * targetRatio);
      } else {
        // Limited by container width
        w = clientW;
        h = Math.floor(clientW / targetRatio);
      }

      setCanvasDisplaySize({ width: w, height: h });
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isFullscreen]);

  // Main render routine for background & strokes
  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Clear canvas
    ctx.clearRect(0, 0, VIRTUAL_WIDTH, VIRTUAL_HEIGHT);

    // 1. Draw Background Image
    if (bgImageRef.current) {
      const img = bgImageRef.current;
      const imgRatio = img.width / img.height;
      const canvasRatio = VIRTUAL_WIDTH / VIRTUAL_HEIGHT;
      let drawW = VIRTUAL_WIDTH;
      let drawH = VIRTUAL_HEIGHT;
      let offsetX = 0;
      let offsetY = 0;

      if (imgRatio > canvasRatio) {
        drawW = VIRTUAL_WIDTH;
        drawH = VIRTUAL_WIDTH / imgRatio;
        offsetY = (VIRTUAL_HEIGHT - drawH) / 2;
      } else {
        drawH = VIRTUAL_HEIGHT;
        drawW = VIRTUAL_HEIGHT * imgRatio;
        offsetX = (VIRTUAL_WIDTH - drawW) / 2;
      }

      ctx.save();
      ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
      ctx.restore();
    }

    // 2. Render all strokes onto the offscreen drawings buffer
    // This isolates destination-out erasing to drawings only, preserving background image underneath!
    if (!drawingsBufferRef.current && typeof document !== 'undefined') {
      const buf = document.createElement('canvas');
      buf.width = VIRTUAL_WIDTH;
      buf.height = VIRTUAL_HEIGHT;
      drawingsBufferRef.current = buf;
    }
    const buf = drawingsBufferRef.current;
    if (!buf) return;
    const bCtx = buf.getContext('2d');
    if (!bCtx) return;

    bCtx.clearRect(0, 0, VIRTUAL_WIDTH, VIRTUAL_HEIGHT);

    // Combine confirmed server strokes with optimistic pending strokes
    const serverStrokeIds = new Set(strokes.map((s) => s.id));
    const activePending = pendingStrokes.filter((p) => !serverStrokeIds.has(p.id));
    const allStrokes = [...strokes, ...activePending];
    if (localActiveStroke) {
      allStrokes.push(localActiveStroke);
    }

    for (const s of allStrokes) {
      if (s.points.length === 0) continue;

      bCtx.save();
      if (s.tool === 'eraser') {
        bCtx.globalCompositeOperation = 'destination-out';
        bCtx.lineCap = 'round';
        bCtx.lineJoin = 'round';
        bCtx.lineWidth = s.size * 2.5;
        bCtx.strokeStyle = 'rgba(0,0,0,1)';
      } else if (s.tool === 'highlighter') {
        bCtx.globalCompositeOperation = 'source-over';
        bCtx.globalAlpha = 0.35;
        bCtx.lineCap = 'square';
        bCtx.lineJoin = 'bevel';
        bCtx.lineWidth = s.size * 2.8;
        bCtx.strokeStyle = s.color;
      } else if (s.tool === 'pencil') {
        bCtx.globalCompositeOperation = 'source-over';
        bCtx.globalAlpha = 0.85;
        bCtx.lineCap = 'round';
        bCtx.lineJoin = 'round';
        bCtx.lineWidth = Math.max(1, s.size * 0.4);
        bCtx.strokeStyle = s.color;
      } else {
        // Standard pen
        bCtx.globalCompositeOperation = 'source-over';
        bCtx.lineCap = 'round';
        bCtx.lineJoin = 'round';
        bCtx.lineWidth = s.size;
        bCtx.strokeStyle = s.color;
      }

      bCtx.beginPath();
      const first = s.points[0];
      if (first) {
        bCtx.moveTo(first.x, first.y);
        if (s.points.length === 1) {
          bCtx.lineTo(first.x + 0.1, first.y + 0.1);
        } else {
          for (let i = 1; i < s.points.length; i++) {
            const pt = s.points[i];
            if (pt) bCtx.lineTo(pt.x, pt.y);
          }
        }
      }
      bCtx.stroke();
      bCtx.restore();
    }

    // 3. Composite drawings buffer cleanly over the background on the visible canvas
    ctx.drawImage(buf, 0, 0);
  }, [strokes, pendingStrokes, localActiveStroke]);

  // Load and cache background image
  useEffect(() => {
    if (!backgroundUrl) {
      bgImageRef.current = null;
      renderCanvas();
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = backgroundUrl;
    img.onload = () => {
      bgImageRef.current = img;
      renderCanvas();
    };
    img.onerror = () => {
      bgImageRef.current = null;
      renderCanvas();
    };
  }, [backgroundUrl, renderCanvas]);

  // Request sync on mount if channel whiteboard is not loaded
  useEffect(() => {
    if (!whiteboardState) {
      voiceController.sendWhiteboardAction(channelId, { action: 'sync_request' });
    }
  }, [channelId, whiteboardState]);

  // Re-render synchronously before browser paint to prevent any flicker
  useIsomorphicLayoutEffect(() => {
    renderCanvas();
  }, [renderCanvas]);

  // Convert client viewport coordinates into virtual 1920x1080 coordinates with exact scaling
  const getCanvasCoordinates = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = VIRTUAL_WIDTH / rect.width;
    const scaleY = VIRTUAL_HEIGHT / rect.height;
    const x = Math.max(0, Math.min(VIRTUAL_WIDTH, (e.clientX - rect.left) * scaleX));
    const y = Math.max(0, Math.min(VIRTUAL_HEIGHT, (e.clientY - rect.top) * scaleY));
    return {
      x: Math.round(x),
      y: Math.round(y),
    };
  };

  // Track dynamic cursor position in screen space relative to canvas
  const updatePointerCursor = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    setCursorPos({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      visible: true,
    });
  };

  // Commit text box additions (defined before handlePointerDown to satisfy React Compiler)
  const handleCommitNewText = () => {
    if (!newTextDraft) return;
    const trimmed = newTextDraft.text.trim();
    if (trimmed) {
      const nowTs = Date.now();
      const completedText: WhiteboardTextBox = {
        id: newTextDraft.id,
        x: newTextDraft.x,
        y: newTextDraft.y,
        text: trimmed,
        color: newTextDraft.color,
        fontSize: newTextDraft.fontSize,
        userId: self?.id ?? 'me',
        userName: self?.displayName ?? 'Me',
        createdAt: nowTs,
        updatedAt: nowTs,
      };
      setPendingTexts((prev) => [...prev, completedText]);

      voiceController.sendWhiteboardAction(channelId, {
        action: 'add_text',
        text: {
          id: newTextDraft.id,
          x: newTextDraft.x,
          y: newTextDraft.y,
          text: trimmed,
          color: newTextDraft.color,
          fontSize: newTextDraft.fontSize,
        },
      });
    }
    setNewTextDraft(null);
  };

  // Pointer Handlers for drawing
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return; // Only primary mouse button or touch

    updatePointerCursor(e);
    const coords = getCanvasCoordinates(e);

    if (tool === 'text') {
      // Commit previous draft if non-empty
      if (newTextDraft && newTextDraft.text.trim()) {
        handleCommitNewText();
      }

      // Spawn new text composer right at the clicked coordinates
      const newId = `txt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setNewTextDraft({
        id: newId,
        x: coords.x,
        y: coords.y,
        text: '',
        color,
        fontSize,
      });
      return;
    }

    // Set pointer capture so stroke continues smoothly if pointer leaves canvas bounds
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if setPointerCapture unsupported
    }
    isDrawingRef.current = true;
    currentPointsRef.current = [coords];

    setLocalActiveStroke({
      id: `stroke-active-${Date.now()}`,
      tool,
      color,
      size,
      points: [coords],
      userId: self?.id ?? 'me',
      userName: self?.displayName ?? 'Me',
      createdAt: Date.now(),
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    updatePointerCursor(e);
    if (!isDrawingRef.current) return;
    const coords = getCanvasCoordinates(e);
    const pts = currentPointsRef.current;
    const last = pts[pts.length - 1];

    // Throttle duplicate/extremely close points for optimal performance
    if (last && Math.hypot(last.x - coords.x, last.y - coords.y) < 2) {
      return;
    }

    pts.push(coords);
    setLocalActiveStroke((prev) => (prev ? { ...prev, points: [...pts] } : null));
  };

  const handlePointerEnter = (e: React.PointerEvent<HTMLCanvasElement>) => {
    updatePointerCursor(e);
  };

  const handlePointerLeave = () => {
    setCursorPos((prev) => ({ ...prev, visible: false }));
  };

  const handlePointerUp = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;

    if (e) {
      updatePointerCursor(e);
      const coords = getCanvasCoordinates(e);
      const pts = currentPointsRef.current;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(last.x - coords.x, last.y - coords.y) >= 2) {
        pts.push(coords);
      }
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Pointer capture may have already been released
      }
    }

    const pts = currentPointsRef.current;

    if (pts.length > 0 && tool !== 'text') {
      const strokeId = `wb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const completedStroke: WhiteboardStroke = {
        id: strokeId,
        tool,
        color,
        size,
        points: [...pts],
        userId: self?.id ?? 'me',
        userName: self?.displayName ?? 'Me',
        createdAt: Date.now(),
      };

      // Keep stroke optimistically in pendingStrokes so the erased part NEVER flashes before the server response!
      setPendingStrokes((prev) => [...prev, completedStroke]);
      setLocalActiveStroke(null);

      voiceController.sendWhiteboardAction(channelId, {
        action: 'add_stroke',
        stroke: {
          id: strokeId,
          tool,
          color,
          size,
          points: pts,
        },
      });
    } else {
      setLocalActiveStroke(null);
    }

    currentPointsRef.current = [];
  };

  // Update existing text
  const handleUpdateText = (id: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) {
      setPendingTexts((prev) => prev.filter((t) => t.id !== id));
      voiceController.sendWhiteboardAction(channelId, { action: 'delete_text', id });
    } else {
      setPendingTexts((prev) =>
        prev.map((t) => (t.id === id ? { ...t, text: trimmed, updatedAt: Date.now() } : t)),
      );
      voiceController.sendWhiteboardAction(channelId, {
        action: 'update_text',
        id,
        text: trimmed,
      });
    }
    setEditingTextId(null);
  };

  // Background picture upload handler
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const maxAttachmentMb =
      useGuildStore.getState().guild?.limits?.maxAttachmentMb ??
      DEFAULT_GUILD_LIMITS.maxAttachmentMb;
    if (file.size > maxAttachmentMb * 1024 * 1024) {
      console.error(`Whiteboard background exceeds ${maxAttachmentMb} MB limit`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setUploadingBg(true);
    try {
      const reader = new FileReader();
      const base64Promise = new Promise<string>((resolve, reject) => {
        reader.onload = () => {
          const res = reader.result as string;
          const base64 = res.split(',')[1] ?? '';
          resolve(base64);
        };
        reader.onerror = reject;
      });
      reader.readAsDataURL(file);
      const dataBase64 = await base64Promise;

      const uploadRes = await api.post<{ attachment: { url: string } }>(
        `/api/channels/${channelId}/attachments`,
        {
          filename: file.name,
          mimeType: file.type || 'image/png',
          dataBase64,
        },
      );

      voiceController.sendWhiteboardAction(channelId, {
        action: 'set_background',
        imageUrl: uploadRes.attachment.url,
      });
    } catch (err) {
      console.error('Failed to upload whiteboard background', err);
    } finally {
      setUploadingBg(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Verified Clear Handlers
  const handleConfirmClearDrawings = () => {
    setPendingStrokes([]);
    setPendingTexts([]);
    voiceController.sendWhiteboardAction(channelId, {
      action: 'clear',
      keepBackground: true,
    });
    setConfirmClear(null);
  };

  const handleConfirmClearPicture = () => {
    voiceController.sendWhiteboardAction(channelId, {
      action: 'set_background',
      imageUrl: null,
    });
    setConfirmClear(null);
  };

  const handleUndo = () => {
    if (pendingStrokes.length > 0) {
      setPendingStrokes((prev) => prev.slice(0, -1));
    } else if (pendingTexts.length > 0) {
      setPendingTexts((prev) => prev.slice(0, -1));
    }
    voiceController.sendWhiteboardAction(channelId, { action: 'undo' });
  };

  // Active texts combining server items and local pending texts
  const serverTextIds = new Set(texts.map((t) => t.id));
  const activePendingTexts = pendingTexts.filter((p) => !serverTextIds.has(p.id));
  const allTexts = [...texts, ...activePendingTexts];

  // Export full whiteboard (drawings + background + transparent text) as PNG
  const handleExportPNG = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Create an offscreen canvas to composite background, strokes, and text
    const offscreen = document.createElement('canvas');
    offscreen.width = VIRTUAL_WIDTH;
    offscreen.height = VIRTUAL_HEIGHT;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return;

    // Fill dark background if no image
    if (!bgImageRef.current) {
      ctx.fillStyle = '#0f141f';
      ctx.fillRect(0, 0, VIRTUAL_WIDTH, VIRTUAL_HEIGHT);
    }

    // Draw the main canvas (background + drawings)
    ctx.drawImage(canvas, 0, 0);

    // Render transparent text items directly into image
    for (const t of allTexts) {
      ctx.save();
      ctx.fillStyle = t.color;
      ctx.font = `bold ${t.fontSize}px sans-serif`;
      ctx.textBaseline = 'top';

      // Support multi-line text boxes
      const lines = t.text.split('\n');
      lines.forEach((line, idx) => {
        ctx.fillText(line, t.x, t.y + idx * (t.fontSize * 1.25));
      });
      ctx.restore();
    }

    const dataUrl = offscreen.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `guildly-whiteboard-${new Date().toISOString().slice(0, 10)}.png`;
    a.click();
  };

  // Toggle fullscreen mode
  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      void el.requestFullscreen?.().catch(() => setIsFullscreen(true));
      setIsFullscreen(true);
    } else {
      void document.exitFullscreen?.().catch(() => undefined);
      setIsFullscreen(false);
    }
  };

  useEffect(() => {
    const el = containerRef.current;
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      if (el && document.fullscreenElement === el) {
        void document.exitFullscreen?.().catch(() => undefined);
      }
    };
  }, []);

  const livePreview = getLivePreviewProps(size);

  return (
    <div
      ref={containerRef}
      className={`relative flex flex-col bg-[#0b0e14] border border-[#232a3b] rounded-2xl overflow-hidden shadow-2xl transition-all ${
        isFullscreen
          ? 'fixed inset-0 z-50 rounded-none border-none h-screen w-screen'
          : 'w-full flex-1 min-h-[200px] md:min-h-[280px]'
      }`}
    >
      {/* Hidden file input for background upload */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={(e) => void handleFileChange(e)}
        className="hidden"
      />

      {/* Top Glassmorphism Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 bg-[#121622]/95 backdrop-blur-md border-b border-[#232a3b] text-xs text-white z-20">
        {/* Left: Brush & Tool Selector */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="flex items-center gap-0.5 rounded-xl bg-[#181d2a] p-0.5 border border-[#2a3449]">
            {TOOLBAR_TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTool(t.id)}
                title={t.title}
                aria-label={t.label}
                aria-pressed={tool === t.id}
                className={`h-7 w-7 flex items-center justify-center rounded-lg transition-all cursor-pointer ${
                  tool === t.id
                    ? 'bg-indigo-600 text-white shadow-md'
                    : 'text-[#9aa5bc] hover:text-white hover:bg-white/5'
                }`}
              >
                {t.icon}
              </button>
            ))}
          </div>

          {/* Pen / Brush Size & Shape Controls */}
          {tool !== 'text' ? (
            <div className="flex items-center gap-0.5 rounded-xl bg-[#181d2a] p-0.5 border border-[#2a3449]">
              {PRESET_SIZES.map((p) => (
                <button
                  key={p.size}
                  type="button"
                  onClick={() => setSize(p.size)}
                  title={`${p.label} (${p.size}px)`}
                  aria-label={`${p.label} size (${p.size}px)`}
                  aria-pressed={size === p.size}
                  className={`h-7 w-7 flex items-center justify-center rounded-lg transition-all cursor-pointer ${
                    size === p.size
                      ? 'bg-indigo-600/70 text-white ring-1 ring-indigo-400/50'
                      : 'text-[#9aa5bc] hover:text-white hover:bg-white/5'
                  }`}
                >
                  <BrushShapePreview
                    tool={tool}
                    color={color}
                    penPx={p.penPx}
                    pencilStroke={p.pencilStroke}
                    highlighterWidth={p.highlighterWidth}
                    eraserPx={p.eraserPx}
                  />
                </button>
              ))}

              <div className="flex items-center gap-1.5 px-1.5">
                <input
                  type="range"
                  min={1}
                  max={45}
                  value={size}
                  onChange={(e) => setSize(Number(e.target.value))}
                  title={`Brush size: ${size}px`}
                  aria-label={`Brush size: ${size}px`}
                  className="w-14 h-1 accent-indigo-500 cursor-pointer"
                />
                <span
                  title={`Current ${tool} size: ${size}px`}
                  className="w-5 h-5 flex items-center justify-center shrink-0"
                >
                  <BrushShapePreview
                    tool={tool}
                    color={color}
                    penPx={livePreview.penPx}
                    pencilStroke={livePreview.pencilStroke}
                    highlighterWidth={livePreview.highlighterWidth}
                    eraserPx={livePreview.eraserPx}
                  />
                </span>
              </div>
            </div>
          ) : (
            /* Font Size Selector for Text Tool */
            <div className="flex items-center gap-0.5 rounded-xl bg-[#181d2a] p-0.5 border border-[#2a3449]">
              {PRESET_FONT_SIZES.map((f) => (
                <button
                  key={f.size}
                  type="button"
                  onClick={() => setFontSize(f.size)}
                  title={`${f.label} text (${f.size}px)`}
                  aria-label={`${f.label} text size (${f.size}px)`}
                  aria-pressed={fontSize === f.size}
                  style={{ fontSize: f.previewPx }}
                  className={`h-7 w-7 flex items-center justify-center rounded-lg font-bold leading-none transition-all cursor-pointer ${
                    fontSize === f.size
                      ? 'bg-indigo-600/70 text-white ring-1 ring-indigo-400/50'
                      : 'text-[#9aa5bc] hover:text-white hover:bg-white/5'
                  }`}
                >
                  A
                </button>
              ))}
            </div>
          )}

          {/* Color Picker Swatches + Custom Hex Input */}
          <div className="flex items-center gap-1 rounded-xl bg-[#181d2a] px-1.5 py-1 border border-[#2a3449]">
            {PRESET_COLORS.map((c) => (
              <button
                key={c.hex}
                type="button"
                onClick={() => setColor(c.hex)}
                title={c.name}
                aria-label={`Color: ${c.name}`}
                style={{ backgroundColor: c.hex }}
                className={`h-4 w-4 rounded-full border transition-all cursor-pointer ${
                  color.toLowerCase() === c.hex.toLowerCase()
                    ? 'ring-2 ring-indigo-400 scale-110 border-white'
                    : 'border-white/20 hover:scale-105'
                }`}
              />
            ))}

            {/* Custom Color Input */}
            <label
              title="Custom Color Picker"
              aria-label="Custom Color Picker"
              className="relative flex items-center justify-center h-4 w-4 rounded-full border border-dashed border-white/40 cursor-pointer hover:border-white transition-all ml-0.5"
            >
              <input
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                className="opacity-0 absolute inset-0 cursor-pointer w-full h-full"
              />
              <span className="text-[9px] font-bold text-white leading-none">+</span>
            </label>
          </div>
        </div>

        {/* Right: Background Upload, Utilities & Fullscreen */}
        <div className="flex items-center gap-1 flex-wrap">
          {/* Background image button */}
          <button
            type="button"
            disabled={uploadingBg}
            onClick={() => fileInputRef.current?.click()}
            title={
              uploadingBg
                ? 'Uploading background…'
                : backgroundUrl
                  ? 'Change Background'
                  : 'Upload Background'
            }
            aria-label={backgroundUrl ? 'Change Background' : 'Upload Background'}
            className="h-7 w-7 flex items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 disabled:opacity-50 text-indigo-200 transition-colors cursor-pointer"
          >
            {uploadingBg ? (
              <svg className="h-3.5 w-3.5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
              </svg>
            ) : (
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="9" cy="9" r="2" />
                <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
              </svg>
            )}
          </button>

          {/* Undo Button */}
          <button
            type="button"
            onClick={handleUndo}
            title="Undo last stroke or text"
            aria-label="Undo"
            className="h-7 w-7 flex items-center justify-center rounded-lg border border-[#2a3449] bg-[#181d2a] hover:bg-[#202738] text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 7v6h6" />
              <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
            </svg>
          </button>

          {/* Clear Dropdown (strictly Clear Drawings and Clear Picture, with confirmation verification) */}
          <div ref={clearMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setClearMenuOpen((v) => !v)}
              title="Clear Board"
              aria-label="Clear Board"
              aria-expanded={clearMenuOpen}
              className="h-7 px-1.5 flex items-center gap-0.5 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 transition-colors cursor-pointer"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h18" />
                <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
              </svg>
              <svg
                className={`h-2.5 w-2.5 transition-transform ${clearMenuOpen ? 'rotate-180' : ''}`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            {clearMenuOpen && (
              <div className="absolute right-0 top-full mt-1 flex flex-col w-36 bg-[#161a25] border border-[#2a3449] rounded-xl shadow-2xl p-1 z-30">
                <button
                  type="button"
                  disabled={
                    strokes.length === 0 &&
                    texts.length === 0 &&
                    pendingStrokes.length === 0 &&
                    pendingTexts.length === 0
                  }
                  onClick={() => {
                    setClearMenuOpen(false);
                    setConfirmClear('drawings');
                  }}
                  className={`w-full text-left px-2 py-1.5 rounded-lg text-xs transition-colors ${
                    strokes.length > 0 ||
                    texts.length > 0 ||
                    pendingStrokes.length > 0 ||
                    pendingTexts.length > 0
                      ? 'hover:bg-rose-500/20 text-[#c2c9d6] hover:text-rose-200 cursor-pointer'
                      : 'opacity-40 text-[#64748b] cursor-not-allowed'
                  }`}
                >
                  Clear Drawings
                </button>
                <button
                  type="button"
                  disabled={!backgroundUrl}
                  onClick={() => {
                    setClearMenuOpen(false);
                    setConfirmClear('picture');
                  }}
                  className={`w-full text-left px-2 py-1.5 rounded-lg text-xs transition-colors ${
                    backgroundUrl
                      ? 'hover:bg-rose-500/20 text-[#c2c9d6] hover:text-rose-200 cursor-pointer'
                      : 'opacity-40 text-[#64748b] cursor-not-allowed'
                  }`}
                >
                  Clear Picture
                </button>
              </div>
            )}
          </div>

          {/* Export PNG */}
          <button
            type="button"
            onClick={handleExportPNG}
            title="Save PNG image of whiteboard"
            aria-label="Save PNG"
            className="h-7 w-7 flex items-center justify-center rounded-lg border border-[#2a3449] bg-[#181d2a] hover:bg-[#202738] text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </button>

          {/* Fullscreen Button */}
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
            aria-label={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
            className="h-7 w-7 flex items-center justify-center rounded-lg border border-[#2a3449] bg-[#181d2a] hover:bg-[#202738] text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
          >
            {isFullscreen ? (
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            ) : (
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Main Interactive Stage Area */}
      <div
        ref={stageAreaRef}
        className="relative flex-1 w-full h-full bg-[#0a0d14] overflow-hidden flex items-center justify-center p-2 select-none"
      >
        {/* Exact measured 16:9 canvas container - guarantees 1:1 pixel cursor alignment */}
        {canvasDisplaySize.width > 0 && canvasDisplaySize.height > 0 && (
          <div
            style={{
              width: canvasDisplaySize.width,
              height: canvasDisplaySize.height,
            }}
            className="relative shadow-2xl rounded-lg overflow-hidden bg-[#0d111a]"
          >
            <canvas
              ref={canvasRef}
              width={VIRTUAL_WIDTH}
              height={VIRTUAL_HEIGHT}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onPointerEnter={handlePointerEnter}
              onPointerLeave={handlePointerLeave}
              style={{
                width: '100%',
                height: '100%',
                display: 'block',
              }}
              className={`touch-none ${tool === 'text' ? 'cursor-text' : 'cursor-none'}`}
            />

            {/* Dynamic Custom Pointer (Dot for pen/pencil, Square for highlighter, Open Circle for eraser) */}
            {cursorPos.visible && tool !== 'text' && (
              <DynamicPointer
                x={cursorPos.x}
                y={cursorPos.y}
                tool={tool}
                color={color}
                size={size}
                scale={canvasDisplaySize.width / VIRTUAL_WIDTH}
              />
            )}

            {/* Interactive Floating Transparent Text Overlays */}
            {allTexts.map((t) => (
              <FloatingTextBox
                key={t.id}
                textItem={t}
                canvasDisplayHeight={canvasDisplaySize.height}
                isEditing={editingTextId === t.id}
                onStartEdit={() => setEditingTextId(t.id)}
                onUpdate={(updated) => handleUpdateText(t.id, updated)}
                onDelete={() =>
                  voiceController.sendWhiteboardAction(channelId, {
                    action: 'delete_text',
                    id: t.id,
                  })
                }
              />
            ))}

            {/* Active New Text Composer */}
            {newTextDraft && (
              <NewTextComposer
                draft={newTextDraft}
                canvasDisplayHeight={canvasDisplaySize.height}
                onChange={(text) =>
                  setNewTextDraft((prev) => (prev ? { ...prev, text } : null))
                }
                onCommit={handleCommitNewText}
                onCancel={() => setNewTextDraft(null)}
              />
            )}
          </div>
        )}
      </div>

      {/* Verification Modal for Clear Actions */}
      {confirmClear && (
        <ModalBackdrop
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4 animate-in fade-in duration-150"
          onClose={() => setConfirmClear(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="shrink-0 rounded-xl bg-rose-500/15 border border-rose-500/30 p-2.5 text-rose-300 text-lg">
                {confirmClear === 'drawings' ? '🧹' : '🖼️'}
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">
                  {confirmClear === 'drawings' ? 'Clear All Drawings?' : 'Clear Background Picture?'}
                </h3>
                <p className="mt-1 text-xs text-[#8b95a7] leading-relaxed">
                  {confirmClear === 'drawings'
                    ? 'Are you sure you want to clear all drawings and text on this whiteboard? This cannot be undone. The background image will remain intact.'
                    : 'Are you sure you want to remove the background image from this whiteboard? Your drawings and text will remain intact.'}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1 border-t border-[#1e2536]">
              <button
                type="button"
                onClick={() => setConfirmClear(null)}
                className="rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] px-3.5 py-1.5 text-xs font-medium text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => {
                  if (confirmClear === 'drawings') {
                    handleConfirmClearDrawings();
                  } else {
                    handleConfirmClearPicture();
                  }
                }}
                className="rounded-lg bg-rose-600 hover:bg-rose-500 px-3.5 py-1.5 text-xs font-medium text-white transition-colors shadow-md cursor-pointer"
              >
                {confirmClear === 'drawings' ? 'Clear Drawings' : 'Clear Picture'}
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}
    </div>
  );
}

/**
 * Dynamic pointer matching the selected tool, size, and color:
 * - Pen / Pencil: Simple dot matching the brush footprint
 * - Highlighter: A square matching the highlighter width and color
 * - Eraser: An open circle (hollow with high-contrast dual border)
 */
function DynamicPointer({
  x,
  y,
  tool,
  color,
  size,
  scale,
}: {
  x: number;
  y: number;
  tool: WhiteboardTool;
  color: string;
  size: number;
  scale: number;
}) {
  if (tool === 'eraser') {
    const d = Math.max(10, Math.round(size * 2.5 * scale));
    return (
      <div
        style={{
          left: `${x}px`,
          top: `${y}px`,
          width: `${d}px`,
          height: `${d}px`,
        }}
        className="pointer-events-none absolute z-40 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-transparent shadow-[0_0_0_1px_rgba(0,0,0,0.95),inset_0_0_0_1px_rgba(0,0,0,0.95)] flex items-center justify-center transition-none"
      >
        <div className="h-1 w-1 rounded-full bg-white/90 shadow-[0_0_1px_rgba(0,0,0,0.9)]" />
      </div>
    );
  }

  if (tool === 'highlighter') {
    const d = Math.max(8, Math.round(size * 2.8 * scale));
    return (
      <div
        style={{
          left: `${x}px`,
          top: `${y}px`,
          width: `${d}px`,
          height: `${d}px`,
          backgroundColor: color,
        }}
        className="pointer-events-none absolute z-40 -translate-x-1/2 -translate-y-1/2 rounded-xs opacity-60 border border-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.9)] flex items-center justify-center transition-none"
      >
        <div className="h-1 w-1 rounded-full bg-white shadow-[0_0_1px_rgba(0,0,0,0.9)]" />
      </div>
    );
  }

  if (tool === 'pencil') {
    const d = Math.max(3, Math.round(Math.max(1, size * 0.4) * scale));
    return (
      <div
        style={{
          left: `${x}px`,
          top: `${y}px`,
          width: `${d}px`,
          height: `${d}px`,
          backgroundColor: color,
        }}
        className="pointer-events-none absolute z-40 -translate-x-1/2 -translate-y-1/2 rounded-full shadow-[0_0_0_1px_rgba(0,0,0,0.95),0_0_2px_rgba(255,255,255,0.9)] transition-none"
      />
    );
  }

  // Standard Pen: simple solid dot matching color and pen width
  const d = Math.max(3, Math.round(size * scale));
  return (
    <div
      style={{
        left: `${x}px`,
        top: `${y}px`,
        width: `${d}px`,
        height: `${d}px`,
        backgroundColor: color,
      }}
      className="pointer-events-none absolute z-40 -translate-x-1/2 -translate-y-1/2 rounded-full shadow-[0_0_0_1px_rgba(0,0,0,0.95),0_0_2px_1px_rgba(255,255,255,0.8)] transition-none"
    />
  );
}

/**
 * Interactive composer spawned when user clicks on canvas with Text tool.
 */
function NewTextComposer({
  draft,
  canvasDisplayHeight,
  onChange,
  onCommit,
  onCancel,
}: {
  draft: { x: number; y: number; text: string; color: string; fontSize: number };
  canvasDisplayHeight: number;
  onChange: (text: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // Focus reliably after mount
    const timer = setTimeout(() => {
      textareaRef.current?.focus();
    }, 40);
    return () => clearTimeout(timer);
  }, []);

  const scaleFactor = canvasDisplayHeight > 0 ? canvasDisplayHeight / VIRTUAL_HEIGHT : 1;
  const fontPx = Math.max(14, Math.round(draft.fontSize * scaleFactor));

  return (
    <div
      style={{
        position: 'absolute',
        left: `${(draft.x / VIRTUAL_WIDTH) * 100}%`,
        top: `${(draft.y / VIRTUAL_HEIGHT) * 100}%`,
        transform: 'translate(-8px, -8px)',
      }}
      className="z-30 flex flex-col gap-1.5 p-2 rounded-xl bg-[#121622]/95 border-2 border-indigo-500 shadow-2xl backdrop-blur-md min-w-[220px]"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <textarea
        ref={textareaRef}
        value={draft.text}
        placeholder="Type text... (Enter to save)"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onCommit();
          }
        }}
        rows={2}
        style={{
          color: draft.color,
          fontSize: `${fontPx}px`,
        }}
        className="w-full bg-transparent font-bold outline-none resize-none leading-snug placeholder:text-white/40"
      />
      <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-white/10 text-[11px]">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-2 py-0.5 text-[#9aa5bc] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onCommit}
          className="rounded-lg px-2.5 py-0.5 bg-indigo-600 hover:bg-indigo-500 font-semibold text-white transition-colors cursor-pointer"
        >
          ✓ Place Text
        </button>
      </div>
    </div>
  );
}

function FloatingTextBoxEditor({
  textItem,
  leftPct,
  topPct,
  fontPx,
  onUpdate,
}: {
  textItem: WhiteboardTextBox;
  leftPct: number;
  topPct: number;
  fontPx: number;
  onUpdate: (newText: string) => void;
}) {
  const [draft, setDraft] = useState(textItem.text);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.select();
    }, 40);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div
      style={{
        position: 'absolute',
        left: `${leftPct}%`,
        top: `${topPct}%`,
        transform: 'translate(-8px, -8px)',
      }}
      className="z-30 flex flex-col gap-1.5 p-2 rounded-xl bg-[#121622]/95 border-2 border-indigo-500 shadow-2xl backdrop-blur-md min-w-[220px]"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <textarea
        ref={textareaRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onUpdate(textItem.text);
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onUpdate(draft);
          }
        }}
        rows={2}
        style={{
          color: textItem.color,
          fontSize: `${fontPx}px`,
        }}
        className="w-full bg-transparent font-bold outline-none resize-none leading-snug"
      />
      <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-white/10 text-[11px]">
        <button
          type="button"
          onClick={() => onUpdate(textItem.text)}
          className="rounded-lg px-2 py-0.5 text-[#9aa5bc] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onUpdate(draft)}
          className="rounded-lg px-2.5 py-0.5 bg-indigo-600 hover:bg-indigo-500 font-semibold text-white transition-colors cursor-pointer"
        >
          ✓ Save
        </button>
      </div>
    </div>
  );
}

/**
 * Transparent floating text item rendered directly over the canvas.
 * Transparent background so only the words are visible!
 */
function FloatingTextBox({
  textItem,
  canvasDisplayHeight,
  isEditing,
  onStartEdit,
  onUpdate,
  onDelete,
}: {
  textItem: WhiteboardTextBox;
  canvasDisplayHeight: number;
  isEditing: boolean;
  onStartEdit: () => void;
  onUpdate: (newText: string) => void;
  onDelete: () => void;
}) {
  const scaleFactor = canvasDisplayHeight > 0 ? canvasDisplayHeight / VIRTUAL_HEIGHT : 1;
  const fontPx = Math.max(14, Math.round(textItem.fontSize * scaleFactor));

  const leftPct = (textItem.x / VIRTUAL_WIDTH) * 100;
  const topPct = (textItem.y / VIRTUAL_HEIGHT) * 100;

  if (isEditing) {
    return (
      <FloatingTextBoxEditor
        key={textItem.text}
        textItem={textItem}
        leftPct={leftPct}
        topPct={topPct}
        fontPx={fontPx}
        onUpdate={onUpdate}
      />
    );
  }

  return (
    <div
      style={{
        position: 'absolute',
        left: `${leftPct}%`,
        top: `${topPct}%`,
      }}
      onDoubleClick={onStartEdit}
      className="group absolute z-20 cursor-pointer select-none"
    >
      {/* Pure Transparent Text Display (only the words are visible!) */}
      <div
        style={{
          color: textItem.color,
          fontSize: `${fontPx}px`,
          textShadow: '0 1px 4px rgba(0,0,0,0.9), 0 0 2px rgba(0,0,0,0.8)',
        }}
        className="font-bold whitespace-pre-wrap leading-tight bg-transparent px-1 py-0.5 rounded border border-transparent group-hover:border-indigo-400/50 group-hover:bg-black/30 transition-all"
      >
        {textItem.text}
      </div>

      {/* Floating hover controls for editing/deleting */}
      <div className="opacity-0 group-hover:opacity-100 absolute -top-6 left-0 flex items-center gap-1 rounded bg-black/85 backdrop-blur-xs px-1.5 py-0.5 text-[10px] text-white border border-white/10 shadow-lg transition-opacity pointer-events-auto">
        <span className="text-[#8b95a7] max-w-[80px] truncate">{textItem.userName}</span>
        <button
          type="button"
          onClick={onStartEdit}
          className="hover:text-indigo-300 px-1 cursor-pointer"
          title="Edit text"
        >
          ✏️
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="hover:text-rose-400 px-1 cursor-pointer"
          title="Delete text"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
