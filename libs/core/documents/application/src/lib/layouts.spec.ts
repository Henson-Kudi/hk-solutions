import {
  DEFAULT_STYLE,
  DOCUMENT_ERRORS,
  type DocumentContent,
  type PrintRule,
} from '@hk/core/documents/domain';
import { isDomainError, localizedText } from '@hk/platform/universal';
import {
  LAYOUT_PARITY_TRANSCRIPT,
  documentStyleConformance,
  runLayoutParityScenario,
} from './conformance';
import {
  createFakeDocumentsGate,
  createFixedLayoutProfiles,
  createInMemoryDocumentsStore,
  createRecordingDocumentsAudit,
} from './in-memory';
import { LAYOUT_USE_CASES, createLayouts } from './layouts';
import type { Actor, BusinessScope } from './ports';

/**
 * Laying documents out, through its use cases (ADR 0041). Every name and
 * number here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const LOGO = id(0xf11e);

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const viewer: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['documents:view'],
};
const stranger: Actor = { userId: id(0xa3), isOwner: false, permissions: [] };

const RULE: PrintRule = {
  documentType: 'sales.invoice',
  appliesWhen: { field: 'tax_regime', equals: 'real' },
  title: localizedText('Invoice', 'Facture'),
  sellerFields: [{ key: 'niu', label: localizedText('NIU', 'NIU') }],
  buyerFields: [],
  exemptWording: null,
};

const world = () => {
  const store = createInMemoryDocumentsStore();
  const audit = createRecordingDocumentsAudit();
  const layouts = createLayouts({
    ...store,
    profiles: createFixedLayoutProfiles([RULE], [LOGO]),
    gate: createFakeDocumentsGate(),
    audit,
  });
  return { store, audit, layouts, on: { scope: SHOP, actor: owner } };
};

const STYLE = {
  accentColour: '#1f6feb',
  logoFileId: LOGO,
  stampFileId: null,
  footer: 'Merci',
  paymentInstructions: 'MTN MoMo',
  receiptPaper: '58mm',
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? [error.code, error.details?.['field'], error.details?.['reason']]
          .filter(Boolean)
          .join(' ')
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

const content = (
  overrides: Partial<DocumentContent> = {},
): DocumentContent => ({
  documentType: 'sales.invoice',
  status: 'ISSUED',
  number: 'INV-000001',
  provisionalNumber: null,
  issuedOn: '2026-03-15',
  dueOn: null,
  suppliedOn: null,
  currency: 'XAF',
  minorUnits: 0,
  seller: {
    name: 'Boutique Test',
    lines: [],
    registration: { niu: 'M000000000001A', tax_regime: 'real' },
  },
  buyer: null,
  lines: [],
  taxes: [],
  totals: { net: '0', tax: '0', gross: '0', paid: null, balance: null },
  notes: null,
  ...overrides,
});

describe('the in-memory storage', () => {
  for (const testCase of documentStyleConformance) {
    it(testCase.name, () => testCase.run(createInMemoryDocumentsStore()));
  }

  it('answers what a till asks offline as every other storage does', async () => {
    expect(
      await runLayoutParityScenario(createInMemoryDocumentsStore()),
    ).toEqual(LAYOUT_PARITY_TRANSCRIPT);
  });
});

describe('the layout use cases', () => {
  it('read the style and render offline; setting the style needs the server', () => {
    expect(
      Object.entries(LAYOUT_USE_CASES)
        .filter(([, useCase]) => useCase.offline)
        .map(([name]) => name),
    ).toEqual(['getStyle', 'renderDocument']);
  });
});

describe('a business’s style', () => {
  it('is HK’s default until set, at version 0', async () => {
    expect(await world().layouts.getStyle(world().on)).toEqual(DEFAULT_STYLE);
  });

  it('is set from the version a person saw, and recorded without its texts', async () => {
    const made = world();
    const first = await made.layouts.setStyle({
      ...made.on,
      style: STYLE,
      version: 0,
    });
    expect(first).toEqual({ ...STYLE, accentColour: '#1F6FEB', version: 1 });
    const second = await made.layouts.setStyle({
      ...made.on,
      style: { ...STYLE, footer: null },
      version: 1,
    });
    expect(second).toMatchObject({ footer: null, version: 2 });
    expect(
      await errorOf(() =>
        made.layouts.setStyle({ ...made.on, style: STYLE, version: 1 }),
      ),
    ).toBe(DOCUMENT_ERRORS.CHANGED_MEANWHILE);
    expect(
      made.audit.events.map((event) => [
        event.action,
        event.entityType,
        event.details,
      ]),
    ).toEqual([
      [
        'create',
        'core.document_style',
        {
          changed: [
            'accentColour',
            'logoFileId',
            'footer',
            'paymentInstructions',
            'receiptPaper',
          ],
        },
      ],
      ['update', 'core.document_style', { changed: ['footer'] }],
    ]);
    expect(JSON.stringify(made.audit.events)).not.toContain('MTN MoMo');
  });

  it('needs a logo the business has stored', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.layouts.setStyle({
          ...made.on,
          style: { ...STYLE, logoFileId: id(0xbad) },
          version: 0,
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} logoFileId not_found`);
  });

  it('needs a company stamp the business has stored, like the logo', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.layouts.setStyle({
          ...made.on,
          style: { ...STYLE, stampFileId: id(0xbad) },
          version: 0,
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} stampFileId not_found`);
    // A stored image is taken: the logo's own will do.
    const saved = await made.layouts.setStyle({
      ...made.on,
      style: { ...STYLE, stampFileId: LOGO },
      version: 0,
    });
    expect(saved.stampFileId).toBe(LOGO);
  });

  it('keeps a logo already set without looking for it again', async () => {
    const store = createInMemoryDocumentsStore();
    const seen: string[] = [];
    const layouts = createLayouts({
      ...store,
      profiles: {
        printRules: async () => [],
        imageExists: async (fileId) => {
          seen.push(fileId);
          return true;
        },
      },
      gate: createFakeDocumentsGate(),
    });
    const on = { scope: SHOP, actor: owner };
    await layouts.setStyle({ ...on, style: STYLE, version: 0 });
    await layouts.setStyle({
      ...on,
      style: { ...STYLE, footer: 'Autre' },
      version: 1,
    });
    expect(seen).toEqual([LOGO]);
  });

  it('refuses a style it cannot read', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.layouts.setStyle({
          ...made.on,
          style: { ...STYLE, accentColour: 'blue' },
          version: 0,
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} accentColour invalid`);
  });

  it('is seen by whoever may view documents, and set by whoever may configure them', async () => {
    const made = world();
    expect(await made.layouts.getStyle({ scope: SHOP, actor: viewer })).toEqual(
      DEFAULT_STYLE,
    );
    expect(
      await errorOf(() =>
        made.layouts.getStyle({ scope: SHOP, actor: stranger }),
      ),
    ).toBe(DOCUMENT_ERRORS.ACCESS_DENIED);
    expect(
      await errorOf(() =>
        made.layouts.setStyle({
          scope: SHOP,
          actor: viewer,
          style: STYLE,
          version: 0,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.ACCESS_DENIED);
  });
});

describe('rendering a document', () => {
  it('applies the pack’s rule to a business it covers, and not to one it does not', async () => {
    const made = world();
    const covered = await made.layouts.renderDocument({
      scope: SHOP,
      content: content(),
      locale: 'fr',
      logoSrc: null,
    });
    expect(covered).toContain('NIU\u00A0: M000000000001A');
    const igs = await made.layouts.renderDocument({
      scope: SHOP,
      content: content({
        seller: {
          name: 'Boutique Test',
          lines: [],
          registration: { niu: 'M000000000001A', tax_regime: 'igs' },
        },
      }),
      locale: 'fr',
      logoSrc: null,
    });
    expect(igs).not.toContain('M000000000001A');
  });

  it('prints a receipt on the till’s paper and other documents on A4, unless told', async () => {
    const made = world();
    await made.layouts.setStyle({ ...made.on, style: STYLE, version: 0 });
    const render = (documentType: string, paper?: string) =>
      made.layouts.renderDocument({
        scope: SHOP,
        content: content({ documentType }),
        locale: 'en',
        logoSrc: null,
        paper,
      });
    expect(await render('sales.receipt')).toContain('data-paper="58mm"');
    expect(await render('sales.invoice')).toContain('size: A4');
    expect(await render('sales.invoice', '80mm')).toContain(
      'data-paper="80mm"',
    );
    expect(await errorOf(() => render('sales.invoice', 'letter'))).toBe(
      `${DOCUMENT_ERRORS.FIELD_INVALID} paper invalid`,
    );
  });

  it('refuses a language HK does not have', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.layouts.renderDocument({
          scope: SHOP,
          content: content(),
          locale: 'de',
          logoSrc: null,
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} locale invalid`);
  });
});
