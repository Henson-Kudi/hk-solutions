import {
  isDomainError,
  localizedText,
  type Result,
} from '@hk/platform/universal';
import { formatAmount, formatQuantity, formatRate } from './amounts';
import { DOCUMENT_ERRORS } from './errors';
import { escapeHtml, renderDocumentHtml, type RenderOptions } from './html';
import { LABEL_KEYS, labelOf, titleOf } from './labels';
import {
  DEFAULT_STYLE,
  parseDocumentStyle,
  printRuleFor,
  type DocumentContent,
  type PrintRule,
} from './layout';

/**
 * Laying documents out (ADR 0041). Cases from BizTrack's receipt and
 * purchase-order templates, adapted: every label translated, a voided
 * document stamped, nothing loaded from outside the page. Every name and
 * number here is invented.
 */

const NNBSP = String.fromCharCode(0x202f);
const NBSP = String.fromCharCode(0x00a0);

const outcome = <T>(result: Result<T>): T | string => {
  if (result.ok) return result.value;
  const error = result.error;
  return isDomainError(error)
    ? [error.code, error.details?.['field'], error.details?.['reason']]
        .filter(Boolean)
        .join(' ')
    : 'not a domain error';
};

const codeOf = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    return isDomainError(error)
      ? `${error.code} ${String(error.details?.['what'])}`
      : 'not a domain error';
  }
  return 'nothing was thrown';
};

describe('showing amounts', () => {
  it('groups thousands as each language does, never rounding', () => {
    expect(formatAmount('1250000', 'en', 0)).toBe('1,250,000');
    expect(formatAmount('1250000', 'fr', 0)).toBe(`1${NNBSP}250${NNBSP}000`);
    expect(formatAmount('1250.5', 'en', 2)).toBe('1,250.50');
    expect(formatAmount('1250.5', 'fr', 2)).toBe(`1${NNBSP}250,50`);
    expect(formatAmount('-999', 'fr', 0)).toBe('-999');
    expect(formatAmount('-0.00', 'en', 2)).toBe('0.00');
    expect(formatAmount('007', 'en', 0)).toBe('7');
    expect(formatAmount('12.500', 'en', 2)).toBe('12.50');
    expect(formatAmount('1250', 'ar', 2)).toBe('1,250.00');
  });

  it('refuses an amount with more decimals than its currency, or not a decimal', () => {
    expect(codeOf(() => formatAmount('1250.5', 'fr', 0))).toBe(
      'DOCUMENTS_VALUE_INVALID amount',
    );
    expect(codeOf(() => formatAmount('1e3', 'en', 0))).toBe(
      'DOCUMENTS_VALUE_INVALID amount',
    );
    expect(codeOf(() => formatAmount('', 'en', 0))).toBe(
      'DOCUMENTS_VALUE_INVALID amount',
    );
  });

  it('shows a quantity as it is, without trailing zeros', () => {
    expect(formatQuantity('2.500', 'fr')).toBe('2,5');
    expect(formatQuantity('1200', 'en')).toBe('1,200');
    expect(formatQuantity('3.000', 'en')).toBe('3');
  });

  it('shows a rate as a percentage', () => {
    expect(formatRate('0.1925', 'en')).toBe('19.25%');
    expect(formatRate('0.1925', 'fr')).toBe(`19,25${NBSP}%`);
    expect(formatRate('0.05', 'en')).toBe('5%');
    expect(formatRate('0', 'en')).toBe('0%');
    expect(formatRate('1', 'en')).toBe('100%');
    expect(formatRate('0.125', 'en')).toBe('12.5%');
    expect(codeOf(() => formatRate('5%', 'en'))).toBe(
      'DOCUMENTS_VALUE_INVALID rate',
    );
  });
});

