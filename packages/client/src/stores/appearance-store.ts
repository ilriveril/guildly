'use client';

import { create } from 'zustand';

export interface CustomThemeColors {
  bg: string;
  surface: string;
  accent: string;
  glow: string;
  secondary: string;
  border: string;
  text: string;
  bot: string;
}

export type CustomThemeColorKey = keyof CustomThemeColors;

export interface ThemePreset {
  id: string;
  name: string;
  colors: CustomThemeColors;
}

export const CUSTOM_COLOR_SLOTS: ReadonlyArray<{
  key: CustomThemeColorKey;
  label: string;
  hint: string;
}> = [
  { key: 'bg', label: 'Background', hint: 'Main canvas backdrop' },
  { key: 'surface', label: 'Surface', hint: 'Panels, cards & sidebars' },
  { key: 'accent', label: 'Primary', hint: 'Buttons & active accents' },
  { key: 'glow', label: 'Highlight', hint: 'Neon glow & links' },
  { key: 'secondary', label: 'Secondary', hint: 'Gradient flare & badges' },
  { key: 'border', label: 'Border', hint: 'Dividers & outlines' },
  { key: 'text', label: 'Text', hint: 'Primary foreground text' },
  { key: 'bot', label: 'AI Bubble', hint: 'Bot message tint' },
];

export const DEFAULT_THEME_PRESETS: ReadonlyArray<ThemePreset> = [
  {
    id: 'preset-1',
    name: 'Preset 1',
    colors: {
      bg: '#041420',
      surface: '#061a26',
      accent: '#0ea5e9',
      glow: '#2dd4bf',
      secondary: '#f97316',
      border: '#13465e',
      text: '#e6eef8',
      bot: '#0a384e',
    },
  },
  {
    id: 'preset-2',
    name: 'Preset 2',
    colors: {
      bg: '#060a10',
      surface: '#080e17',
      accent: '#06b6d4',
      glow: '#22d3ee',
      secondary: '#a855f7',
      border: '#1b2d44',
      text: '#e6eef8',
      bot: '#0c1c30',
    },
  },
  {
    id: 'preset-3',
    name: 'Preset 3',
    colors: {
      bg: '#03140c',
      surface: '#061f13',
      accent: '#10b981',
      glow: '#6ee7b7',
      secondary: '#34d399',
      border: '#14462c',
      text: '#e6eef8',
      bot: '#0e3a26',
    },
  },
  {
    id: 'preset-4',
    name: 'Preset 4',
    colors: {
      bg: '#0e051b',
      surface: '#160a2c',
      accent: '#ec4899',
      glow: '#f43f5e',
      secondary: '#8b5cf6',
      border: '#3b1754',
      text: '#e6eef8',
      bot: '#3a145c',
    },
  },
  {
    id: 'preset-5',
    name: 'Preset 5',
    colors: {
      bg: '#07080a',
      surface: '#0f1115',
      accent: '#38bdf8',
      glow: '#7dd3fc',
      secondary: '#94a3b8',
      border: '#1e2430',
      text: '#e6eef8',
      bot: '#202a3c',
    },
  },
  {
    id: 'preset-6',
    name: 'Preset 6',
    colors: {
      bg: '#140a04',
      surface: '#221107',
      accent: '#f59e0b',
      glow: '#fbbf24',
      secondary: '#ef4444',
      border: '#42220b',
      text: '#e6eef8',
      bot: '#3b1c08',
    },
  },
];

const LEGACY_THEME_ID_MAP: Record<string, string> = {
  beach: 'preset-1',
  cyberpunk: 'preset-2',
  emerald: 'preset-3',
  synthwave: 'preset-4',
  obsidian: 'preset-5',
  custom: 'preset-6',
  solar: 'preset-6',
};

export interface FontOption {
  id: string;
  name: string;
  tag: string;
  category: 'sans' | 'tech' | 'mono' | 'geometric' | 'serif';
  fontFamily: string;
  sample: string;
  description: string;
}

