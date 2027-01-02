import type { CountryCode } from '@hk/client/design-system';
import type { CountrySetup } from '@hk/client/onboarding';
import { aePack } from '@hk/country-packs/ae';
import { cmPack } from '@hk/country-packs/cm';

/**
 * The countries HK serves, from their packs: the phone field lists them
 * first. Adding a country is adding its pack here, as core does.
 */
const PACKS = [cmPack, aePack];

/** What setting a business up asks of each country: its pack. */
export const SETUP_COUNTRIES: readonly CountrySetup[] = PACKS;

/**
 * The accounting framework of a country's charts, as "SYSCOHADA", when its
 * charts share one; the chart of accounts names it.
 */
export function frameworkOf(country: string): string | undefined {
  const frameworks = new Set(
    PACKS.find((pack) => pack.code === country)?.chart.templates.map(
      (template) => template.framework,
    ) ?? [],
  );
  return frameworks.size === 1 ? [...frameworks][0] : undefined;
}

export const SERVED_COUNTRIES: readonly CountryCode[] = PACKS.map(
  (pack) => pack.code,
);

/**
 * Where the phone field starts: the country of the browser's language
 * ("fr-CM" → CM) when HK serves it, else the first served.
 */
export function defaultCountry(
  languages: readonly string[] = globalThis.navigator?.languages ?? [],
): CountryCode | undefined {
  for (const language of languages) {
    let region: string | undefined;
    try {
      region = new Intl.Locale(language).maximize().region;
    } catch {
      continue;
    }
    const served = SERVED_COUNTRIES.find((code) => code === region);
    if (served !== undefined) return served;
  }
  return SERVED_COUNTRIES[0];
}
