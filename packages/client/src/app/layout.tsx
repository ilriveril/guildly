import type { Metadata, Viewport } from 'next';
import './globals.css';
import { PwaProvider } from '@/components/pwa/pwa-provider';
import { DesktopShell } from '@/components/desktop/desktop-shell';

export const metadata: Metadata = {
  title: {
    default: 'Guildly — Sovereign Community Workspace',
    template: '%s — Guildly',
  },
  description: 'High-speed, self-hosted real-time community platform with native AI agents and interactive web integrations.',
  robots: {
    index: false,
    follow: false,
  },
  openGraph: {
    type: 'website',
    siteName: 'Guildly',
    title: 'Guildly — Sovereign Community Workspace',
    description: 'High-speed, self-hosted real-time community platform with peer-to-peer WebRTC voice, collaborative canvases, and native AI agents.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Guildly — Sovereign Community Workspace',
    description: 'High-speed, self-hosted real-time community platform with peer-to-peer WebRTC voice, collaborative canvases, and native AI agents.',
  },
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Guildly',
  },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '48x48' },
      { url: '/icons/icon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [
      { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  },
};

export const viewport: Viewport = {
  themeColor: '#0c0f17',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark h-full antialiased" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){
              try {
                var hexRe = /^#[0-9a-fA-F]{6}$/;
                var def = { bg: '#060a10', surface: '#080e17', accent: '#06b6d4', glow: '#22d3ee', secondary: '#a855f7', border: '#1b2d44', text: '#e6eef8', bot: '#0c1c30' };
                var parsed = {};
                try {
                  var raw = localStorage.getItem('guildly:appearance:custom-colors');
                  if (raw) parsed = JSON.parse(raw) || {};
                } catch(e) {}
                document.documentElement.setAttribute('data-theme', 'custom');
                var toRgb = function(h) {
                  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
                };
                var mix = function(a, b, w) {
                  var inv = 1 - w;
                  return [Math.round(a[0] * inv + b[0] * w), Math.round(a[1] * inv + b[1] * w), Math.round(a[2] * inv + b[2] * w)];
                };
                var toHex = function(rgb) {
                  return '#' + rgb.map(function(v){ return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'); }).join('');
                };
                var sp = function(rgb) { return rgb[0] + ' ' + rgb[1] + ' ' + rgb[2]; };
                var bg = hexRe.test(parsed.bg) ? parsed.bg.toLowerCase() : def.bg;
                var accent = hexRe.test(parsed.accent) ? parsed.accent.toLowerCase() : def.accent;
                var glow = hexRe.test(parsed.glow) ? parsed.glow.toLowerCase() : def.glow;
                var secondary = hexRe.test(parsed.secondary) ? parsed.secondary.toLowerCase() : def.secondary;
                var bgRgb = toRgb(bg);
                var accentRgb = toRgb(accent);
                var surface = hexRe.test(parsed.surface) ? parsed.surface.toLowerCase() : toHex(mix(bgRgb, accentRgb, 0.06));
                var border = hexRe.test(parsed.border) ? parsed.border.toLowerCase() : toHex(mix(bgRgb, accentRgb, 0.22));
                var text = hexRe.test(parsed.text) ? parsed.text.toLowerCase() : def.text;
                var bot = hexRe.test(parsed.bot) ? parsed.bot.toLowerCase() : toHex(mix(bgRgb, accentRgb, 0.2));
                var surfaceRgb = toRgb(surface);
                var borderRgb = toRgb(border);
                var textRgb = toRgb(text);
                var glowRgb = toRgb(glow);
                var secondaryRgb = toRgb(secondary);
                var botRgb = toRgb(bot);
                var s = document.documentElement.style;
                s.setProperty('--custom-bg', bg);
                s.setProperty('--custom-surface', surface);
                s.setProperty('--custom-accent', accent);
                s.setProperty('--custom-glow', glow);
                s.setProperty('--custom-secondary', secondary);
                s.setProperty('--custom-border', border);
                s.setProperty('--custom-text', text);
                s.setProperty('--custom-bot', bot);
                s.setProperty('--custom-bg-rgb', sp(bgRgb));
                s.setProperty('--custom-surface-rgb', sp(surfaceRgb));
                s.setProperty('--custom-chrome-rgb', sp(mix(bgRgb, surfaceRgb, 0.72)));
                s.setProperty('--custom-deep-rgb', sp(mix(bgRgb, [0, 0, 0], 0.14)));
                s.setProperty('--custom-accent-rgb', sp(accentRgb));
                s.setProperty('--custom-glow-rgb', sp(glowRgb));
                s.setProperty('--custom-secondary-rgb', sp(secondaryRgb));
                s.setProperty('--custom-border-rgb', sp(borderRgb));
                s.setProperty('--custom-text-rgb', sp(textRgb));
                s.setProperty('--custom-bubble-top-rgb', sp(mix(surfaceRgb, accentRgb, 0.14)));
                s.setProperty('--custom-bubble-bottom-rgb', sp(mix(surfaceRgb, bgRgb, 0.35)));
                s.setProperty('--custom-bubble-bot-top-rgb', sp(mix(botRgb, accentRgb, 0.12)));
                s.setProperty('--custom-bubble-bot-bottom-rgb', sp(mix(botRgb, bgRgb, 0.32)));
                s.setProperty('--background', bg);
                s.setProperty('--surface-1', surface);
                s.setProperty('--border', border);
                s.setProperty('--foreground', text);
                s.setProperty('--muted', 'rgb(' + sp(textRgb) + ' / 0.65)');
                s.setProperty('--accent', accent);
                s.setProperty('--accent-glow', glow);
                var f = localStorage.getItem('guildly:appearance:font');
                var fs = localStorage.getItem('guildly:appearance:font-size');
                var cs = localStorage.getItem('guildly:appearance:chat-size') || fs;
                var ss = localStorage.getItem('guildly:appearance:sidebar-size') || fs;
                var ws = localStorage.getItem('guildly:appearance:workspace-size') || fs;
                var ms = localStorage.getItem('guildly:appearance:modal-size') || fs;
                if (fs) document.documentElement.style.fontSize = fs + 'px';
                if (cs) document.documentElement.style.setProperty('--chat-font-size', cs + 'px');
                if (ss) document.documentElement.style.setProperty('--sidebar-font-size', ss + 'px');
                if (ws) document.documentElement.style.setProperty('--workspace-font-size', ws + 'px');
                if (ms) document.documentElement.style.setProperty('--modal-font-size', ms + 'px');
                var map = {
                  cyber: '"Rajdhani", "Segoe UI", system-ui, sans-serif',
                  mono: '"JetBrains Mono", "Cascadia Code", "Fira Code", monospace',
                  space: '"Space Grotesk", system-ui, sans-serif',
                  orbitron: '"Orbitron", system-ui, sans-serif',
                  outfit: '"Outfit", system-ui, sans-serif',
                  serif: '"Merriweather", Georgia, "Times New Roman", serif'
                };
                var fontUrls = {
                  cyber: 'https://fonts.googleapis.com/css2?family=Rajdhani:wght@500;600;700&display=swap',
                  mono: 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&display=swap',
                  space: 'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&display=swap',
                  orbitron: 'https://fonts.googleapis.com/css2?family=Orbitron:wght@500;600;700;800&display=swap',
                  outfit: 'https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&display=swap',
                  serif: 'https://fonts.googleapis.com/css2?family=Merriweather:ital,wght@0,400;0,700;1,400&display=swap'
                };
                if (f && map[f]) {
                  document.documentElement.style.setProperty('--font-sans', map[f]);
                  document.documentElement.style.setProperty('--font-family-sans', map[f]);
                  document.documentElement.setAttribute('data-font', f);
                  if (fontUrls[f] && !document.getElementById('guildly-google-font-' + f)) {
                    var lnk = document.createElement('link');
                    lnk.id = 'guildly-google-font-' + f;
                    lnk.rel = 'stylesheet';
                    lnk.href = fontUrls[f];
                    document.head.appendChild(lnk);
                  }
                }
              } catch(e) {}
            })();`,
          }}
        />
      </head>
      <body
        className="h-full bg-[#0b0d12] text-[#e6e9f0] flex flex-col overflow-hidden"
        suppressHydrationWarning
      >
        <DesktopShell />
        <PwaProvider />
        {children}
      </body>
    </html>
  );
}
