import { I18nProvider, type Catalogs } from '@hk/client/i18n';
import type { ReactNode } from 'react';
import { I18nProvider as AriaI18nProvider } from 'react-aria-components';

export interface ClientProviderProps {
  /** The whole locale tag: "fr-CM", "ar-AE". */
  readonly locale: string;
  /** The app's catalogs, the design system's among them. */
  readonly catalogs: Catalogs;
  readonly children: ReactNode;
}

/**
 * What every client app puts at its root: the messages and formatting of
 * the locale, and the same locale for React Aria, which turns arrow keys,
 * popovers and dates around for right to left.
 */
export function ClientProvider({
  locale,
  catalogs,
  children,
}: ClientProviderProps) {
  return (
    <I18nProvider locale={locale} catalogs={catalogs}>
      <AriaI18nProvider locale={locale}>{children}</AriaI18nProvider>
    </I18nProvider>
  );
}
