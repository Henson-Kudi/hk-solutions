/**
 * The languages the clients speak (ADR 0001 D5, ADR 0129).
 *
 * A language picks the messages and the direction of the page. Formatting
 * (numbers, dates, money) follows the whole locale tag, region included:
 * "fr-CM" speaks French and writes numbers as Cameroon does.
 */
export const LANGUAGES = {
  en: { direction: 'ltr', complete: true },
  fr: { direction: 'ltr', complete: true },
  // A scaffold until the UAE compliance work: what is missing shows in
  // English, and the page is already right to left.
  ar: { direction: 'rtl', complete: false },
} as const;

export type Language = keyof typeof LANGUAGES;
export type Direction = 'ltr' | 'rtl';

/** The language every message is written in first, and falls back to. */
export const SOURCE_LANGUAGE: Language = 'en';

const isLanguage = (value: string): value is Language =>
  Object.prototype.hasOwnProperty.call(LANGUAGES, value);

/**
 * The language of a locale tag ("fr-CM" → fr), or null when the clients
 * do not speak it. An invalid tag is not one they speak.
 */
export function languageOf(locale: string): Language | null {
  let language: string;
  try {
    language = new Intl.Locale(locale).language;
  } catch {
    return null;
  }
  return isLanguage(language) ? language : null;
}

/**
 * The first of the asked-for locales (a browser's `navigator.languages`,
 * a person's saved choice first) that the clients speak, kept whole so its
 * region still shapes the formatting; the source language otherwise.
 */
export function matchLocale(requested: readonly string[]): string {
  for (const locale of requested) {
    if (languageOf(locale) !== null) {
      return new Intl.Locale(locale).toString();
    }
  }
  return SOURCE_LANGUAGE;
}

/** Which way the page runs for a locale. Unknown ones run as the source. */
export function directionOf(locale: string): Direction {
  return LANGUAGES[languageOf(locale) ?? SOURCE_LANGUAGE].direction;
}

/**
 * Sets the language and direction of a document's root, so the browser,
 * screen readers and CSS logical properties follow it. Takes the element,
 * not the global document, so a test or a second window can pass its own.
 */
export function applyLocale(
  root: { lang: string; dir: string },
  locale: string,
): void {
  root.lang = locale;
  root.dir = directionOf(locale);
}

/**
 * A name given in each language, as a country pack gives its legal forms:
 * English and French always, Arabic where given.
 */
export interface InLanguages {
  readonly en: string;
  readonly fr: string;
  readonly ar?: string;
}

/** The name in the locale's language, or in English where it has none. */
export function inLanguage(text: InLanguages, locale: string): string {
  const language = languageOf(locale);
  return (language === null ? undefined : text[language]) ?? text.en;
}
