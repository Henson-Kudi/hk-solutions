import { applyLocale, I18nProvider, type Catalogs } from '@hk/client/i18n';
import { useLayoutEffect, type ReactNode } from 'react';
import { ToastHost } from './toast';
import {
  I18nProvider as AriaI18nProvider,
  RouterProvider,
} from 'react-aria-components';

export interface ClientProviderProps {
  /** The whole locale tag: "fr-CM", "ar-AE". */
  readonly locale: string;
  /** The app's catalogs, the design system's among them. */
  readonly catalogs: Catalogs;
  readonly children: ReactNode;
  /**
   * The app router's navigate: links (SideNav, Link) then move without a
   * page load. Left out, they are ordinary links.
   */
  readonly navigate?: (path: string) => void;
  /** Sets the theme on <html>; left out, the page keeps the one it has. */
  readonly theme?: 'light' | 'dark';
}

/**
 * What every client app puts at its root: the messages and formatting of
 * the locale, and the same locale for React Aria, which turns arrow keys,
 * popovers and dates around for right to left.
 *
 * The language, direction and theme go on <html>, so dialogs, sheets and
 * menus, which React Aria renders at the end of the page, inherit them.
 * It also holds the app's toasts (useToast).
 */
export function ClientProvider({
  locale,
  catalogs,
  children,
  navigate,
  theme,
}: ClientProviderProps) {
  useLayoutEffect(() => {
    applyLocale(document.documentElement, locale);
  }, [locale]);
  useLayoutEffect(() => {
    if (theme !== undefined) document.documentElement.dataset['theme'] = theme;
  }, [theme]);
  return (
    <I18nProvider locale={locale} catalogs={catalogs}>
      <AriaI18nProvider locale={locale}>
        <ToastHost>
          {navigate === undefined ? (
            children
          ) : (
            <RouterProvider navigate={navigate}>{children}</RouterProvider>
          )}
        </ToastHost>
      </AriaI18nProvider>
    </I18nProvider>
  );
}
