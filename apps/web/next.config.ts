import type { NextConfig } from 'next';

// Static export for Cloudflare Pages (`out/`).
// Security headers (CSP, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy)
// are enforced at the edge via `public/_headers` (copied into `out/_headers`).
const nextConfig: NextConfig = {
  output: 'export',
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
