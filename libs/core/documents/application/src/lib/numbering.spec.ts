import { DOCUMENT_ERRORS } from '@hk/core/documents/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { isDomainError } from '@hk/platform/universal';
import {
  NUMBERING_PARITY_TRANSCRIPT,
  numberingRepositoryConformance,
  numberingRepositoryFailureConformance,
  runNumberingParityScenario,
} from './conformance';
import {
  createFakeDocumentsGate,
  createFixedNumberingProfiles,
  createInMemoryDocumentsStore,
  createRecordingDocumentsAudit,
} from './in-memory';
import { NUMBERING_USE_CASES, createNumbering } from './numbering';
import type { Actor, BusinessScope } from './ports';

/**
 * Document numbering, through its use cases. Cases ported from BizTrack's
 * sale-day.test.ts, sales-sync.int-spec.ts, sales.smoke.ts and the sale
 * number service, adapted to ADR 0040: no daily reset, unbroken legal
 * sequences, device numbers never renumbered. Every id here is invented.
 */

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };
const AKWA = id(0xbb01);
const BONABERI = id(0xbb02);

const owner: Actor = { userId: id(0xa1), isOwner: true, permissions: [] };
const accountant: Actor = {
  userId: id(0xa2),
  isOwner: false,
  permissions: ['documents:view'],
};

