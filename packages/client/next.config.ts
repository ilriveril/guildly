import type { NextConfig } from "next";
import path from "node:path";

const repoRoot = path.join(__dirname, "../..");

// Share the monorepo-root .env with the client (NEXT_PUBLIC_* + GUILDLY_API_URL).
try {
  process.loadEnvFile(path.join(repoRoot, ".env"));
} catch {
  // no root .env — fine (e.g. Docker builds)
}

const apiUrl = process.env.GUILDLY_API_URL ?? "http://localhost:4000";

const allowedOrigins = ["localhost:3000"];

if (process.env.GUILDLY_PROXY_TOKEN || process.env.GUILDLY_TUNNEL_ENABLED === "true") {
  allowedOrigins.push("*.trycloudflare.com");
}

if (process.env.ALLOWED_ORIGINS) {
  allowedOrigins.push(
    ...process.env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean),
  );
}

const forceHttps =
  process.env.FORCE_HTTPS === "true" || process.env.FORCE_HTTPS === "1";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ...(forceHttps
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  transpilePackages: ["@guildly/shared"],
  poweredByHeader: false,
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    turbopackFileSystemCacheForBuild: false,
    serverActions: {
      allowedOrigins,
    },
  },
  turbopack: {
    root: repoRoot,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // Dev convenience: proxy REST calls to the Fastify daemon so the session
  // cookie stays first-party. In production a reverse proxy (Caddy) routes
  // /api and /gateway straight to the server.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
  async redirects() {
    if (!forceHttps) return [];
    return [
      {
        source: "/:path*",
        has: [
          { type: "header", key: "x-forwarded-proto", value: "http" },
          { type: "host", value: "(?<host>.+)" },
        ],
        destination: "https://:host/:path*",
        permanent: true,
      },
    ];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
