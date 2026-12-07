import type { NextConfig } from 'next';

// Next.js App Router embeds inline RSC flight/hydration scripts unless
// per-request CSP nonces are injected via middleware; keep object-src and
// frame-ancestors strictly locked down while allowing hydration + Wallet Standard.
const DEV_CONNECT_SRC = process.env.NODE_ENV !== 'production' ? ' http://localhost:8787' : '';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "img-src 'self' https: data:",
  `connect-src 'self' https:${DEV_CONNECT_SRC}`,
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline'",
].join('; ');

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY },
        ],
      },
    ];
  },
};

export default nextConfig;
