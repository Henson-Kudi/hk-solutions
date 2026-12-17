import {
  DOCUMENT_ERRORS,
  SHARE_RULES,
  type DocumentContent,
} from '@hk/core/documents/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  shareRepositoryConformance,
  sharePointerConformance,
} from './conformance';
import {
  createFakeDocumentSource,
  createFakeDocumentsGate,
  createFixedClock,
  createFixedLayoutProfiles,
  createInMemoryDocumentsStore,
  createRecordingDocumentsAudit,
  createTestShareTokens,
} from './in-memory';
import { createLayouts } from './layouts';
import { SHARING_USE_CASES, createSharing } from './sharing';
import type { BusinessScope } from './ports';

/**
 * Sharing documents by link, through its use cases (ADR 0042). Cases from
 * BizTrack's public receipt (/r/<saleId>), adapted: a token that cannot be
 * guessed, revocable, a voided document stamped, openings counted without
 * recording who. Every name and id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const CASHIER = id(0xa1);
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
  buyer: { name: 'Client Test', lines: [], taxIds: {} },
  lines: [],
  taxes: [],
  totals: { net: '1000', tax: '0', gross: '1000', paid: null, balance: null },
  notes: null,
  ...overrides,
});

const world = () => {
  const store = createInMemoryDocumentsStore();
  const gate = createFakeDocumentsGate();
  const source = createFakeDocumentSource();
  const tokens = createTestShareTokens();
  const clock = createFixedClock();
  const audit = createRecordingDocumentsAudit();
  const layouts = createLayouts({
    ...store,
    profiles: createFixedLayoutProfiles(),
    gate,
  });
  const sharing = createSharing({
    ...store,
    tokens,
    source,
    layouts,
    clock,
    newId: sequentialIds(0x9),
    publicBaseUrl: 'https://app.example/',
    audit,
  });
  source.set('sales.invoice', INVOICE, {
    content: content(),
    locale: 'fr',
    logoSrc: null,
  });
  const share = (scope = SHOP, documentId = INVOICE) =>
    sharing.shareDocument({
      scope,
      actorUserId: CASHIER,
      documentType: 'sales.invoice',
      documentId,
    });
  const tokenOf = (url: string): string => url.slice(url.lastIndexOf('/') + 1);
  return { store, source, tokens, clock, audit, sharing, share, tokenOf };
};

const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : `not a domain error: ${error}`;
  }
  return 'nothing was thrown';
};

describe('the in-memory storage', () => {
  for (const testCase of [
    ...shareRepositoryConformance,
    ...sharePointerConformance,
  ]) {
    it(testCase.name, () => testCase.run(createInMemoryDocumentsStore()));
  }
});

describe('the sharing use cases', () => {
  it('all need the server', () => {
    expect(
      Object.values(SHARING_USE_CASES).filter((useCase) => useCase.offline),
    ).toEqual([]);
  });
});

describe('sharing a document', () => {
  it('makes a link that opens the document, and keeps only the token’s hash', async () => {
    const made = world();
    const shared = await made.share();
    expect(shared.url).toBe(`https://app.example/d/${made.tokens.issued[0]}`);
    expect(shared.link).toEqual({
      id: shared.link.id,
      documentType: 'sales.invoice',
      documentId: INVOICE,
      createdBy: CASHIER,
      createdAt: '2026-03-15T09:00:00.000Z',
      revokedAt: null,
      revokedBy: null,
      opens: 0,
      lastOpenedAt: null,
    });
    expect(
      JSON.stringify(
        await made.sharing.listShares({
          scope: SHOP,
          documentType: 'sales.invoice',
          documentId: INVOICE,
        }),
      ),
    ).not.toContain(made.tokens.issued[0]);
    const html = await made.sharing.openShared({
      token: made.tokenOf(shared.url),
    });
    expect(html).toContain('INV-000001');
    expect(html).toContain('<html lang="fr"');
  });

  it('makes a new link each time, each revocable on its own', async () => {
    const made = world();
    const first = await made.share();
    const second = await made.share();
    expect(first.url).not.toBe(second.url);
    await made.sharing.revokeShare({
      scope: SHOP,
      actorUserId: CASHIER,
      linkId: first.link.id,
    });
    expect(
      await errorOf(() =>
        made.sharing.openShared({ token: made.tokenOf(first.url) }),
      ),
    ).toBe(DOCUMENT_ERRORS.SHARE_NOT_FOUND);
    expect(
      await made.sharing.openShared({ token: made.tokenOf(second.url) }),
    ).toContain('INV-000001');
  });

  it('refuses a draft, a document that does not exist, and a type it cannot read', async () => {
    const made = world();
    made.source.set('sales.invoice', id(0xd002), {
      content: content({ status: 'DRAFT' }),
      locale: 'fr',
      logoSrc: null,
    });
    expect(await errorOf(() => made.share(SHOP, id(0xd002)))).toBe(
      DOCUMENT_ERRORS.NOT_SHAREABLE,
    );
    // Nor a sample (ADR 0111), were a product ever to give one.
    made.source.set('sales.invoice', id(0xd004), {
      content: content({ status: 'SAMPLE' }),
      locale: 'fr',
      logoSrc: null,
    });
    expect(await errorOf(() => made.share(SHOP, id(0xd004)))).toBe(
      DOCUMENT_ERRORS.NOT_SHAREABLE,
    );
    expect(await errorOf(() => made.share(SHOP, id(0xd003)))).toBe(
      DOCUMENT_ERRORS.DOCUMENT_NOT_FOUND,
    );
    expect(
      await errorOf(() =>
        made.sharing.shareDocument({
          scope: SHOP,
          actorUserId: null,
          documentType: 'Invoice',
          documentId: INVOICE,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.FIELD_INVALID);
    expect(made.tokens.issued).toEqual([]);
  });

  it('gives a document at most 50 open links, and another once one is revoked', async () => {
    const made = world();
    const links = [];
    for (let n = 0; n < SHARE_RULES.maxActivePerDocument; n += 1)
      links.push(await made.share());
    expect(await errorOf(() => made.share())).toBe(
      DOCUMENT_ERRORS.TOO_MANY_SHARES,
    );
    await made.sharing.revokeShare({
      scope: SHOP,
      actorUserId: CASHIER,
      linkId: links[0]?.link.id ?? '',
    });
    expect((await made.share()).url).toContain('/d/hkd_');
  });

  it('records who shared and who revoked, never the address', async () => {
    const made = world();
    const shared = await made.share();
    await made.sharing.revokeShare({
      scope: SHOP,
      actorUserId: id(0xa2),
      linkId: shared.link.id,
    });
    expect(
      made.audit.events.map((event) => [
        event.action,
        event.actorUserId,
        event.entityType,
        event.entityId,
      ]),
    ).toEqual([
      ['create', CASHIER, 'core.document_share', shared.link.id],
      ['update', id(0xa2), 'core.document_share', shared.link.id],
    ]);
    expect(JSON.stringify(made.audit.events)).not.toContain('hkd_');
  });
});

describe('revoking a link', () => {
  it('keeps it listed with who revoked it, and changes nothing the second time', async () => {
    const made = world();
    const shared = await made.share();
    made.clock.set('2026-03-16T10:00:00.000Z');
    const revoked = await made.sharing.revokeShare({
      scope: SHOP,
      actorUserId: id(0xa2),
      linkId: shared.link.id,
    });
    expect(revoked).toMatchObject({
      revokedAt: '2026-03-16T10:00:00.000Z',
      revokedBy: id(0xa2),
    });
    made.clock.set('2026-03-17T10:00:00.000Z');
    expect(
      await made.sharing.revokeShare({
        scope: SHOP,
        actorUserId: id(0xa3),
        linkId: shared.link.id,
      }),
    ).toEqual(revoked);
    expect(
      await made.sharing.listShares({
        scope: SHOP,
        documentType: 'sales.invoice',
        documentId: INVOICE,
      }),
    ).toEqual([revoked]);
    expect(made.audit.events).toHaveLength(2);
  });

  it('is refused for a link the business does not have', async () => {
    const made = world();
    const shared = await made.share();
    expect(
      await errorOf(() =>
        made.sharing.revokeShare({
          scope: DEPOT,
          actorUserId: null,
          linkId: shared.link.id,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.SHARE_NOT_FOUND);
  });
});

describe('opening a link', () => {
  it('shows the document as it is now: voided after sharing, it is stamped', async () => {
    const made = world();
    const shared = await made.share();
    made.source.set('sales.invoice', INVOICE, {
      content: content({ status: 'VOIDED' }),
      locale: 'en',
      logoSrc: null,
    });
    const html = await made.sharing.openShared({
      token: made.tokenOf(shared.url),
    });
    expect(html).toContain('<div class="stamp">VOIDED</div>');
  });

  it('counts each opening, and when, without recording who', async () => {
    const made = world();
    const shared = await made.share();
    made.clock.set('2026-03-20T08:00:00.000Z');
    await made.sharing.openShared({ token: made.tokenOf(shared.url) });
    made.clock.set('2026-03-21T08:00:00.000Z');
    await made.sharing.openShared({ token: made.tokenOf(shared.url) });
    expect(
      await made.sharing.listShares({
        scope: SHOP,
        documentType: 'sales.invoice',
        documentId: INVOICE,
      }),
    ).toEqual([
      { ...shared.link, opens: 2, lastOpenedAt: '2026-03-21T08:00:00.000Z' },
    ]);
  });

  it('answers the same for a revoked, unknown or malformed link, or a document that is gone or a draft again', async () => {
    const made = world();
    const shared = await made.share();
    const token = made.tokenOf(shared.url);
    const unknown = `hkd_${'B'.repeat(43)}`;
    for (const value of [unknown, 'hkd_short', `${token}x`, '', null, 42]) {
      expect([
        value,
        await errorOf(() => made.sharing.openShared({ token: value })),
      ]).toEqual([value, DOCUMENT_ERRORS.SHARE_NOT_FOUND]);
    }
    made.source.set('sales.invoice', INVOICE, {
      content: content({ status: 'DRAFT' }),
      locale: 'fr',
      logoSrc: null,
    });
    expect(await errorOf(() => made.sharing.openShared({ token }))).toBe(
      DOCUMENT_ERRORS.SHARE_NOT_FOUND,
    );
    made.source.set('sales.invoice', INVOICE, {
      content: content({ status: 'SAMPLE' }),
      locale: 'fr',
      logoSrc: null,
    });
    expect(await errorOf(() => made.sharing.openShared({ token }))).toBe(
      DOCUMENT_ERRORS.SHARE_NOT_FOUND,
    );
    made.source.set('sales.invoice', INVOICE, null);
    expect(await errorOf(() => made.sharing.openShared({ token }))).toBe(
      DOCUMENT_ERRORS.SHARE_NOT_FOUND,
    );
    // Nothing that failed was counted.
    expect(
      (
        await made.sharing.listShares({
          scope: SHOP,
          documentType: 'sales.invoice',
          documentId: INVOICE,
        })
      )[0]?.opens,
    ).toBe(0);
  });

  it('opens a link of any business from no business at all', async () => {
    const made = world();
    made.source.set('sales.invoice', id(0xd009), {
      content: content({ number: 'INV-000009' }),
      locale: 'fr',
      logoSrc: null,
    });
    const shared = await made.share(DEPOT, id(0xd009));
    expect(
      await made.sharing.openShared({ token: made.tokenOf(shared.url) }),
    ).toContain('INV-000009');
  });
});