export const FONT_OPTIONS: FontOption[] = [
  {
    id: 'default',
    name: 'Geist Sans',
    tag: 'Clean Default',
    category: 'sans',
    fontFamily:
      'var(--font-geist-sans), Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    sample: 'Sovereign community workspace with real-time AI agents',
    description: 'Crisp, contemporary UI sans-serif optimized for dark mode interfaces.',
  },
  {
    id: 'cyber',
    name: 'Cyber Rajdhani',
    tag: 'Cyberpunk HUD',
    category: 'tech',
    fontFamily: '"Rajdhani", "Segoe UI", system-ui, sans-serif',
    sample: 'SYSTEM ONLINE • AGENT MOGWAI TELEMETRY SYNCHRONIZED',
    description: 'Condensed, futuristic typography with angular cyber-aesthetic flair.',
  },
  {
    id: 'mono',
    name: 'JetBrains Mono',
    tag: 'Developer Code',
    category: 'mono',
    fontFamily: '"JetBrains Mono", "Cascadia Code", "Fira Code", monospace',
    sample: 'const agent = new AutonomousAgent({ model: "vllm" });',
    description: 'High-clarity programmer monospace with distinct code symbols.',
  },
  {
    id: 'space',
    name: 'Space Grotesk',
    tag: 'Modern Tech',
    category: 'geometric',
    fontFamily: '"Space Grotesk", system-ui, sans-serif',
    sample: 'Decentralized peer-to-peer encryption & audio channels',
    description: 'Distinctive sci-fi geometry with expressive character alternates.',
  },
  {
    id: 'orbitron',
    name: 'Orbitron Neon',
    tag: 'Sci-Fi Display',
    category: 'tech',
    fontFamily: '"Orbitron", system-ui, sans-serif',
    sample: 'NEURAL NODE v4.9 CONNECTED TO GUILD SECURE MESH',
    description: 'Bold, futuristic HUD aesthetic designed for command displays.',
  },
  {
    id: 'outfit',
    name: 'Outfit Rounded',
    tag: 'Smooth Geometric',
    category: 'geometric',
    fontFamily: '"Outfit", system-ui, sans-serif',
    sample: 'Comfortable community chat stream with high legibility',
    description: 'Friendly, balanced proportions ideal for effortless long-form reading.',
  },
  {
    id: 'serif',
    name: 'Merriweather',
    tag: 'Classic Editorial',
    category: 'serif',
    fontFamily: '"Merriweather", Georgia, "Times New Roman", serif',
    sample: 'Refined long-form typography for thoughtful discussion',
    description: 'Warm, elegant editorial serif designed for comfortable reading.',
  },
];

export const STORAGE_KEY_THEME = 'guildly:appearance:theme';
export const STORAGE_KEY_THEME_PRESETS = 'guildly:appearance:theme-presets';
export const STORAGE_KEY_CUSTOM_COLORS = 'guildly:appearance:custom-colors';
export const STORAGE_KEY_FONT = 'guildly:appearance:font';
export const STORAGE_KEY_FONT_SIZE = 'guildly:appearance:font-size';
export const STORAGE_KEY_CHAT_SIZE = 'guildly:appearance:chat-size';
export const STORAGE_KEY_SIDEBAR_SIZE = 'guildly:appearance:sidebar-size';
export const STORAGE_KEY_WORKSPACE_SIZE = 'guildly:appearance:workspace-size';
export const STORAGE_KEY_MODAL_SIZE = 'guildly:appearance:modal-size';

export const DEFAULT_THEME_ID = 'preset-2';
export const DEFAULT_FONT_ID = 'default';
export const DEFAULT_FONT_SIZE = 14; // px master font & UI scale
export const DEFAULT_CHAT_SIZE = 14; // px chat message text size
export const DEFAULT_SIDEBAR_SIZE = 14; // px sidebar & panel font size
export const DEFAULT_WORKSPACE_SIZE = 14; // px channel header, kanban & stage font size
export const DEFAULT_MODAL_SIZE = 14; // px modal, command palette & popup font size

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value);
}

