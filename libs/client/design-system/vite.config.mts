import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/client/design-system',
  plugins: [react(), tailwindcss()],
  // Reads the workspace's @hk/* paths from the tsconfig files.
  resolve: { tsconfigPaths: true },
  test: {
    name: 'client-design-system',
    watch: false,
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.spec.{ts,tsx}'],
    reporters: ['default'],
  },
});
