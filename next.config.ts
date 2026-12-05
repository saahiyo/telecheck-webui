import type { NextConfig } from 'next';
import path from 'path';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  allowedDevOrigins: ['http://localhost:3000', '172.29.96.1'],
  devIndicators: false,
  turbopack: {},
  async rewrites() {
    // First-party proxy so Brave Shields don't block third-party analytics hosts.
    return [
      {
        source: '/oa.js',
        destination: 'https://analytics-collect.ship.biz.id/oa.js',
      },
      {
        source: '/oa-collect/:path*',
        destination: 'https://analytics-collect.ship.biz.id/:path*',
      },
      {
        source: '/umami.js',
        destination: 'https://umami.ship.biz.id/script.js',
      },
      {
        source: '/u/api/send',
        destination: 'https://umami.ship.biz.id/api/send',
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      'firebase/app': path.resolve(process.cwd(), 'node_modules/firebase/app/dist/esm/index.esm.js'),
      'firebase/auth': path.resolve(process.cwd(), 'node_modules/firebase/auth/dist/esm/index.esm.js'),
    };
    return config;
  },
};

export default nextConfig;
