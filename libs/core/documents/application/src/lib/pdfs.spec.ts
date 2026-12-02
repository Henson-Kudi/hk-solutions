import {
  DOCUMENT_ERRORS,
  type DocumentContent,
} from '@hk/core/documents/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  createFakeDocumentSource,
  createFakeDocumentsGate,
  createFakePdfRenderer,
  createFixedClock,
  createFixedLayoutProfiles,
  createInMemoryDocumentsStore,
  createTestShareTokens,
} from './in-memory';
import { createLayouts } from './layouts';
import { PDF_USE_CASES, createPdfs } from './pdfs';
import { createSharing } from './sharing';
import type { BusinessScope } from './ports';

/**
 * Documents as PDFs (ADR 0043). Every name and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const INVOICE = id(0xd001);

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
  seller: { name: 'Boutique Test', lines: [], registration: {} },
  buyer: null,
  lines: [],
  taxes: [],
  totals: { net: '0', tax: '0', gross: '0', paid: null, balance: null },
  notes: null,
  ...overrides,
});

const world = () => {
  const store = createInMemoryDocumentsStore();
  const gate = createFakeDocumentsGate();
  const source = createFakeDocumentSource();
  const renderer = createFakePdfRenderer();
  const layouts = createLayouts({
    ...store,
    profiles: createFixedLayoutProfiles(),
    gate,
  });
  const sharing = createSharing({
    ...store,
    tokens: createTestShareTokens(),
    source,
    layouts,
    clock: createFixedClock(),
    newId: sequentialIds(0x9),
    publicBaseUrl: 'https://app.example',
  });
  source.set('sales.invoice', INVOICE, {
    content: content(),
    locale: 'fr',
    logoSrc: null,
  });
  const pdfs = createPdfs({ layouts, sharing, renderer });
  return { source, renderer, sharing, pdfs };
};

/** The bytes as text: ASCII only, as the fake answers. TextDecoder is not in Hermes. */
const text = (bytes: Uint8Array): string => String.fromCharCode(...bytes);

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error)
      ? `${error.code} ${String(error.details?.['retry'] ?? '')}`.trim()
      : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the PDF use cases', () => {
  it('need the server', () => {
    expect(
      Object.values(PDF_USE_CASES).filter((useCase) => useCase.offline),
    ).toEqual([]);
  });
});

describe('a document as a PDF', () => {
  it('is made from the same page as everywhere else', async () => {
    const made = world();
    const pdf = await made.pdfs.renderPdf({
      scope: SHOP,
      content: content(),
      locale: 'en',
      logoSrc: null,
    });
    expect(text(pdf).startsWith('%PDF')).toBe(true);
    expect(made.renderer.pages).toHaveLength(1);
    expect(made.renderer.pages[0]).toContain('INV-000001');
    expect(
      made.renderer.pages[0]?.startsWith('<!doctype html><html lang="en"'),
    ).toBe(true);
    expect(made.renderer.papers).toEqual(['a4']);
  });

  it('says whether retrying may help when it cannot be made', async () => {
    const made = world();
    made.renderer.failNext('unavailable');
    expect(
      await errorOf(() =>
        made.pdfs.renderPdf({
          scope: SHOP,
          content: content(),
          locale: 'en',
          logoSrc: null,
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.PDF_UNAVAILABLE} later`);
    made.renderer.failNext('failed');
    expect(
      await errorOf(() =>
        made.pdfs.renderPdf({
          scope: SHOP,
          content: content(),
          locale: 'en',
          logoSrc: null,
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.PDF_FAILED} never`);
  });

  it('refuses what rendering refuses, before asking the PDF service', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.pdfs.renderPdf({
          scope: SHOP,
          content: content(),
          locale: 'de',
          logoSrc: null,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.FIELD_INVALID);
    expect(made.renderer.pages).toEqual([]);
  });
});

describe('a shared document as a PDF', () => {
  it('prints a shared receipt on the till’s roll', async () => {
    const made = world();
    made.source.set('sales.receipt', id(0xd002), {
      content: content({
        documentType: 'sales.receipt',
        number: null,
        provisionalNumber: 'POS-D01-000001',
      }),
      locale: 'fr',
      logoSrc: null,
    });
    const shared = await made.sharing.shareDocument({
      scope: SHOP,
      actorUserId: null,
      documentType: 'sales.receipt',
      documentId: id(0xd002),
    });
    await made.pdfs.openSharedPdf({
      token: shared.url.slice(shared.url.lastIndexOf('/') + 1),
    });
    expect(made.renderer.papers).toEqual(['80mm']);
  });

  it('opens behind its link as it is now, and not once revoked', async () => {
    const made = world();
    const shared = await made.sharing.shareDocument({
      scope: SHOP,
      actorUserId: null,
      documentType: 'sales.invoice',
      documentId: INVOICE,
    });
    const token = shared.url.slice(shared.url.lastIndexOf('/') + 1);
    made.source.set('sales.invoice', INVOICE, {
      content: content({ status: 'VOIDED' }),
      locale: 'fr',
      logoSrc: null,
    });
    expect(text(await made.pdfs.openSharedPdf({ token }))).toBe('%PDF-fake');
    expect(made.renderer.pages[0]).toContain('ANNULÉ');
    await made.sharing.revokeShare({
      scope: SHOP,
      actorUserId: null,
      linkId: shared.link.id,
    });
    expect(await errorOf(() => made.pdfs.openSharedPdf({ token }))).toBe(
      DOCUMENT_ERRORS.SHARE_NOT_FOUND,
    );
    expect(
      await errorOf(() => made.pdfs.openSharedPdf({ token: 'nope' })),
    ).toBe(DOCUMENT_ERRORS.SHARE_NOT_FOUND);
    expect(made.renderer.pages).toHaveLength(1);
  });
});