describe('the words on a document', () => {
  it('exist in English and French for every key, and fall back to English for Arabic', () => {
    for (const key of LABEL_KEYS) {
      expect(labelOf(key, 'en')).not.toBe('');
      expect(labelOf(key, 'fr')).not.toBe('');
      expect(labelOf(key, 'ar')).toBe(labelOf(key, 'en'));
    }
    expect(titleOf('sales.credit_note', 'fr')).toBe('Avoir');
    expect(titleOf('stock.transfer_note', 'fr')).toBe('Document');
  });
});

describe('a business’s style', () => {
  const valid = {
    accentColour: ' #1f6feb ',
    logoFileId: null,
    stampFileId: null,
    footer: '  Merci de votre visite\r\nÀ bientôt ',
    paymentInstructions: '',
    receiptPaper: '58mm',
  };

  it('is read with the colour in capitals and texts trimmed', () => {
    expect(outcome(parseDocumentStyle(valid))).toEqual({
      accentColour: '#1F6FEB',
      logoFileId: null,
      stampFileId: null,
      footer: 'Merci de votre visite\nÀ bientôt',
      paymentInstructions: null,
      receiptPaper: '58mm',
    });
  });

  it.each([
    [{ accentColour: 'blue' }, 'accentColour invalid'],
    [{ accentColour: '#12345' }, 'accentColour invalid'],
    [{ accentColour: '#12345G' }, 'accentColour invalid'],
    [{ logoFileId: '' }, 'logoFileId invalid'],
    [{ logoFileId: 7 }, 'logoFileId invalid'],
    [{ stampFileId: '' }, 'stampFileId invalid'],
    [{ stampFileId: 'x'.repeat(65) }, 'stampFileId invalid'],
    [{ footer: 'x'.repeat(501) }, 'footer too_long'],
    [{ footer: 3 }, 'footer invalid'],
    [{ paymentInstructions: 'x'.repeat(501) }, 'paymentInstructions too_long'],
    [{ receiptPaper: 'a4' }, 'receiptPaper invalid'],
  ] as const)('refuses %j: %s', (change, reason) => {
    expect(outcome(parseDocumentStyle({ ...valid, ...change }))).toBe(
      `${DOCUMENT_ERRORS.FIELD_INVALID} ${reason}`,
    );
  });

  it('accepts texts at their limit', () => {
    expect(
      outcome(
        parseDocumentStyle({
          ...valid,
          footer: 'x'.repeat(500),
          paymentInstructions: 'y'.repeat(500),
        }),
      ),
    ).toMatchObject({
      footer: 'x'.repeat(500),
      paymentInstructions: 'y'.repeat(500),
    });
  });
});

const NIU = {
  key: 'niu',
  label: localizedText('Taxpayer number (NIU)', 'NIU'),
};
const RCCM = {
  key: 'rccm',
  label: localizedText('Trade register (RCCM)', 'RCCM'),
};

const INVOICE_RULE: PrintRule = {
  documentType: 'sales.invoice',
  appliesWhen: { field: 'tax_regime', equals: 'real' },
  title: localizedText('Invoice', 'Facture'),
  sellerFields: [NIU, RCCM],
  buyerFields: [NIU],
  exemptWording: localizedText('Exempted', 'Exonéré'),
};

describe('the law’s rule for a document', () => {
  const unconditional: PrintRule = {
    ...INVOICE_RULE,
    documentType: 'sales.receipt',
    appliesWhen: null,
  };

  it('covers a business whose field holds the value, and no other', () => {
    expect(
      printRuleFor([INVOICE_RULE], 'sales.invoice', { tax_regime: 'real' }),
    ).toBe(INVOICE_RULE);
    expect(
      printRuleFor([INVOICE_RULE], 'sales.invoice', { tax_regime: 'igs' }),
    ).toBeNull();
    expect(printRuleFor([INVOICE_RULE], 'sales.invoice', {})).toBeNull();
    expect(
      printRuleFor([INVOICE_RULE], 'sales.quote', { tax_regime: 'real' }),
    ).toBeNull();
  });

  it('covers every business when it names no field', () => {
    expect(
      printRuleFor([INVOICE_RULE, unconditional], 'sales.receipt', {}),
    ).toBe(unconditional);
  });
});

