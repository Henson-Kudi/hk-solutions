import { COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import type { Decorator, Preview } from '@storybook/react-vite';
import { ClientProvider, DESIGN_SYSTEM_MESSAGES } from '../src';

const CATALOGS = mergeCatalogs(COMMON_MESSAGES, DESIGN_SYSTEM_MESSAGES);

/**
 * Every story in a locale and a theme from the toolbar; the visual tests
 * pick them by URL (?globals=locale:ar-AE;theme:dark). ClientProvider puts
 * them on <html>, as in the apps; a story with parameters.bleed fills the
 * page, as the app frame does.
 */
const withClient: Decorator = (Story, context) => {
  const locale = String(context.globals['locale'] ?? 'en');
  const theme = context.globals['theme'] === 'dark' ? 'dark' : 'light';
  const bleed = context.parameters['bleed'] === true;
  return (
    <ClientProvider locale={locale} catalogs={CATALOGS} theme={theme}>
      <div
        className={`min-h-screen bg-surface-page font-sans text-body text-ink ${bleed ? '' : 'p-6'}`}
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
