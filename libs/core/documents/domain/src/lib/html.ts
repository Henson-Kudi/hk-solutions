import { DomainError, isRtl, type Locale } from '@hk/platform/universal';
import { formatAmount, formatQuantity, formatRate } from './amounts';
import { labelOf, titleOf, type LabelKey } from './labels';
import type {
  DocumentContent,
  DocumentStyle,
  PaperSize,
  PrintField,
  PrintRule,
} from './layout';

/**
 * A document as one self-contained HTML page (ADR 0041): the same page is
 * printed on a till, saved as a PDF on a phone or desktop, and turned into
 * a PDF on the server.
 *
 * - Every text is escaped: much of it was typed by people.
 * - The page loads nothing: no fonts, scripts or images from elsewhere. A
 *   logo or a company stamp comes in as a data URL, so a PDF made today and one made next
 *   year are the same, and opening a document tells no one anything.
 * - Right-to-left languages get dir="rtl"; the styles use start and end,
 *   never left and right.
 */

export interface RenderOptions {
  locale: Locale;
  paper: PaperSize;
  style: DocumentStyle;
  /** What the law makes this document show; null when it covers nothing here. */
  rule: PrintRule | null;
  /** The logo as a data URL of a PNG, JPEG, WebP or GIF image; null for none. */
  logoSrc: string | null;
  /**
   * The company stamp, the same way; null for none. Left out: none. Only a
   * full-page document shows it, at its end (ADR 0117).
   */
  stampSrc?: string | null;
}

const LOGO_SRC =
  /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Text made safe inside HTML, attributes included. */
export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);

/** Escaped, with its line breaks kept. */
const paragraph = (text: string): string =>
  escapeHtml(text).replace(/\r?\n/g, '<br>');

/** "2026-03-15" as 15/03/2026: day first in every country HK serves. */
const dateOf = (date: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) {
    throw new DomainError(
      'DOCUMENTS_VALUE_INVALID',
      'A value on the document cannot be shown.',
      { kind: 'invariant', details: { what: 'date' } },
    );
  }
  return `${match[3]}/${match[2]}/${match[1]}`;
};

const textOf = (
  text: { en: string; fr: string; ar?: string },
  locale: Locale,
): string =>
  locale === 'fr' ? text.fr : locale === 'ar' && text.ar ? text.ar : text.en;

const PAGE: Record<PaperSize, string> = {
  a4: '@page { size: A4; margin: 15mm; } body { font-size: 10pt; }',
  // A till's roll has no page height. "size: 80mm auto" is not valid CSS:
  // Chromium ignores it and prints US Letter. So a receipt sets no page
  // size; its body is the paper's width, and whoever prints it says the
  // paper (the PDF service, a till's driver).
  '80mm': '@page { margin: 3mm; } body { font-size: 9pt; width: 74mm; }',
  '58mm': '@page { margin: 2mm; } body { font-size: 8pt; width: 54mm; }',
};

const css = (paper: PaperSize, accent: string): string =>
  [
    PAGE[paper],
    'body { margin: 0; font-family: Helvetica, Arial, sans-serif; color: #111; }',
    `h1 { color: ${accent}; font-size: 1.6em; margin: 0 0 0.3em; }`,
    `.rule { border-top: 2px solid ${accent}; margin: 0.6em 0; }`,
    '.muted { color: #555; }',
    '.end { text-align: end; }',
    '.parties { display: flex; justify-content: space-between; gap: 1em; }',
    'table { width: 100%; border-collapse: collapse; }',
    'th { text-align: start; border-bottom: 1px solid #999; padding: 0.3em 0.2em; }',
    'td { padding: 0.25em 0.2em; vertical-align: top; }',
    `.total td { font-weight: bold; border-top: 2px solid ${accent}; }`,
    '.logo { max-height: 18mm; max-width: 50mm; }',
    '.company-stamp { text-align: end; margin-top: 1em; }',
    '.company-stamp img { max-height: 35mm; max-width: 50mm; }',
    '.stamp { position: fixed; top: 35%; inset-inline: 0; text-align: center; font-size: 4em; font-weight: bold; color: rgba(200, 0, 0, 0.25); transform: rotate(-20deg); }',
    '.receipt h1 { font-size: 1.3em; text-align: center; }',
    '.receipt .center { text-align: center; }',
  ].join('\n');

