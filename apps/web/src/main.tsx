import { preloadFlags } from '@hk/client/design-system';
import { matchLocale } from '@hk/client/i18n';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { App, ROUTES } from './app/app';
import { browserServices } from './app/services';
import { createQueryClient } from './business/queries';

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root');

// The phone field's flags load beside the first screen, not in its way.
void preloadFlags();

createRoot(root).render(
  <StrictMode>
    <App
      services={browserServices()}
      queryClient={createQueryClient()}
      router={createBrowserRouter(ROUTES)}
      locale={matchLocale(navigator.languages)}
    />
  </StrictMode>,
);
