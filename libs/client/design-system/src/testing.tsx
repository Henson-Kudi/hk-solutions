import { COMMON_MESSAGES, mergeCatalogs } from '@hk/client/i18n';
import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { ClientProvider } from './components/client-provider';
import { DESIGN_SYSTEM_MESSAGES } from './messages';

const CATALOGS = mergeCatalogs(COMMON_MESSAGES, DESIGN_SYSTEM_MESSAGES);

/**
 * Renders inside the provider an app would give it. The provider is the
 * wrapper, so a rerender keeps it.
 */
export const renderIn = (
  locale: string,
  node: ReactElement,
  options: { readonly navigate?: (path: string) => void } = {},
): RenderResult =>
  render(node, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ClientProvider
        locale={locale}
        catalogs={CATALOGS}
        navigate={options.navigate}
      >
        {children}
      </ClientProvider>
    ),
  });
