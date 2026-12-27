import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'export',
  // Static exports are committed under site/. A fixed build ID keeps the
  // generated RSC payload byte-for-byte reproducible across release builds.
  generateBuildId: async () => 'mailshade-static-v1',
  trailingSlash: true,
  images: { unoptimized: true },
  turbopack: {
    root: __dirname,
  },
};

export default nextConfig;
