import { languageOf } from '@hk/client/i18n';
import { useIntl } from 'react-intl';

/**
 * Sample text in each language, so a story in Arabic shows Arabic: the
 * screenshots then check the Arabic face, its line heights and right to
 * left with real words. Samples only: product copy lives in the catalogs.
 */
export interface Sample {
  readonly en: string;
  readonly fr: string;
  readonly ar: string;
}

export function useSample(): (sample: Sample) => string {
  const { locale } = useIntl();
  const language = languageOf(locale) ?? 'en';
  return (sample) => sample[language];
}
