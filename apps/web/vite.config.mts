import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * The gateway the dev server sends /v1 to: the Compose stack's
 * (pnpm stack:up). The page and the API are then one origin, as in
 * production, so the gateway's SameSite=Strict refresh cookie works.
 */
const gateway = process.env['HK_GATEWAY_URL'] ?? 'http://127.0.0.1:3300';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/web',
  plugins: [react(), tailwindcss()],
  // Reads the workspace's @hk/* paths from the tsconfig files.
  resolve: { tsconfigPaths: true },
  // "localhost": browsers keep a Secure cookie sent over plain HTTP there.
  server: {
    host: 'localhost',
    port: 4200,
    strictPort: true,
    proxy: { '/v1': { target: gateway, changeOrigin: true } },
  },
  preview: {
    host: 'localhost',
    port: 4300,
    strictPort: true,
    proxy: { '/v1': { target: gateway, changeOrigin: true } },
  },
  build: {
    outDir: '../../dist/apps/web',
    emptyOutDir: true,
    reportCompressedSize: true,
  },
  test: {
    name: 'web',
    watch: false,
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.spec.{ts,tsx}'],
    reporters: ['default'],
  },
});
