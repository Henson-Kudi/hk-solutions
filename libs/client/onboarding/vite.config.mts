import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/client/onboarding',
  plugins: [react()],
  // Reads the workspace's @hk/* paths from the tsconfig files.
  resolve: { tsconfigPaths: true },
  test: {
    name: 'client-onboarding',
    watch: false,
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.spec.{ts,tsx}'],
    reporters: ['default'],
  },
});
