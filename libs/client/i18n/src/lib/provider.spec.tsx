import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FormattedMessage, FormattedNumber } from 'react-intl';
import { COMMON_MESSAGES } from '../messages/common';
import { mergeCatalogs } from './catalogs';
import { I18nProvider } from './provider';

const catalogs = mergeCatalogs(COMMON_MESSAGES, {
  en: { 'test.only': 'Only in English' },
  fr: { 'test.only': 'Seulement en français' },
  ar: {},
});

const render = (locale: string, node: ReactElement) =>
  renderToStaticMarkup(
    <I18nProvider locale={locale} catalogs={catalogs}>
      {node}
    </I18nProvider>,
  ).replace(/[\u00a0\u202f]/g, ' ');

describe('the provider', () => {
  it('shows the messages of the locale’s language', () => {
    expect(render('fr-CM', <FormattedMessage id="common.saveChanges" />)).toBe(
      'Enregistrer les modifications',
    );
    expect(render('en-AE', <FormattedMessage id="common.saveChanges" />)).toBe(
      'Save changes',
    );
  });

  it('follows each language’s plural rules', () => {
    const selected = (count: number) => (
      <FormattedMessage id="common.selected" values={{ count }} />
    );
    expect(render('fr', selected(0))).toBe('0 sélectionné');
    expect(render('fr', selected(2))).toBe('2 sélectionnés');
    expect(render('en', selected(1))).toBe('1 selected');
  });

  it('shows English where the Arabic scaffold has no message yet', () => {
    expect(render('ar-AE', <FormattedMessage id="test.only" />)).toBe(
      'Only in English',
    );
  });

  it('formats for the whole tag, region included', () => {
    expect(render('fr-CM', <FormattedNumber value={15000} />)).toBe('15 000');
  });

  it('shows English, formatted as English, for a locale it does not speak', () => {
    expect(render('de-DE', <FormattedMessage id="common.cancel" />)).toBe(
      'Cancel',
    );
    expect(render('de-DE', <FormattedNumber value={15000} />)).toBe('15,000');
  });
});
