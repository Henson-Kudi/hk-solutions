import { COMMON_MESSAGES, mergeCatalogs, type Catalogs } from '@hk/client/i18n';
import type { Decorator, Preview } from '@storybook/react-vite';
import { ClientProvider, DESIGN_SYSTEM_MESSAGES, preloadFlags } from '../src';

const CATALOGS = mergeCatalogs(COMMON_MESSAGES, DESIGN_SYSTEM_MESSAGES);
const withStoryCatalogs = new Map<readonly Catalogs[], Catalogs>();

/**
 * Every story in a locale and a theme from the toolbar; the visual tests
 * pick them by URL (?globals=locale:ar-AE;theme:dark). ClientProvider puts
 * them on <html>, as in the apps; a story with parameters.bleed fills the
 * page, as the app frame does. A lib that builds on this one (forms)
 * brings its words as parameters.catalogs: imported here, it would make
 * the design system depend on it.
 */
const withClient: Decorator = (Story, context) => {
  const locale = String(context.globals['locale'] ?? 'en');
  const theme = context.globals['theme'] === 'dark' ? 'dark' : 'light';
  const bleed = context.parameters['bleed'] === true;
  const extra = context.parameters['catalogs'] as
    readonly Catalogs[] | undefined;
  let catalogs = CATALOGS;
  if (extra !== undefined) {
    catalogs =
      withStoryCatalogs.get(extra) ?? mergeCatalogs(CATALOGS, ...extra);
    withStoryCatalogs.set(extra, catalogs);
  }
  return (
    <ClientProvider locale={locale} catalogs={catalogs} theme={theme}>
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
  // The flags load after the page in an app; here first, so screenshots hold still.
  loaders: [async () => ({ flags: await preloadFlags() })],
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