/** The lines naming the registration fields the law prints. */
const idLines = (
  fields: readonly PrintField[],
  values: Readonly<Record<string, string>>,
  locale: Locale,
): string[] =>
  fields
    .filter((field) => (values[field.key] ?? '') !== '')
    .map(
      (field) =>
        `${escapeHtml(textOf(field.label, locale))}${locale === 'fr' ? '\u00A0:' : ':'} ${escapeHtml(values[field.key] ?? '')}`,
    );

const block = (lines: readonly string[], className = ''): string =>
  lines.length === 0
    ? ''
    : `<div${className ? ` class="${className}"` : ''}>${lines.join('<br>')}</div>`;

export const renderDocumentHtml = (
  content: DocumentContent,
  options: RenderOptions,
): string => {
  const { locale, paper, style, rule } = options;
  const label = (key: LabelKey): string => escapeHtml(labelOf(key, locale));
  const money = (amount: string): string =>
    escapeHtml(formatAmount(amount, locale, content.minorUnits));
  const receipt = paper !== 'a4';
  if (!/^#[0-9A-F]{6}$/.test(style.accentColour)) {
    throw new DomainError(
      'DOCUMENTS_VALUE_INVALID',
      'A value on the document cannot be shown.',
      { kind: 'invariant', details: { what: 'accentColour' } },
    );
  }
  const logo =
    options.logoSrc !== null && LOGO_SRC.test(options.logoSrc)
      ? `<img class="logo" alt="" src="${escapeHtml(options.logoSrc)}">`
      : '';
  const stampSrc = options.stampSrc ?? null;
  const companyStamp =
    !receipt && stampSrc !== null && LOGO_SRC.test(stampSrc)
      ? `<div class="company-stamp"><img alt="" src="${escapeHtml(stampSrc)}"></div>`
      : '';

  const title = escapeHtml(
    rule ? textOf(rule.title, locale) : titleOf(content.documentType, locale),
  );
  const numberLines = [
    content.number !== null
      ? `${label('number')} ${escapeHtml(content.number)}`
      : content.provisionalNumber === null
        ? `<span class="muted">${label('notNumberedYet')}</span>`
        : '',
    content.provisionalNumber !== null
      ? `<span class="muted">${label('provisionalNumber')} ${escapeHtml(content.provisionalNumber)}</span>`
      : '',
    `${label('issuedOn')}: ${dateOf(content.issuedOn)}`,
    content.suppliedOn !== null && content.suppliedOn !== content.issuedOn
      ? `${label('suppliedOn')}: ${dateOf(content.suppliedOn)}`
      : '',
    content.dueOn !== null ? `${label('dueOn')}: ${dateOf(content.dueOn)}` : '',
  ].filter((line) => line !== '');

  const seller = [
    `<strong>${escapeHtml(content.seller.name)}</strong>`,
    ...content.seller.lines.map(escapeHtml),
    ...idLines(rule?.sellerFields ?? [], content.seller.registration, locale),
  ];
  const buyer = content.buyer
    ? [
        `<span class="muted">${label('billTo')}</span>`,
        `<strong>${escapeHtml(content.buyer.name)}</strong>`,
        ...content.buyer.lines.map(escapeHtml),
        ...idLines(rule?.buyerFields ?? [], content.buyer.taxIds, locale),
      ]
    : [];

  const exempt = rule?.exemptWording
    ? escapeHtml(textOf(rule.exemptWording, locale))
    : null;
  const taxCell = (line: DocumentContent['lines'][number]): string =>
    line.exempt && exempt !== null
      ? exempt
      : line.taxRate === null
        ? ''
        : escapeHtml(formatRate(line.taxRate, locale));
  const quantityOf = (line: DocumentContent['lines'][number]): string =>
    `${escapeHtml(formatQuantity(line.quantity, locale))}${line.unit ? ` ${escapeHtml(line.unit)}` : ''}`;

  const lines = receipt
    ? content.lines
        .map(
          (line) =>
            `<tr><td colspan="2">${escapeHtml(line.description)}</td></tr>` +
            `<tr><td class="muted">${quantityOf(line)} × ${money(line.unitPrice)}${line.discount ? ` − ${money(line.discount)}` : ''}${taxCell(line) ? ` · ${taxCell(line)}` : ''}</td><td class="end">${money(line.amount)}</td></tr>`,
        )
        .join('')
    : `<thead><tr><th>${label('description')}</th><th class="end">${label('quantity')}</th><th class="end">${label('unitPrice')}</th><th class="end">${label('discount')}</th><th class="end">${label('tax')}</th><th class="end">${label('amount')}</th></tr></thead><tbody>` +
      content.lines
        .map(
          (line) =>
            `<tr><td>${escapeHtml(line.description)}</td><td class="end">${quantityOf(line)}</td><td class="end">${money(line.unitPrice)}</td><td class="end">${line.discount ? money(line.discount) : ''}</td><td class="end">${taxCell(line)}</td><td class="end">${money(line.amount)}</td></tr>`,
        )
        .join('') +
      '</tbody>';

  const taxes =
    content.taxes.length === 0
      ? ''
      : `<table><thead><tr><th>${label('taxSummary')}</th><th class="end">${label('taxBase')}</th><th class="end">${label('amount')}</th></tr></thead><tbody>${content.taxes
          .map(
            (tax) =>
              `<tr><td>${escapeHtml(tax.label)}</td><td class="end">${money(tax.base)}</td><td class="end">${money(tax.amount)}</td></tr>`,
          )
          .join('')}</tbody></table>`;

  const currency = escapeHtml(content.currency);
  const totals = [
    `<tr><td>${label('netTotal')}</td><td class="end">${money(content.totals.net)}</td></tr>`,
    `<tr><td>${label('taxTotal')}</td><td class="end">${money(content.totals.tax)}</td></tr>`,
    `<tr class="total"><td>${label('grossTotal')}</td><td class="end">${money(content.totals.gross)} ${currency}</td></tr>`,
    content.totals.paid !== null
      ? `<tr><td>${label('paid')}</td><td class="end">${money(content.totals.paid)}</td></tr>`
      : '',
    content.totals.balance !== null
      ? `<tr class="total"><td>${label('balanceDue')}</td><td class="end">${money(content.totals.balance)} ${currency}</td></tr>`
      : '',
  ].join('');

  const stamp =
    content.status === 'VOIDED'
      ? `<div class="stamp">${label('voided')}</div>`
      : content.status === 'DRAFT'
        ? `<div class="stamp">${label('draft')}</div>`
        : content.status === 'SAMPLE'
          ? `<div class="stamp">${label('sample')}</div>`
          : '';

  const foot = [
    content.notes !== null
      ? `<p><strong>${label('notes')}</strong><br>${paragraph(content.notes)}</p>`
      : '',
    !receipt && style.paymentInstructions !== null
      ? `<p><strong>${label('paymentInstructions')}</strong><br>${paragraph(style.paymentInstructions)}</p>`
      : '',
    style.footer !== null
      ? `<p class="muted${receipt ? ' center' : ''}">${paragraph(style.footer)}</p>`
      : '',
  ].join('');

  const head = receipt
    ? `<div class="center">${logo}</div>${block(seller, 'center')}<div class="rule"></div><h1>${title}</h1>${block(numberLines, 'center')}${block(buyer)}`
    : `<div class="parties"><div>${logo}${block(seller)}</div><div class="end"><h1>${title}</h1>${block(numberLines)}</div></div><div class="rule"></div>${block(buyer)}`;

  return [
    '<!doctype html>',
    `<html lang="${locale}" dir="${isRtl(locale) ? 'rtl' : 'ltr'}">`,
    `<head><meta charset="utf-8"><title>${title}</title><style>${css(paper, style.accentColour)}</style></head>`,
    `<body class="${receipt ? 'receipt' : 'page'}" data-paper="${paper}">`,
    stamp,
    head,
    '<div class="rule"></div>',
    `<table>${lines}</table>`,
    receipt ? '' : taxes,
    `<table>${totals}</table>`,
    receipt && taxes !== '' ? taxes : '',
    companyStamp,
    foot,
    '</body></html>',
  ].join('');
};
