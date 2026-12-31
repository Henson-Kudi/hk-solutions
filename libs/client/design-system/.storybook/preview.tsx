import { COMMON_MESSAGES, directionOf, mergeCatalogs } from '@hk/client/i18n';
import type { Decorator, Preview } from '@storybook/react-vite';
import { ClientProvider, DESIGN_SYSTEM_MESSAGES } from '../src';

const CATALOGS = mergeCatalogs(COMMON_MESSAGES, DESIGN_SYSTEM_MESSAGES);

/**
 * Every story in a locale and a theme from the toolbar; the visual tests
 * pick them by URL (?globals=locale:ar-AE;theme:dark).
 */
const withClient: Decorator = (Story, context) => {
  const locale = String(context.globals['locale'] ?? 'en');
  const theme = String(context.globals['theme'] ?? 'light');
  return (
    <ClientProvider locale={locale} catalogs={CATALOGS}>
      <div
        data-theme={theme}
        lang={locale}
        dir={directionOf(locale)}
        className="min-h-screen bg-surface-page p-6 font-sans text-body text-ink"
      >
        <Story />
      </div>
    </ClientProvider>
  );
};

const preview: Preview = {
  decorators: [withClient],
  globalTypes: {
    locale: {
      description: 'Language and region',
      toolbar: {
        icon: 'globe',
        items: [
          { value: 'en', title: 'English' },
          { value: 'fr-CM', title: 'Français (Cameroun)' },
          { value: 'ar-AE', title: 'العربية (الإمارات)' },
        ],
      },
    },
    theme: {
      description: 'Theme',
      toolbar: {
        icon: 'mirror',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
      },
    },
  },
  initialGlobals: { locale: 'en', theme: 'light' },
  parameters: { layout: 'fullscreen' },
};

export default preview;