const INVOICE: DocumentContent = {
  documentType: 'sales.invoice',
  status: 'ISSUED',
  number: 'INV-000042',
  provisionalNumber: null,
  issuedOn: '2026-03-15',
  dueOn: '2026-04-14',
  suppliedOn: '2026-03-15',
  currency: 'XAF',
  minorUnits: 0,
  seller: {
    name: 'Boutique Étoile & Fils',
    lines: ['Rue 1.234, Akwa, Douala', '+237 6 00 00 00 00'],
    registration: {
      niu: 'M000000000001A',
      rccm: 'RC/DLA/2020/B/0001',
      tax_regime: 'real',
    },
  },
  buyer: {
    name: 'Client <Test>',
    lines: ['Bonapriso, Douala'],
    taxIds: { niu: 'P000000000002B' },
  },
  lines: [
    {
      description: 'Riz 25 kg',
      quantity: '2',
      unit: 'sac',
      unitPrice: '15000',
      discount: null,
      taxRate: '0.1925',
      exempt: false,
      amount: '30000',
    },
    {
      description: 'Manuel scolaire',
      quantity: '1.5',
      unit: null,
      unitPrice: '4000',
      discount: '500',
      taxRate: null,
      exempt: true,
      amount: '5500',
    },
  ],
  taxes: [{ label: 'TVA 19,25 %', base: '30000', amount: '5775' }],
  totals: {
    net: '35500',
    tax: '5775',
    gross: '41275',
    paid: '10000',
    balance: '31275',
  },
  notes: 'Livraison\nsous 48 h',
};

const options = (change: Partial<RenderOptions> = {}): RenderOptions => ({
  locale: 'fr',
  paper: 'a4',
  style: {
    ...DEFAULT_STYLE,
    paymentInstructions: 'MTN MoMo : 6 00 00 00 00',
    footer: 'Merci !',
  },
  rule: INVOICE_RULE,
  logoSrc: null,
  ...change,
});