function hexToRgbTuple(hex: string): [number, number, number] {
  if (!isValidHexColor(hex)) return [0, 0, 0];
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  weightB: number,
): [number, number, number] {
  const w = Math.max(0, Math.min(1, weightB));
  const inv = 1 - w;
  return [
    Math.round(a[0] * inv + b[0] * w),
    Math.round(a[1] * inv + b[1] * w),
    Math.round(a[2] * inv + b[2] * w),
  ];
}

function rgbSpaceCss(rgb: [number, number, number]): string {
  return `${rgb[0]} ${rgb[1]} ${rgb[2]}`;
}

function sanitizeColors(raw: unknown, fallback: CustomThemeColors): CustomThemeColors {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  const bg = isValidHexColor(obj.bg) ? obj.bg.toLowerCase() : fallback.bg;
  const accent = isValidHexColor(obj.accent) ? obj.accent.toLowerCase() : fallback.accent;
  const glow = isValidHexColor(obj.glow) ? obj.glow.toLowerCase() : fallback.glow;
  const secondary = isValidHexColor(obj.secondary) ? obj.secondary.toLowerCase() : fallback.secondary;

  const bgRgb = hexToRgbTuple(bg);
  const accentRgb = hexToRgbTuple(accent);

  const surface = isValidHexColor(obj.surface)
    ? obj.surface.toLowerCase()
    : rgbToHex(...mixRgb(bgRgb, accentRgb, 0.06));
  const border = isValidHexColor(obj.border)
    ? obj.border.toLowerCase()
    : rgbToHex(...mixRgb(bgRgb, accentRgb, 0.22));
  const text = isValidHexColor(obj.text) ? obj.text.toLowerCase() : fallback.text;
  const bot = isValidHexColor(obj.bot)
    ? obj.bot.toLowerCase()
    : rgbToHex(...mixRgb(bgRgb, accentRgb, 0.2));

  return { bg, surface, accent, glow, secondary, border, text, bot };
}

function cloneDefaultThemePresets(): ThemePreset[] {
  return DEFAULT_THEME_PRESETS.map((preset) => ({
    id: preset.id,
    name: preset.name,
    colors: { ...preset.colors },
  }));
}

function sanitizeThemePresets(raw: unknown): ThemePreset[] {
  const defaults = cloneDefaultThemePresets();
  if (!Array.isArray(raw)) return defaults;

  return defaults.map((def, idx) => {
    const match =
      raw.find(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object' && (item as Record<string, unknown>).id === def.id,
      ) ?? (raw[idx] && typeof raw[idx] === 'object' ? (raw[idx] as Record<string, unknown>) : null);

    if (!match) return def;
    return {
      id: def.id,
      name: def.name,
      colors: sanitizeColors(match.colors, def.colors),
    };
  });
}

const GOOGLE_FONT_URLS: Record<string, string> = {
  cyber: 'https://fonts.googleapis.com/css2?family=Rajdhani:wght@500;600;700&display=swap',
  mono: 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&display=swap',
  space: 'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&display=swap',
  orbitron: 'https://fonts.googleapis.com/css2?family=Orbitron:wght@500;600;700;800&display=swap',
  outfit: 'https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&display=swap',
  serif: 'https://fonts.googleapis.com/css2?family=Merriweather:ital,wght@0,400;0,700;1,400&display=swap',
};