const world = () => {
  const store = createInMemoryDocumentsStore();
  const audit = createRecordingDocumentsAudit();
  const service = createNumbering({
    ...store,
    profiles: createFixedNumberingProfiles({
      [AKWA]: 'AKWA',
      [BONABERI]: 'BON',
    }),
    gate: createFakeDocumentsGate(),
    newId: sequentialIds(0x9),
    audit,
  });
  const on = { scope: SHOP, actor: owner };
  const assign = (
    n: number,
    documentType: string,
    date = '2026-03-15',
    branchId: string | null = null,
  ) =>
    service.assignNumber({
      scope: SHOP,
      documentType,
      documentId: id(0xd000 + n),
      date,
      branchId,
    });
  return { store, audit, service, on, assign };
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

describe('the in-memory storage', () => {
  for (const testCase of [
    ...numberingRepositoryConformance,
    ...numberingRepositoryFailureConformance,
  ]) {
    it(testCase.name, () => testCase.run(createInMemoryDocumentsStore()));
  }

  it('answers what a till asks offline as every other storage does', async () => {
    expect(
      await runNumberingParityScenario(createInMemoryDocumentsStore()),
    ).toEqual(NUMBERING_PARITY_TRANSCRIPT);
  });
});

describe('the numbering use cases', () => {
  it('list series offline; everything else needs the server', () => {
    expect(
      Object.entries(NUMBERING_USE_CASES)
        .filter(([, useCase]) => useCase.offline)
        .map(([name]) => name),
    ).toEqual(['listSeries']);
  });

  it('let only whoever may configure documents set a series', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.setSeries({
          scope: SHOP,
          actor: accountant,
          documentType: 'sales.quote',
          branchId: null,
          format: 'Q-{###}',
          resets: 'never',
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.ACCESS_DENIED);
    expect(
      await made.service.listSeries({ scope: SHOP, actor: accountant }),
    ).toEqual([]);
  });
});

describe('numbering a document', () => {
  // BizTrack: sale-number.service.ts, "4th sale → …-0004"; but no daily reset here.
  it('gives the next number of the series, and continues across days', async () => {
    const made = world();
    expect((await made.assign(1, 'sales.invoice', '2026-03-15')).number).toBe(
      'INV-000001',
    );
    expect((await made.assign(2, 'sales.invoice', '2026-03-15')).number).toBe(
      'INV-000002',
    );
    expect((await made.assign(3, 'sales.invoice', '2026-03-16')).number).toBe(
      'INV-000003',
    );
  });

  // BizTrack: sales.smoke.ts and sales-sync.int-spec.ts, "the same clientId gives one sale and one number".
  it('gives the same document the same number when asked again', async () => {
    const made = world();
    const first = await made.assign(1, 'sales.invoice');
    expect(first).toEqual({ number: 'INV-000001', replayed: false });
    expect(await made.assign(1, 'sales.invoice')).toEqual({
      number: 'INV-000001',
      replayed: true,
    });
    expect((await made.assign(2, 'sales.invoice')).number).toBe('INV-000002');
  });

  it('restarts a yearly series each year, by the document’s date', async () => {
    const made = world();
    expect((await made.assign(1, 'sales.receipt', '2026-12-31')).number).toBe(
      'REC-2026-000001',
    );
    expect((await made.assign(2, 'sales.receipt', '2027-01-01')).number).toBe(
      'REC-2027-000001',
    );
    expect((await made.assign(3, 'sales.receipt', '2026-12-30')).number).toBe(
      'REC-2026-000002',
    );
  });

  it('uses the branch’s series when it has one, else the business’s', async () => {
    const made = world();
    await made.service.setSeries({
      ...made.on,
      documentType: 'sales.receipt',
      branchId: AKWA,
      format: 'REC-{BR}-{YYYY}-{####}',
      resets: 'yearly',
    });
    expect(
      (await made.assign(1, 'sales.receipt', '2026-03-15', AKWA)).number,
    ).toBe('REC-AKWA-2026-0001');
    expect(
      (await made.assign(2, 'sales.receipt', '2026-03-15', BONABERI)).number,
    ).toBe('REC-2026-000001');
    expect(
      (await made.assign(3, 'sales.receipt', '2026-03-15', AKWA)).number,
    ).toBe('REC-AKWA-2026-0002');
  });

  it('applies a new format from the next number, counting on', async () => {
    const made = world();
    await made.assign(1, 'sales.invoice');
    const [invoices] = await made.service.listSeries(made.on);
    await made.service.setSeries({
      ...made.on,
      documentType: 'sales.invoice',
      branchId: null,
      format: 'FAC-{YYYY}-{######}',
      resets: 'never',
      version: invoices?.version ?? 0,
    });
    expect((await made.assign(2, 'sales.invoice')).number).toBe(
      'FAC-2026-000002',
    );
    // The first keeps its number.
    expect((await made.assign(1, 'sales.invoice')).number).toBe('INV-000001');
  });

  it('gives no number twice, even when two series would, and gives the sequence back', async () => {
    const made = world();
    await made.service.setSeries({
      ...made.on,
      documentType: 'sales.quote',
      branchId: AKWA,
      format: 'Q-{BR}{###}',
      resets: 'never',
    });
    await made.service.setSeries({
      ...made.on,
      documentType: 'sales.quote',
      branchId: null,
      format: 'Q-AKWA{###}',
      resets: 'never',
    });
    expect(
      (await made.assign(1, 'sales.quote', '2026-03-15', AKWA)).number,
    ).toBe('Q-AKWA001');
    // The business's series renders the same text: refused, nothing kept.
    expect(await errorOf(() => made.assign(2, 'sales.quote'))).toBe(
      DOCUMENT_ERRORS.NUMBER_TAKEN,
    );
    const business = (await made.service.listSeries(made.on)).find(
      (each) => each.branchId === null,
    );
    await made.service.setSeries({
      ...made.on,
      documentType: 'sales.quote',
      branchId: null,
      format: 'QT-{###}',
      resets: 'never',
      version: business?.version ?? 0,
    });
    // Its counter was given back: still 1.
    expect((await made.assign(2, 'sales.quote')).number).toBe('QT-001');
  });

  it('is refused for a type, date or document id it cannot read', async () => {
    const made = world();
    expect(await errorOf(() => made.assign(1, 'Invoice'))).toBe(
      `${DOCUMENT_ERRORS.FIELD_INVALID} documentType invalid`,
    );
    expect(
      await errorOf(() => made.assign(1, 'sales.invoice', '15/03/2026')),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} date invalid`);
    expect(
      await errorOf(() =>
        made.assign(1, 'sales.invoice', '2026-03-15', id(0xbb99)),
      ),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} branchId not_found`);
  });

  it('keeps each business’s sequences apart', async () => {
    const made = world();
    await made.assign(1, 'sales.invoice');
    expect(
      (
        await made.service.assignNumber({
          scope: DEPOT,
          documentType: 'sales.invoice',
          documentId: id(0xd001),
          date: '2026-03-15',
          branchId: null,
        })
      ).number,
    ).toBe('INV-000001');
  });
});

describe('a type the law numbers in one unbroken sequence', () => {
  it('starts with a series that never restarts, even one usually restarting', async () => {
    const store = createInMemoryDocumentsStore();
    const service = createNumbering({
      ...store,
      profiles: createFixedNumberingProfiles({}, [
        { documentType: 'sales.receipt', gapFree: true, resets: 'never' },
      ]),
      gate: createFakeDocumentsGate(),
      newId: sequentialIds(0x9),
    });
    const assign = (n: number, date: string) =>
      service.assignNumber({
        scope: SHOP,
        documentType: 'sales.receipt',
        documentId: id(0xd000 + n),
        date,
        branchId: null,
      });
    expect((await assign(1, '2026-12-31')).number).toBe('REC-000001');
    expect((await assign(2, '2027-01-01')).number).toBe('REC-000002');
  });
});

