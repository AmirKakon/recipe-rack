import type {NextConfig} from 'next';

const nextConfig: NextConfig = {
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  experimental: {
    serverActions: {
      // Recipe scans send photos/PDFs as base64 to a server action; the 1 MB default rejects them.
      bodySizeLimit: '20mb',
    },
  },
  // Serve the Firebase Auth handler same-origin. authDomain is set to this
  // app's own domain (see apphosting.yaml + resolveAuthDomain), so sign-in
  // requests /__/auth/* here and we proxy them to the Firebase-hosted
  // handler. Cross-domain auth (firebaseapp.com) breaks on iOS Safari and
  // in-app browsers (WhatsApp etc.) where storage partitioning makes the
  // redirect flow fail with "missing initial state". /__/firebase/* is
  // proxied too because the handler fetches its config from there.
  async rewrites() {
    return [
      {
        source: '/__/auth/:path*',
        destination: 'https://recipe-rack-ighp8.firebaseapp.com/__/auth/:path*',
      },
      {
        source: '/__/firebase/:path*',
        destination: 'https://recipe-rack-ighp8.firebaseapp.com/__/firebase/:path*',
      },
    ];
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'placehold.co',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'firebasestorage.googleapis.com',
        port: '',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;