export function ensureGoogleFontLoaded(fontId: string) {
  if (typeof document === 'undefined') return;
  const href = GOOGLE_FONT_URLS[fontId];
  if (!href) return;
  const id = `guildly-google-font-${fontId}`;
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

export function applyAppearanceStyles(
  fontId: string,
  fontSize: number,
  chatFontSize: number,
  activeColors: CustomThemeColors = DEFAULT_THEME_PRESETS[1].colors,
  sidebarFontSize: number = DEFAULT_SIDEBAR_SIZE,
  modalFontSize: number = DEFAULT_MODAL_SIZE,
  workspaceFontSize: number = DEFAULT_WORKSPACE_SIZE,
) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  // Root font size for rem scaling across all Tailwind rem units
  root.style.fontSize = `${fontSize}px`;

  // Direct CSS variables for per-area font scaling
  root.style.setProperty('--chat-font-size', `${chatFontSize}px`);
  root.style.setProperty('--sidebar-font-size', `${sidebarFontSize}px`);
  root.style.setProperty('--workspace-font-size', `${workspaceFontSize}px`);
  root.style.setProperty('--modal-font-size', `${modalFontSize}px`);

  // Font family resolution
  const selectedFont = FONT_OPTIONS.find((f) => f.id === fontId) ?? FONT_OPTIONS[0];
  ensureGoogleFontLoaded(selectedFont.id);
  root.style.setProperty('--font-sans', selectedFont.fontFamily);
  root.style.setProperty('--font-family-sans', selectedFont.fontFamily);
  root.setAttribute('data-font', fontId);

  // Drive all 6 editable presets through the unified 8-color CSS variable engine
  const safe = sanitizeColors(activeColors, DEFAULT_THEME_PRESETS[1].colors);
  const bgRgb = hexToRgbTuple(safe.bg);
  const surfaceRgb = hexToRgbTuple(safe.surface);
  const accentRgb = hexToRgbTuple(safe.accent);
  const glowRgb = hexToRgbTuple(safe.glow);
  const secondaryRgb = hexToRgbTuple(safe.secondary);
  const borderRgb = hexToRgbTuple(safe.border);
  const textRgb = hexToRgbTuple(safe.text);
  const botRgb = hexToRgbTuple(safe.bot);
  const chromeRgb = mixRgb(bgRgb, surfaceRgb, 0.72);
  const deepRgb = mixRgb(bgRgb, [0, 0, 0], 0.14);
  const bubbleTopRgb = mixRgb(surfaceRgb, accentRgb, 0.14);
  const bubbleBottomRgb = mixRgb(surfaceRgb, bgRgb, 0.35);
  const bubbleBotTopRgb = mixRgb(botRgb, accentRgb, 0.12);
  const bubbleBotBottomRgb = mixRgb(botRgb, bgRgb, 0.32);

  root.setAttribute('data-theme', 'custom');
  root.style.setProperty('--custom-bg', safe.bg);
  root.style.setProperty('--custom-surface', safe.surface);
  root.style.setProperty('--custom-accent', safe.accent);
  root.style.setProperty('--custom-glow', safe.glow);
  root.style.setProperty('--custom-secondary', safe.secondary);
  root.style.setProperty('--custom-border', safe.border);
  root.style.setProperty('--custom-text', safe.text);
  root.style.setProperty('--custom-bot', safe.bot);
  root.style.setProperty('--custom-bg-rgb', rgbSpaceCss(bgRgb));
  root.style.setProperty('--custom-surface-rgb', rgbSpaceCss(surfaceRgb));
  root.style.setProperty('--custom-chrome-rgb', rgbSpaceCss(chromeRgb));
  root.style.setProperty('--custom-deep-rgb', rgbSpaceCss(deepRgb));
  root.style.setProperty('--custom-accent-rgb', rgbSpaceCss(accentRgb));
  root.style.setProperty('--custom-glow-rgb', rgbSpaceCss(glowRgb));
  root.style.setProperty('--custom-secondary-rgb', rgbSpaceCss(secondaryRgb));
  root.style.setProperty('--custom-border-rgb', rgbSpaceCss(borderRgb));
  root.style.setProperty('--custom-text-rgb', rgbSpaceCss(textRgb));
  root.style.setProperty('--custom-bubble-top-rgb', rgbSpaceCss(bubbleTopRgb));
  root.style.setProperty('--custom-bubble-bottom-rgb', rgbSpaceCss(bubbleBottomRgb));
  root.style.setProperty('--custom-bubble-bot-top-rgb', rgbSpaceCss(bubbleBotTopRgb));
  root.style.setProperty('--custom-bubble-bot-bottom-rgb', rgbSpaceCss(bubbleBotBottomRgb));

  root.style.setProperty('--background', safe.bg);
  root.style.setProperty('--surface-1', safe.surface);
  root.style.setProperty('--border', safe.border);
  root.style.setProperty('--foreground', safe.text);
  root.style.setProperty('--muted', `rgb(${rgbSpaceCss(textRgb)} / 0.65)`);
  root.style.setProperty('--accent', safe.accent);
  root.style.setProperty('--accent-glow', safe.glow);

  // Update theme-color meta tag if present
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', safe.bg);
  }
}