describe('a number never used', () => {
  it('is cancelled with why, kept, and never given again', async () => {
    const made = world();
    await made.assign(1, 'sales.invoice');
    const cancelled = await made.service.cancelNumber({
      scope: SHOP,
      documentType: 'sales.invoice',
      documentId: id(0xd001),
      reason: ' Brouillon abandonné ',
    });
    expect(cancelled).toMatchObject({
      number: 'INV-000001',
      status: 'CANCELLED',
      cancelReason: 'Brouillon abandonné',
    });
    expect(await errorOf(() => made.assign(1, 'sales.invoice'))).toBe(
      DOCUMENT_ERRORS.NUMBER_CANCELLED,
    );
    // The sequence goes on: no gap, the cancelled one is explained.
    expect((await made.assign(2, 'sales.invoice')).number).toBe('INV-000002');
    expect(made.audit.events).toEqual([
      expect.objectContaining({
        actorUserId: null,
        entityType: 'core.document_number',
        details: expect.objectContaining({
          number: 'INV-000001',
          status: 'CANCELLED',
        }),
      }),
    ]);
  });

  it('keeps the first reason when cancelled again', async () => {
    const made = world();
    await made.assign(1, 'sales.invoice');
    const cancel = (reason: string) =>
      made.service.cancelNumber({
        scope: SHOP,
        documentType: 'sales.invoice',
        documentId: id(0xd001),
        reason,
      });
    await cancel('Brouillon abandonné');
    expect(await cancel('Autre raison')).toMatchObject({
      cancelReason: 'Brouillon abandonné',
    });
    expect(made.audit.events).toHaveLength(1);
  });

  it('needs a reason, and a number to cancel', async () => {
    const made = world();
    await made.assign(1, 'sales.invoice');
    expect(
      await errorOf(() =>
        made.service.cancelNumber({
          scope: SHOP,
          documentType: 'sales.invoice',
          documentId: id(0xd001),
          reason: '  ',
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} reason required`);
    expect(
      await errorOf(() =>
        made.service.cancelNumber({
          scope: SHOP,
          documentType: 'sales.invoice',
          documentId: id(0xd002),
          reason: 'x',
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.NUMBER_NOT_FOUND);
  });
});

describe('setting a series', () => {
  it('reads a format in capitals, and says what is wrong with one', async () => {
    const made = world();
    const set = (
      format: unknown,
      resets: unknown = 'never',
      branchId: string | null = null,
      documentType = 'sales.quote',
    ) =>
      made.service.setSeries({
        ...made.on,
        documentType,
        branchId,
        format,
        resets,
      });
    expect((await set('qt-{yyyy}-{####}', 'yearly')).format).toBe(
      'QT-{YYYY}-{####}',
    );
    for (const [format, resets, branchId, reason] of [
      ['Q-{##}', 'never', null, 'format sequence_digits'],
      ['Q-{###}-{###}', 'never', null, 'format one_sequence'],
      ['Q-{###}', 'yearly', null, 'format year_required'],
      ['Q-{###}', 'never', AKWA, 'format branch_required'],
      ['Q {###}', 'never', null, 'format invalid'],
      ['Q-{DATE}-{###}', 'never', null, 'format invalid'],
    ] as const) {
      expect(
        await errorOf(() => set(format, resets, branchId, 'sales.order')),
      ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} ${reason}`);
    }
    expect(
      await errorOf(() => set('Q-{###}', 'daily', null, 'sales.order')),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} resets invalid`);
  });

  it('is refused for a branch the business does not have', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.setSeries({
          ...made.on,
          documentType: 'sales.receipt',
          branchId: id(0xbb99),
          format: 'R-{BR}-{###}',
          resets: 'never',
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.FIELD_INVALID} branchId not_found`);
  });

  it('saved unchanged, stays as it was, at its version, with nothing recorded', async () => {
    const made = world();
    const first = await made.service.setSeries({
      ...made.on,
      documentType: 'sales.quote',
      branchId: null,
      format: 'Q-{###}',
      resets: 'never',
    });
    expect(
      await made.service.setSeries({
        ...made.on,
        documentType: 'sales.quote',
        branchId: null,
        format: 'q-{###}',
        resets: 'never',
        version: first.version,
      }),
    ).toEqual(first);
    expect(made.audit.events.map((event) => event.action)).toEqual(['create']);
  });

  it('keeps an invoice series unbroken and never restarting, as the law says', async () => {
    const made = world();
    expect(
      await errorOf(() =>
        made.service.setSeries({
          ...made.on,
          documentType: 'sales.invoice',
          branchId: null,
          format: 'INV-{YYYY}-{#####}',
          resets: 'yearly',
        }),
      ),
    ).toBe(`${DOCUMENT_ERRORS.SERIES_LEGAL} resets_never`);
  });

  it('keeps a used series restarting, or not, as it did', async () => {
    const made = world();
    await made.assign(1, 'sales.receipt');
    const [receipts] = await made.service.listSeries(made.on);
    expect(
      await errorOf(() =>
        made.service.setSeries({
          ...made.on,
          documentType: 'sales.receipt',
          branchId: null,
          format: 'REC-{######}',
          resets: 'never',
          version: receipts?.version ?? 0,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.SERIES_IN_USE);
  });

  it('changes from the version a person saw, and records the change', async () => {
    const made = world();
    const first = await made.service.setSeries({
      ...made.on,
      documentType: 'sales.quote',
      branchId: null,
      format: 'Q-{###}',
      resets: 'never',
    });
    expect(
      await errorOf(() =>
        made.service.setSeries({
          ...made.on,
          documentType: 'sales.quote',
          branchId: null,
          format: 'D-{###}',
          resets: 'never',
          version: 9,
        }),
      ),
    ).toBe(DOCUMENT_ERRORS.CHANGED_MEANWHILE);
    const changed = await made.service.setSeries({
      ...made.on,
      documentType: 'sales.quote',
      branchId: null,
      format: 'D-{###}',
      resets: 'never',
      version: first.version,
    });
    expect(changed).toMatchObject({ format: 'D-{###}', version: 2 });
    expect(
      made.audit.events.map((event) => [
        event.action,
        event.details['to'] ?? event.details['format'],
      ]),
    ).toEqual([
      ['create', 'Q-{###}'],
      ['update', 'D-{###}'],
    ]);
  });
});

describe('device numbers', () => {
  const lease = (
    made: ReturnType<typeof world>,
    n: number,
    deviceKey: string,
    size: unknown = 50,
    documentType = 'sales.receipt',
  ) =>
    made.service.leaseNumbers({
      scope: SHOP,
      leaseId: id(0x1e00 + n),
      deviceKey,
      documentType,
      size,
    });

  it('give each device a code and blocks of numbers that never repeat', async () => {
    const made = world();
    expect(await lease(made, 1, 'till-akwa')).toEqual({
      leaseId: id(0x1e01),
      deviceCode: 'D01',
      documentType: 'sales.receipt',
      from: 1,
      to: 50,
      first: 'POS-D01-000001',
      last: 'POS-D01-000050',
    });
    expect(await lease(made, 2, 'till-akwa')).toMatchObject({
      deviceCode: 'D01',
      from: 51,
      to: 100,
    });
    expect(await lease(made, 3, 'till-bonaberi', 10)).toMatchObject({
      deviceCode: 'D02',
      from: 1,
      first: 'POS-D02-000001',
    });
    expect(await lease(made, 4, 'till-akwa', 5, 'sales.quote')).toMatchObject({
      first: 'QT-D01-000001',
    });
  });

  it('give the same block for the same lease, and refuse it to another device', async () => {
    const made = world();
    const first = await lease(made, 1, 'till-akwa');
    expect(await lease(made, 1, 'till-akwa')).toEqual(first);
    expect(await errorOf(() => lease(made, 1, 'till-bonaberi'))).toBe(
      DOCUMENT_ERRORS.LEASE_MISMATCH,
    );
    expect(
      await errorOf(() => lease(made, 1, 'till-akwa', 50, 'sales.quote')),
    ).toBe(DOCUMENT_ERRORS.LEASE_MISMATCH);
  });

  it('lease 1 to 1000 at a time', async () => {
    const made = world();
    for (const size of [0, 1001, 2.5, '50']) {
      expect(await errorOf(() => lease(made, 1, 'till-akwa', size))).toBe(
        `${DOCUMENT_ERRORS.FIELD_INVALID} size invalid`,
      );
    }
    expect(await errorOf(() => lease(made, 1, '  ', 5))).toBe(
      `${DOCUMENT_ERRORS.FIELD_INVALID} deviceKey required`,
    );
  });
});