/** The body's text, tags removed, spaces made plain. */
const textOf = (html: string): string =>
  html
    .replace(/<head>[\s\S]*?<\/head>/, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(new RegExp(`[${NBSP}${NNBSP}]`, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim();

describe('an invoice on A4', () => {
  const html = renderDocumentHtml(INVOICE, options());
  const text = textOf(html);

  it('is one page in the document’s language, left to right', () => {
    expect(html.startsWith('<!doctype html><html lang="fr" dir="ltr">')).toBe(
      true,
    );
    expect(html).toContain('size: A4');
    expect(html.endsWith('</body></html>')).toBe(true);
  });

  it('shows what art. 150 (5) asks: both NIUs, the RCCM, the title from the pack', () => {
    expect(text).toContain('Facture');
    expect(text).toContain('NIU : M000000000001A');
    expect(text).toContain('RCCM : RC/DLA/2020/B/0001');
    expect(text).toContain('NIU : P000000000002B');
    // A registration value the rule does not print stays off the page.
    expect(text).not.toContain('real');
  });

  it('shows the lines, the exempt wording, the tax summary and the totals, in order', () => {
    const order = [
      'N° INV-000042',
      'Date: 15/03/2026',
      'Échéance: 14/04/2026',
      'Facturé à',
      'Riz 25 kg 2 sac 15 000 19,25 % 30 000',
      'Manuel scolaire 1,5 4 000 500 Exonéré 5 500',
      'TVA 19,25 % 30 000 5 775',
      'Total hors taxes 35 500',
      'Total des taxes 5 775',
      'Total toutes taxes comprises 41 275 XAF',
      'Payé 10 000',
      'Reste à payer 31 275 XAF',
      'Notes Livraison sous 48 h',
      'Modalités de paiement MTN MoMo : 6 00 00 00 00',
      'Merci !',
    ];
    let from = 0;
    for (const part of order) {
      const at = text.indexOf(part, from);
      expect([part, at >= 0]).toEqual([part, true]);
      from = at + part.length;
    }
  });

  it('leaves out a registration number the business has not given', () => {
    const blank = textOf(
      renderDocumentHtml(
        {
          ...INVOICE,
          seller: {
            ...INVOICE.seller,
            registration: { ...INVOICE.seller.registration, rccm: '' },
          },
        },
        options(),
      ),
    );
    expect(blank).toContain('NIU : M000000000001A');
    expect(blank).not.toContain('RCCM');
  });

  it('does not repeat the supply date when it is the issue date', () => {
    expect(text).not.toContain('Date de livraison');
    expect(
      textOf(
        renderDocumentHtml({ ...INVOICE, suppliedOn: '2026-03-10' }, options()),
      ),
    ).toContain('Date de livraison: 10/03/2026');
  });

  it('escapes what people typed', () => {
    expect(html).toContain('Client &lt;Test&gt;');
    expect(html).toContain('Boutique Étoile &amp; Fils');
    expect(html).not.toContain('<Test>');
    expect(escapeHtml(`"'<&>`)).toBe('&quot;&#39;&lt;&amp;&gt;');
  });

  it('loads nothing from outside the page', () => {
    expect(html).not.toMatch(/https?:|src=|<script|<link/i);
  });
});

describe('a document without the law’s rule', () => {
  it('takes HK’s title, prints no registration numbers, and no exempt wording', () => {
    const text = textOf(
      renderDocumentHtml(INVOICE, options({ rule: null, locale: 'en' })),
    );
    expect(text).toContain('Invoice');
    expect(text).not.toContain('M000000000001A');
    expect(text).not.toContain('P000000000002B');
    expect(text).not.toContain('Exempted');
    expect(text).toContain('Total including tax 41,275 XAF');
  });
});

describe('a document’s state', () => {
  it('stamps a voided document, so it never looks valid', () => {
    expect(
      textOf(renderDocumentHtml({ ...INVOICE, status: 'VOIDED' }, options())),
    ).toMatch(/^ANNULÉ /);
    expect(
      textOf(
        renderDocumentHtml(
          { ...INVOICE, status: 'DRAFT' },
          options({ locale: 'en' }),
        ),
      ),
    ).toMatch(/^DRAFT /);
    expect(
      textOf(renderDocumentHtml({ ...INVOICE, status: 'SAMPLE' }, options())),
    ).toMatch(/^SPÉCIMEN /);
    expect(renderDocumentHtml(INVOICE, options())).not.toContain(
      'class="stamp"',
    );
  });

  it('shows the provisional number beside the legal one, or alone, or says the number comes later', () => {
    const both = textOf(
      renderDocumentHtml(
        { ...INVOICE, provisionalNumber: 'INV-D07-000003' },
        options(),
      ),
    );
    expect(both).toContain('N° INV-000042 N° provisoire INV-D07-000003');
    const offline = textOf(
      renderDocumentHtml(
        { ...INVOICE, number: null, provisionalNumber: 'INV-D07-000003' },
        options(),
      ),
    );
    expect(offline).toContain('N° provisoire INV-D07-000003');
    expect(offline).not.toContain('N° INV');
    const draft = textOf(
      renderDocumentHtml({ ...INVOICE, number: null }, options()),
    );
    expect(draft).toContain('Numéro attribué à l’émission');
  });
});

describe('a till receipt', () => {
  const receipt: DocumentContent = {
    ...INVOICE,
    documentType: 'sales.receipt',
    number: null,
    provisionalNumber: 'POS-D07-000123',
    dueOn: null,
    buyer: null,
    totals: { ...INVOICE.totals, paid: null, balance: null },
    notes: null,
  };

  it('fits the till’s paper, stacks each line, and leaves payment instructions off', () => {
    for (const paper of ['80mm', '58mm'] as const) {
      const html = renderDocumentHtml(receipt, options({ paper, rule: null }));
      expect(html).toContain(`data-paper="${paper}"`);
      // No page size: Chromium refuses "80mm auto" and prints US Letter.
      expect(html).not.toMatch(/@page \{ size/);
      expect(html).toContain(paper === '80mm' ? 'width: 74mm' : 'width: 54mm');
      expect(html).toContain(`<body class="receipt" data-paper="${paper}">`);
      const text = textOf(html);
      expect(text).toContain('Reçu');
      expect(text).toContain('N° provisoire POS-D07-000123');
      expect(text).toContain('Riz 25 kg 2 sac × 15 000 · 19,25 % 30 000');
      expect(text).toContain('Manuel scolaire 1,5 × 4 000 − 500 5 500');
      expect(text).not.toContain('Modalités de paiement');
      expect(text).toContain('Merci !');
    }
  });
});

describe('a logo and a colour', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';

  it('shows a logo given as an image data URL, and nothing else', () => {
    expect(renderDocumentHtml(INVOICE, options({ logoSrc: png }))).toContain(
      `<img class="logo" alt="" src="${png}">`,
    );
    for (const src of [
      'https://example.com/logo.png',
      'data:text/html;base64,PGI+',
      `${png}" onerror="x`,
      'javascript:alert(1)',
    ]) {
      expect(
        renderDocumentHtml(INVOICE, options({ logoSrc: src })),
      ).not.toContain('<img');
    }
  });

  it('colours the title and totals, and refuses a colour that is not #RRGGBB', () => {
    expect(
      renderDocumentHtml(
        INVOICE,
        options({ style: { ...DEFAULT_STYLE, accentColour: '#1F6FEB' } }),
      ),
    ).toContain('h1 { color: #1F6FEB;');
    expect(
      codeOf(() =>
        renderDocumentHtml(
          INVOICE,
          options({
            style: { ...DEFAULT_STYLE, accentColour: 'red;}body{display:none' },
          }),
        ),
      ),
    ).toBe('DOCUMENTS_VALUE_INVALID accentColour');
  });
});

describe('a company stamp (ADR 0117)', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const shown = `<div class="company-stamp"><img alt="" src="${png}"></div>`;

  it('is printed at the end of a full-page document, before its foot', () => {
    const html = renderDocumentHtml(INVOICE, options({ stampSrc: png }));
    expect(html).toContain(shown);
    // After the totals, before the payment instructions and the footer.
    expect(html.indexOf(shown)).toBeGreaterThan(
      html.indexOf('<tr class="total">'),
    );
    expect(html.indexOf(shown)).toBeLessThan(html.indexOf('MTN MoMo'));
  });

  it('is never printed on a till receipt', () => {
    expect(
      renderDocumentHtml(
        { ...INVOICE, documentType: 'sales.receipt' },
        options({ paper: '80mm', rule: null, stampSrc: png }),
      ),
    ).not.toContain('company-stamp"');
  });

  it('shows only an image data URL, and nothing when there is none', () => {
    expect(renderDocumentHtml(INVOICE, options())).not.toContain(
      'class="company-stamp"',
    );
    for (const src of [
      'https://example.com/stamp.png',
      'data:image/svg+xml;base64,PHN2Zz4=',
      `${png}" onerror="x`,
    ]) {
      expect(
        renderDocumentHtml(INVOICE, options({ stampSrc: src })),
      ).not.toContain('class="company-stamp"');
    }
  });
});

describe('right to left', () => {
  it('marks an Arabic document rtl', () => {
    expect(renderDocumentHtml(INVOICE, options({ locale: 'ar' }))).toContain(
      '<html lang="ar" dir="rtl">',
    );
  });

  it('never uses left or right in its styles', () => {
    expect(renderDocumentHtml(INVOICE, options())).not.toMatch(
      /\b(left|right)\b/,
    );
  });
});

describe('a date that is not one', () => {
  it('is refused rather than shown wrong', () => {
    expect(
      codeOf(() =>
        renderDocumentHtml({ ...INVOICE, issuedOn: '15/03/2026' }, options()),
      ),
    ).toBe('DOCUMENTS_VALUE_INVALID date');
  });
});
