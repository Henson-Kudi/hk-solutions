import { useMemo, type ReactNode } from 'react';
import { IntlProvider } from 'react-intl';
import { messagesFor, type Catalogs } from './catalogs';
import { SOURCE_LANGUAGE, languageOf } from './locales';

export interface I18nProviderProps {
  /** The whole locale tag: "fr-CM", "ar-AE", "en". */
  readonly locale: string;
  /** Every lib's catalogs, put together with mergeCatalogs. */
  readonly catalogs: Catalogs;
  readonly children: ReactNode;
}

/**
 * Gives every component below it the messages of the locale's language and
 * formatting for the whole tag. A locale the clients do not speak shows the
 * source language, formatted as the source.
 */
export function I18nProvider({
  locale,
  catalogs,
  children,
}: I18nProviderProps) {
  const language = languageOf(locale);
  const shown = language === null ? SOURCE_LANGUAGE : locale;
  const messages = useMemo(
    () => messagesFor(catalogs, language ?? SOURCE_LANGUAGE),
    [catalogs, language],
  );
  return (
    <IntlProvider
      locale={shown}
      defaultLocale={SOURCE_LANGUAGE}
      messages={messages}
    >
      {children}
    </IntlProvider>
  );
}
