import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/client/data-client',
  // Reads the workspace's @hk/* paths from the tsconfig files.
  resolve: { tsconfigPaths: true },
  test: {
    name: 'client-data-client',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    reporters: ['default'],
  },
});
