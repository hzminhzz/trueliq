import type { NextConfig } from 'next';

// Next.js App Router embeds inline RSC flight/hydration scripts unless
// per-request CSP nonces are injected via middleware; keep object-src and
// frame-ancestors strictly locked down while allowing hydration + Wallet Standard.
function resolveApiConnectOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))
    ) {
      return ` ${parsed.origin}`;
    }
  } catch {
    // Ignore malformed env value and fall back to localhost in non-prod.
  }
  return process.env.NODE_ENV !== 'production' ? ' http://localhost:8787' : '';
}

const API_CONNECT_SRC = resolveApiConnectOrigin();

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "img-src 'self' https: data:",
  `connect-src 'self' https:${API_CONNECT_SRC}`,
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
