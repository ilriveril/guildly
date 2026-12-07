import { ImageResponse } from 'next/og';

export const alt = 'Guildly — Sovereign Community Workspace';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '64px 72px',
          background: 'linear-gradient(135deg, #070b12 0%, #0d1626 52%, #09131f 100%)',
          color: '#e6eef8',
          fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '20px' }}>
          <div
            style={{
              width: '72px',
              height: '72px',
              borderRadius: '20px',
              background: 'rgba(6, 182, 212, 0.16)',
              border: '2px solid rgba(34, 211, 238, 0.55)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '40px',
              fontWeight: 800,
              color: '#67e8f9',
            }}
          >
            G
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ fontSize: '36px', fontWeight: 700, letterSpacing: '-0.02em' }}>
              Guildly
            </div>
            <div style={{ fontSize: '18px', color: '#94a8c4' }}>
              Sovereign Self-Hosted Community Platform
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px', maxWidth: '960px' }}>
          <div
            style={{
              fontSize: '56px',
              fontWeight: 800,
              lineHeight: 1.12,
              letterSpacing: '-0.03em',
              color: '#f8fafc',
            }}
          >
            Private Real-Time Chat, Voice &amp; AI Workspaces
          </div>
          <div style={{ fontSize: '24px', lineHeight: 1.45, color: '#9fb0c7' }}>
            Zero cloud lock-in. Peer-to-peer WebRTC voice &amp; screen share, collaborative canvases,
            and local or cloud AI agents — running on your own hardware.
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          {['Self-Hosted', 'WebRTC Voice', 'Local AI Agents', 'Argon2id + 2FA'].map((badge) => (
            <div
              key={badge}
              style={{
                padding: '10px 20px',
                borderRadius: '999px',
                background: 'rgba(15, 24, 38, 0.9)',
                border: '1px solid rgba(34, 211, 238, 0.35)',
                color: '#a5f3fc',
                fontSize: '18px',
                fontWeight: 600,
              }}
            >
              {badge}
            </div>
          ))}
        </div>
      </div>
    ),
    { ...size },
  );
}
