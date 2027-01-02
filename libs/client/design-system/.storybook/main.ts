import type { StorybookConfig } from '@storybook/react-vite';

const config: StorybookConfig = {
  // One Storybook for the client libs, so the visual tests see them all.
  stories: [
    '../src/**/*.stories.tsx',
    '../../forms/src/**/*.stories.tsx',
    '../../auth/src/**/*.stories.tsx',
    '../../onboarding/src/**/*.stories.tsx',
    '../../settings/src/**/*.stories.tsx',
  ],
  framework: { name: '@storybook/react-vite', options: {} },
  core: { disableTelemetry: true },
  async viteFinal(viteConfig) {
    const { mergeConfig } = await import('vite');
    const { default: tailwindcss } = await import('@tailwindcss/vite');
    return mergeConfig(viteConfig, {
      plugins: [tailwindcss()],
      resolve: { tsconfigPaths: true },
    });
  },
};

export default config;