export interface AppearanceState {
  theme: string;
  themePresets: ThemePreset[];
  fontFamily: string;
  fontSize: number; // 11 - 22 (Master scale)
  chatFontSize: number; // 11 - 22
  sidebarFontSize: number; // 11 - 22
  workspaceFontSize: number; // 11 - 22
  modalFontSize: number; // 11 - 22
  setTheme: (presetId: string) => void;
  setPresetColor: (presetId: string, key: CustomThemeColorKey, color: string) => void;
  setFontFamily: (font: string) => void;
  setFontSize: (size: number) => void;
  setChatFontSize: (size: number) => void;
  setSidebarFontSize: (size: number) => void;
  setWorkspaceFontSize: (size: number) => void;
  setModalFontSize: (size: number) => void;
  syncAllFontSizes: () => void;
  resetDefaults: () => void;
}

export const useAppearanceStore = create<AppearanceState>((set, get) => {
  let initialTheme = DEFAULT_THEME_ID;
  let initialThemePresets: ThemePreset[] = cloneDefaultThemePresets();
  let initialFont = DEFAULT_FONT_ID;
  let initialFontSize = DEFAULT_FONT_SIZE;
  let initialChatSize = DEFAULT_CHAT_SIZE;
  let initialSidebarSize = DEFAULT_SIDEBAR_SIZE;
  let initialWorkspaceSize = DEFAULT_WORKSPACE_SIZE;
  let initialModalSize = DEFAULT_MODAL_SIZE;

  if (typeof window !== 'undefined') {
    try {
      const storedPresets = localStorage.getItem(STORAGE_KEY_THEME_PRESETS);
      if (storedPresets) {
        initialThemePresets = sanitizeThemePresets(JSON.parse(storedPresets));
      } else {
        // Migrate legacy custom colors into Preset 6 if present
        const storedLegacyColors = localStorage.getItem(STORAGE_KEY_CUSTOM_COLORS);
        if (storedLegacyColors) {
          initialThemePresets[5] = {
            ...initialThemePresets[5],
            colors: sanitizeColors(JSON.parse(storedLegacyColors), initialThemePresets[5].colors),
          };
        }
      }

      const storedTheme = localStorage.getItem(STORAGE_KEY_THEME);
      if (storedTheme) {
        const mapped = LEGACY_THEME_ID_MAP[storedTheme] ?? storedTheme;
        if (initialThemePresets.some((p) => p.id === mapped)) {
          initialTheme = mapped;
          if (mapped !== storedTheme) {
            localStorage.setItem(STORAGE_KEY_THEME, mapped);
          }
        }
      }

      const storedFont = localStorage.getItem(STORAGE_KEY_FONT);
      if (storedFont && FONT_OPTIONS.some((f) => f.id === storedFont)) {
        initialFont = storedFont;
      }
      const storedFontSize = localStorage.getItem(STORAGE_KEY_FONT_SIZE);
      if (storedFontSize) {
        const parsed = parseInt(storedFontSize, 10);
        if (!isNaN(parsed) && parsed >= 11 && parsed <= 22) {
          initialFontSize = parsed;
          initialChatSize = parsed;
          initialSidebarSize = parsed;
          initialWorkspaceSize = parsed;
          initialModalSize = parsed;
        }
      }
      const storedChatSize = localStorage.getItem(STORAGE_KEY_CHAT_SIZE);
      if (storedChatSize) {
        const parsed = parseInt(storedChatSize, 10);
        if (!isNaN(parsed) && parsed >= 10 && parsed <= 26) {
          initialChatSize = parsed;
        }
      }
      const storedSidebarSize = localStorage.getItem(STORAGE_KEY_SIDEBAR_SIZE);
      if (storedSidebarSize) {
        const parsed = parseInt(storedSidebarSize, 10);
        if (!isNaN(parsed) && parsed >= 10 && parsed <= 26) {
          initialSidebarSize = parsed;
        }
      }
      const storedWorkspaceSize = localStorage.getItem(STORAGE_KEY_WORKSPACE_SIZE);
      if (storedWorkspaceSize) {
        const parsed = parseInt(storedWorkspaceSize, 10);
        if (!isNaN(parsed) && parsed >= 10 && parsed <= 26) {
          initialWorkspaceSize = parsed;
        }
      }
      const storedModalSize = localStorage.getItem(STORAGE_KEY_MODAL_SIZE);
      if (storedModalSize) {
        const parsed = parseInt(storedModalSize, 10);
        if (!isNaN(parsed) && parsed >= 10 && parsed <= 26) {
          initialModalSize = parsed;
        }
      }
    } catch {
      // ignore
    }

    const activePreset =
      initialThemePresets.find((p) => p.id === initialTheme) ?? initialThemePresets[1];

    // Apply styles immediately on store initialization
    applyAppearanceStyles(
      initialFont,
      initialFontSize,
      initialChatSize,
      activePreset.colors,
      initialSidebarSize,
      initialModalSize,
      initialWorkspaceSize,
    );
  }

  const getActiveColors = (presets: ThemePreset[], themeId: string): CustomThemeColors => {
    const found = presets.find((p) => p.id === themeId) ?? presets[0];
    return found.colors;
  };

  const syncDom = (overrides?: Partial<AppearanceState>) => {
    const s = { ...get(), ...overrides };
    const activeColors = getActiveColors(s.themePresets, s.theme);
    applyAppearanceStyles(
      s.fontFamily,
      s.fontSize,
      s.chatFontSize,
      activeColors,
      s.sidebarFontSize,
      s.modalFontSize,
      s.workspaceFontSize,
    );
  };

  return {
    theme: initialTheme,
    themePresets: initialThemePresets,
    fontFamily: initialFont,
    fontSize: initialFontSize,
    chatFontSize: initialChatSize,
    sidebarFontSize: initialSidebarSize,
    workspaceFontSize: initialWorkspaceSize,
    modalFontSize: initialModalSize,

    setTheme: (presetId: string) => {
      const state = get();
      const target = state.themePresets.find((p) => p.id === presetId);
      if (!target) return;
      set({ theme: target.id });
      syncDom({ theme: target.id });
      try {
        localStorage.setItem(STORAGE_KEY_THEME, target.id);
        localStorage.setItem(STORAGE_KEY_CUSTOM_COLORS, JSON.stringify(target.colors));
      } catch {
        // ignore
      }
    },

    setPresetColor: (presetId: string, key: CustomThemeColorKey, color: string) => {
      if (!isValidHexColor(color)) return;
      const normalized = color.toLowerCase();
      const state = get();
      let updatedPreset: ThemePreset | undefined;
      const nextPresets = state.themePresets.map((preset) => {
        if (preset.id !== presetId) return preset;
        updatedPreset = {
          ...preset,
          colors: {
            ...preset.colors,
            [key]: normalized,
          },
        };
        return updatedPreset;
      });
      if (!updatedPreset) return;

      set({ themePresets: nextPresets, theme: updatedPreset.id });
      syncDom({ themePresets: nextPresets, theme: updatedPreset.id });
      try {
        localStorage.setItem(STORAGE_KEY_THEME_PRESETS, JSON.stringify(nextPresets));
        localStorage.setItem(STORAGE_KEY_THEME, updatedPreset.id);
        localStorage.setItem(STORAGE_KEY_CUSTOM_COLORS, JSON.stringify(updatedPreset.colors));
      } catch {
        // ignore
      }
    },

    setFontFamily: (font: string) => {
      set({ fontFamily: font });
      syncDom({ fontFamily: font });
      try {
        localStorage.setItem(STORAGE_KEY_FONT, font);
      } catch {
        // ignore
      }
    },

    setFontSize: (size: number) => {
      set({
        fontSize: size,
        chatFontSize: size,
        sidebarFontSize: size,
        workspaceFontSize: size,
        modalFontSize: size,
      });
      syncDom({
        fontSize: size,
        chatFontSize: size,
        sidebarFontSize: size,
        workspaceFontSize: size,
        modalFontSize: size,
      });
      try {
        const serialized = String(size);
        localStorage.setItem(STORAGE_KEY_FONT_SIZE, serialized);
        localStorage.setItem(STORAGE_KEY_CHAT_SIZE, serialized);
        localStorage.setItem(STORAGE_KEY_SIDEBAR_SIZE, serialized);
        localStorage.setItem(STORAGE_KEY_WORKSPACE_SIZE, serialized);
        localStorage.setItem(STORAGE_KEY_MODAL_SIZE, serialized);
      } catch {
        // ignore
      }
    },

    setChatFontSize: (size: number) => {
      set({ chatFontSize: size });
      syncDom({ chatFontSize: size });
      try {
        localStorage.setItem(STORAGE_KEY_CHAT_SIZE, String(size));
      } catch {
        // ignore
      }
    },

    setSidebarFontSize: (size: number) => {
      set({ sidebarFontSize: size });
      syncDom({ sidebarFontSize: size });
      try {
        localStorage.setItem(STORAGE_KEY_SIDEBAR_SIZE, String(size));
      } catch {
        // ignore
      }
    },

    setWorkspaceFontSize: (size: number) => {
      set({ workspaceFontSize: size });
      syncDom({ workspaceFontSize: size });
      try {
        localStorage.setItem(STORAGE_KEY_WORKSPACE_SIZE, String(size));
      } catch {
        // ignore
      }
    },

    setModalFontSize: (size: number) => {
      set({ modalFontSize: size });
      syncDom({ modalFontSize: size });
      try {
        localStorage.setItem(STORAGE_KEY_MODAL_SIZE, String(size));
      } catch {
        // ignore
      }
    },

    syncAllFontSizes: () => {
      const { fontSize } = get();
      get().setFontSize(fontSize);
    },

    resetDefaults: () => {
      const nextPresets = cloneDefaultThemePresets();
      set({
        theme: DEFAULT_THEME_ID,
        themePresets: nextPresets,
        fontFamily: DEFAULT_FONT_ID,
        fontSize: DEFAULT_FONT_SIZE,
        chatFontSize: DEFAULT_CHAT_SIZE,
        sidebarFontSize: DEFAULT_SIDEBAR_SIZE,
        workspaceFontSize: DEFAULT_WORKSPACE_SIZE,
        modalFontSize: DEFAULT_MODAL_SIZE,
      });
      syncDom({
        theme: DEFAULT_THEME_ID,
        themePresets: nextPresets,
        fontFamily: DEFAULT_FONT_ID,
        fontSize: DEFAULT_FONT_SIZE,
        chatFontSize: DEFAULT_CHAT_SIZE,
        sidebarFontSize: DEFAULT_SIDEBAR_SIZE,
        workspaceFontSize: DEFAULT_WORKSPACE_SIZE,
        modalFontSize: DEFAULT_MODAL_SIZE,
      });
      try {
        localStorage.removeItem(STORAGE_KEY_THEME);
        localStorage.removeItem(STORAGE_KEY_THEME_PRESETS);
        localStorage.removeItem(STORAGE_KEY_CUSTOM_COLORS);
        localStorage.removeItem(STORAGE_KEY_FONT);
        localStorage.removeItem(STORAGE_KEY_FONT_SIZE);
        localStorage.removeItem(STORAGE_KEY_CHAT_SIZE);
        localStorage.removeItem(STORAGE_KEY_SIDEBAR_SIZE);
        localStorage.removeItem(STORAGE_KEY_WORKSPACE_SIZE);
        localStorage.removeItem(STORAGE_KEY_MODAL_SIZE);
      } catch {
        // ignore
      }
    },
  };
});
