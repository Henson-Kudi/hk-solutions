import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Client libs are ES modules tested with Vitest (ADR 0129); server libs
// stay on Jest.
export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/client/i18n',
  plugins: [react()],
  // Reads the workspace's @hk/* paths from the tsconfig files.
  resolve: { tsconfigPaths: true },
  test: {
    name: 'client-i18n',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.{ts,tsx}'],
    reporters: ['default'],
  },
});
