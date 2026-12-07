import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Guildly — Sovereign Community Workspace',
    short_name: 'Guildly',
    description: 'High-speed, sovereign real-time community, voice & AI platform.',
    start_url: '/',
    display: 'standalone',
    background_color: '#07090e',
    theme_color: '#0c0f17',
    orientation: 'any',
    scope: '/',
    categories: ['social', 'productivity', 'utilities'],
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/icons/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any',
      },
    ],
    shortcuts: [
      {
        name: 'General Chat',
        short_name: 'Chat',
        description: 'Open Guildly general text channel',
        url: '/',
        icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }],
      },
    ],
  };
}
