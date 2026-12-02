import {
  createFakeDocumentSource,
  createFixedClock,
  createFixedLayoutProfiles,
  createLayouts,
  createSharing,
  LAYOUT_PARITY_TRANSCRIPT,
  NUMBERING_PARITY_TRANSCRIPT,
  documentStyleConformance,
  sendRepositoryConformance,
  shareRepositoryConformance,
  sharePointerConformance,
  runLayoutParityScenario,
  createFakeDocumentsGate,
  createFixedNumberingProfiles,
  createNumbering,
  numberingRepositoryConformance,
  numberingRepositoryFailureConformance,
  runNumberingParityScenario,
  type BusinessScope,
  type DocumentsStorageSubject,
} from '@hk/core/documents/application';
import {
  createDatabase,
  findTenantCatalogViolations,
  findTenantSchemaViolations,
  requireSystemTransaction,
  requireTenantTransaction,
  tablesOf,
  withSystemTransaction,
  type Database,
} from '@hk/platform/db';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { createUuidV7Generator, isDomainError } from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import {
  PgDocumentStyleRepository,
  PgNumberingRepository,
  PgSendRepository,
  PgSharePointers,
  PgShareRepository,
  createNodeShareTokens,
  createPgDocumentsUnitOfWork,
} from './pg-numbering';
import {
  DOCUMENTS_GLOBAL_TABLES,
  documentsTables,
  type DocumentsTables,
} from './schema';

/**
 * Document numbering on PostgreSQL. Every id here is invented.
 */

const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const id = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const SHOP: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb001) };
const DEPOT: BusinessScope = { tenantId: id(0xf001), businessId: id(0xb002) };

const TABLES = [
  'document_series',
  'document_counters',
  'document_numbers',
  'document_devices',
  'document_device_counters',
  'document_leases',
  'document_styles',
  'document_shares',
  'document_share_tokens',
  'document_sends',
];

describe('test setup', () => {
  it('has a PostgreSQL to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(adminUrl).toBeDefined();
    }
  });
});

describeWithPostgres('document numbering on PostgreSQL', () => {
  let schema: TestSchema<DocumentsTables>;
  let database: Database;
  let storage: DocumentsStorageSubject;

  const table = (name: string) => sql.raw(`${schema.name}.${name}`);

  const errorOf = async (action: () => Promise<unknown>): Promise<string> => {
    try {
      await action();
    } catch (error) {
      if (isDomainError(error)) return error.code;
      const cause = (error as { cause?: { message?: string } }).cause;
      return cause?.message ?? (error as Error).message;
    }
    return 'nothing was thrown';
  };

  const inBusiness = <Row extends Record<string, unknown>>(
    scope: BusinessScope,
    ...statements: ReturnType<typeof sql>[]
  ): Promise<Row[]> =>
    storage.unitOfWork.tenant(scope, async () => {
      let rows: Row[] = [];
      for (const statement of statements) {
        rows = (await requireTenantTransaction().execute<Row>(statement))
          .rows as unknown as Row[];
      }
      return rows;
    });

  const insertSeries = (
    scope: BusinessScope,
    seriesId: string,
    overrides: Partial<Record<string, string | null>> = {},
  ) => {
    const row = {
      businessId: scope.businessId,
      documentType: 'sales.invoice',
      branchId: null,
      format: 'INV-{######}',
      resets: 'never',
      ...overrides,
    };
    return sql`insert into ${table('document_series')}
        (id, tenant_id, business_id, document_type, branch_id, format, resets)
      values (${seriesId}, ${scope.tenantId}, ${row.businessId}, ${row.documentType},
              ${row.branchId}, ${row.format}, ${row.resets})`;
  };

  const insertNumber = (
    rowId: string,
    overrides: Partial<Record<string, string | number | null>> = {},
  ) => {
    const row = {
      documentId: 'doc-1',
      number: 'INV-000001',
      period: '',
      sequence: 1,
      status: 'ASSIGNED',
      cancelReason: null,
      ...overrides,
    };
    return sql`insert into ${table('document_numbers')}
        (id, tenant_id, business_id, document_type, document_id, number, series_id,
         period, sequence, document_date, status, cancel_reason)
      values (${rowId}, ${SHOP.tenantId}, ${SHOP.businessId}, 'sales.invoice',
              ${row.documentId}, ${row.number}, ${id(0x5001)}, ${row.period},
              ${row.sequence}, '2026-03-15', ${row.status}, ${row.cancelReason})`;
  };

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'documents',
      define: (pgSchema) => documentsTables(pgSchema),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'documents-spec',
      maxConnections: 8,
    });
    storage = {
      numbering: new PgNumberingRepository(
        schema.tables,
        createUuidV7Generator(),
      ),
      styles: new PgDocumentStyleRepository(
        schema.tables,
        createUuidV7Generator(),
      ),
      shares: new PgShareRepository(schema.tables),
      pointers: new PgSharePointers(schema.tables),
      sends: new PgSendRepository(schema.tables),
      unitOfWork: createPgDocumentsUnitOfWork(database),
    };
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    // In one statement: the tables refer to one another.
    await schema.admin.query(
      `truncate ${TABLES.map((name) => `${schema.name}.${name}`).join(', ')}`,
    );
  });

  describe('PgNumberingRepository conformance', () => {
    for (const testCase of [
      ...numberingRepositoryConformance,
      ...numberingRepositoryFailureConformance,
    ]) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('PgSendRepository conformance', () => {
    for (const testCase of sendRepositoryConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  describe('the sendings table', () => {
    const send = (overrides: Partial<Record<string, string | null>> = {}) => {
      const row = {
        requestId: 'request-1',
        channel: 'whatsapp',
        recipient: '+237•••••001',
        status: 'ACCEPTED',
        settledAt: '2026-03-15T09:00:00Z',
        ...overrides,
      };
      return sql`insert into ${table('document_sends')}
          (id, tenant_id, business_id, request_id, document_type, document_id, link_id,
           channel, recipient, status, settled_at)
        values (${id(0x2201)}, ${SHOP.tenantId}, ${SHOP.businessId}, ${row.requestId},
                'sales.invoice', 'doc-1', ${id(0x1101)}, ${row.channel}, ${row.recipient},
                ${row.status}, ${row.settledAt})`;
    };

    it.each([
      [
        'a channel that does not exist',
        { channel: 'sms' },
        'document_sends_channel',
      ],
      [
        'a status that does not exist',
        { status: 'SENT' },
        'document_sends_status',
      ],
      [
        'a pending sending with a settled time',
        { status: 'PENDING' },
        'document_sends_settled',
      ],
      [
        'an accepted sending with no settled time',
        { settledAt: null },
        'document_sends_settled',
      ],
      [
        'a full phone number',
        { recipient: '+237677000001' },
        'document_sends_recipient',
      ],
      [
        'a full email address',
        { recipient: 'client@example.com' },
        'document_sends_recipient',
      ],
      ['no request id', { requestId: '' }, 'document_sends_request'],
    ])(
      'refuses %s, whatever code writes it',
      async (_what, overrides, constraint) => {
        expect(
          await errorOf(() => inBusiness(SHOP, send(overrides))),
        ).toContain(constraint);
      },
    );

    it('accepts a sending with no address: the merchant chose it in their own app', async () => {
      await inBusiness(
        SHOP,
        send({ channel: 'own_whatsapp', recipient: null, status: 'PREPARED' }),
      );
    });
  });

  describe('PgShareRepository and PgSharePointers conformance', () => {
    for (const testCase of [
      ...shareRepositoryConformance,
      ...sharePointerConformance,
    ]) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  it('makes link tokens of 256 random bits, and stores their SHA-256', () => {
    const tokens = createNodeShareTokens();
    const made = new Set(Array.from({ length: 50 }, () => tokens.generate()));
    expect(made.size).toBe(50);
    for (const token of made) expect(token).toMatch(/^hkd_[A-Za-z0-9_-]{43}$/);
    // The standard SHA-256 test vector for "abc".
    expect(tokens.hash('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(tokens.hash('hkd_x')).not.toBe(tokens.hash('hkd_y'));
  });

  it('shares a document, opens the link from no business, and stops it once revoked', async () => {
    const source = createFakeDocumentSource();
    const sharing = createSharing({
      ...storage,
      tokens: createNodeShareTokens(),
      source,
      layouts: createLayouts({
        ...storage,
        profiles: createFixedLayoutProfiles(),
        gate: createFakeDocumentsGate(),
      }),
      clock: createFixedClock(),
      newId: createUuidV7Generator(),
      publicBaseUrl: 'https://app.example',
    });
    source.set('sales.invoice', 'doc-1', {
      content: {
        documentType: 'sales.invoice',
        status: 'ISSUED',
        number: 'INV-000007',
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
      },
      locale: 'en',
      logoSrc: null,
    });
    const shared = await sharing.shareDocument({
      scope: SHOP,
      actorUserId: null,
      documentType: 'sales.invoice',
      documentId: 'doc-1',
    });
    const token = shared.url.slice(shared.url.lastIndexOf('/') + 1);
    expect(await sharing.openShared({ token })).toContain('INV-000007');
    // The directory holds the hash, never the token.
    const stored = await schema.admin.query(
      `select token_hash from ${schema.name}.document_share_tokens`,
    );
    expect(stored.rows).toEqual([
      { token_hash: createNodeShareTokens().hash(token) },
    ]);
    await sharing.revokeShare({
      scope: SHOP,
      actorUserId: null,
      linkId: shared.link.id,
    });
    expect(await errorOf(() => sharing.openShared({ token }))).toBe(
      'DOCUMENTS_SHARE_NOT_FOUND',
    );
    expect(
      await sharing.listShares({
        scope: SHOP,
        documentType: 'sales.invoice',
        documentId: 'doc-1',
      }),
    ).toMatchObject([{ opens: 1, revokedAt: '2026-03-15T09:00:00.000Z' }]);
  });

  describe('PgDocumentStyleRepository conformance', () => {
    for (const testCase of documentStyleConformance) {
      it(testCase.name, () => testCase.run(storage));
    }
  });

  it('runs the offline use cases to the same result as every other storage', async () => {
    expect(await runNumberingParityScenario(storage)).toEqual(
      NUMBERING_PARITY_TRANSCRIPT,
    );
  });

  it('runs the offline layout use cases to the same result as every other storage', async () => {
    expect(await runLayoutParityScenario(storage)).toEqual(
      LAYOUT_PARITY_TRANSCRIPT,
    );
  });

  it('numbers documents asked for at the same time one after another, with no gap and no repeat', async () => {
    const service = createNumbering({
      ...storage,
      profiles: createFixedNumberingProfiles(),
      gate: createFakeDocumentsGate(),
      newId: createUuidV7Generator(),
    });
    const assign = (n: number) =>
      service.assignNumber({
        scope: SHOP,
        documentType: 'sales.invoice',
        documentId: `doc-${n}`,
        date: '2026-03-15',
        branchId: null,
      });
    // The first makes the series; the rest queue on its counter.
    const first = await assign(0);
    const rest = await Promise.all(
      Array.from({ length: 19 }, (_, n) => assign(n + 1)),
    );
    expect([first, ...rest].map((each) => each.number).sort()).toEqual(
      Array.from(
        { length: 20 },
        (_, n) => `INV-${String(n + 1).padStart(6, '0')}`,
      ),
    );
  });

  describe('the style table', () => {
    const style = (overrides: Partial<Record<string, string | null>> = {}) => {
      const row = {
        accentColour: '#1F6FEB',
        receiptPaper: '80mm',
        footer: null,
        logoFileId: null,
        ...overrides,
      };
      return sql`insert into ${table('document_styles')}
          (id, tenant_id, business_id, accent_colour, logo_file_id, footer, receipt_paper)
        values (${id(0x5e1)}, ${SHOP.tenantId}, ${SHOP.businessId}, ${row.accentColour},
                ${row.logoFileId}, ${row.footer}, ${row.receiptPaper})`;
    };

    it.each([
      [
        'a colour that is not #RRGGBB',
        { accentColour: 'red' },
        'document_styles_colour',
      ],
      [
        'a colour in small letters',
        { accentColour: '#1f6feb' },
        'document_styles_colour',
      ],
      ['a paper no till uses', { receiptPaper: 'a4' }, 'document_styles_paper'],
      ['an empty footer', { footer: '' }, 'document_styles_texts'],
      [
        'a footer too long',
        { footer: 'x'.repeat(501) },
        'document_styles_texts',
      ],
    ])(
      'refuses %s, whatever code writes it',
      async (_what, overrides, constraint) => {
        expect(
          await errorOf(() => inBusiness(SHOP, style(overrides))),
        ).toContain(constraint);
      },
    );

    it('keeps one style per business', async () => {
      await inBusiness(SHOP, style());
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            sql`insert into ${table('document_styles')}
                (id, tenant_id, business_id, accent_colour, receipt_paper)
              values (${id(0x5e2)}, ${SHOP.tenantId}, ${SHOP.businessId}, '#000000', '80mm')`,
          ),
        ),
      ).toContain('document_styles_business_uq');
    });
  });

  describe('the tables', () => {
    it('are behind the tenancy rules, all but the token directory', async () => {
      const { documentShareTokens, ...scoped } = schema.tables;
      expect(findTenantSchemaViolations(tablesOf(scoped))).toEqual([]);
      const inDatabase = await withSystemTransaction(database, () =>
        findTenantCatalogViolations(requireSystemTransaction(), schema.name, {
          exempt: DOCUMENTS_GLOBAL_TABLES.map(
            (name) => `${schema.name}.${name}`,
          ),
        }),
      );
      expect(inDatabase).toEqual([]);
      // The directory is outside them on purpose, and is the only one.
      expect(DOCUMENTS_GLOBAL_TABLES).toEqual(['document_share_tokens']);
      expect(
        new Set(
          findTenantSchemaViolations(tablesOf({ documentShareTokens })).map(
            (violation) => violation.table,
          ),
        ),
      ).toEqual(new Set([`${schema.name}.document_share_tokens`]));
    });

    it('show a business its own numbering and no other’s, even to raw SQL', async () => {
      await inBusiness(
        SHOP,
        insertSeries(SHOP, id(0x5001)),
        insertNumber(id(0xd1)),
      );
      const scopedTables = TABLES.filter(
        (name) =>
          !(DOCUMENTS_GLOBAL_TABLES as readonly string[]).includes(name),
      );
      for (const name of scopedTables) {
        expect([
          name,
          await inBusiness(DEPOT, sql`select id from ${table(name)}`),
        ]).toEqual([name, []]);
      }
      expect(
        await inBusiness(
          DEPOT,
          sql`update ${table('document_numbers')} set status = 'CANCELLED', cancel_reason = 'x' returning id`,
        ),
      ).toEqual([]);
    });

    it('refuse a series written for another business', async () => {
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            insertSeries(SHOP, id(0x5001), { businessId: DEPOT.businessId }),
          ),
        ),
      ).toMatch(/row-level security/);
    });

    it.each([
      [
        'a format with no sequence',
        { format: 'INV-{YYYY}' },
        'document_series_format',
      ],
      [
        'a restart that does not exist',
        { resets: 'daily' },
        'document_series_resets',
      ],
      [
        'a type that is not dotted words',
        { documentType: 'Invoice' },
        'document_series_type',
      ],
    ])(
      'refuse a series with %s, whatever code writes it',
      async (_what, overrides, constraint) => {
        expect(
          await errorOf(() =>
            inBusiness(SHOP, insertSeries(SHOP, id(0x5001), overrides)),
          ),
        ).toContain(constraint);
      },
    );

    it('refuse a second business-wide or branch series of a type', async () => {
      const branch = id(0xbb01);
      await inBusiness(
        SHOP,
        insertSeries(SHOP, id(0x5001)),
        insertSeries(SHOP, id(0x5002), {
          branchId: branch,
          format: 'INV-{BR}-{###}',
        }),
      );
      expect(
        await errorOf(() => inBusiness(SHOP, insertSeries(SHOP, id(0x5003)))),
      ).toContain('document_series_business_type_uq');
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            insertSeries(SHOP, id(0x5004), { branchId: branch }),
          ),
        ),
      ).toContain('document_series_branch_type_uq');
    });

    it('keep a number given once, used or cancelled with why, of a series that exists', async () => {
      await inBusiness(
        SHOP,
        insertSeries(SHOP, id(0x5001)),
        insertNumber(id(0xd1)),
      );
      for (const [overrides, constraint] of [
        [{ documentId: 'doc-2', sequence: 2 }, 'document_numbers_number_uq'],
        [{ number: 'INV-000002', sequence: 2 }, 'document_numbers_document_uq'],
        [
          { documentId: 'doc-2', number: 'INV-000002' },
          'document_numbers_sequence_uq',
        ],
        [
          {
            documentId: 'doc-2',
            number: 'X',
            sequence: 2,
            status: 'CANCELLED',
          },
          'document_numbers_status',
        ],
        [
          {
            documentId: 'doc-2',
            number: 'X',
            sequence: 2,
            cancelReason: 'why',
          },
          'document_numbers_status',
        ],
        [
          { documentId: 'doc-2', number: 'X', sequence: 0 },
          'document_numbers_sequence',
        ],
        [
          { documentId: '', number: 'X', sequence: 2 },
          'document_numbers_document',
        ],
      ] as const) {
        expect(
          await errorOf(() =>
            inBusiness(SHOP, insertNumber(id(0xd2), overrides)),
          ),
        ).toContain(constraint);
      }
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            sql`insert into ${table('document_numbers')}
                (id, tenant_id, business_id, document_type, document_id, number, series_id,
                 period, sequence, document_date, status)
              values (${id(0xd3)}, ${SHOP.tenantId}, ${SHOP.businessId}, 'sales.invoice',
                      'doc-3', 'INV-9', ${id(0x5999)}, '', 9, '2026-03-15', 'ASSIGNED')`,
          ),
        ),
      ).toContain('document_numbers_series_fk');
    });

    it('refuse a device code not like D01, and a block that runs backwards', async () => {
      const device = (rowId: string, code: string) =>
        sql`insert into ${table('document_devices')} (id, tenant_id, business_id, device_key, code)
          values (${rowId}, ${SHOP.tenantId}, ${SHOP.businessId}, ${`key-${code}`}, ${code})`;
      expect(
        await errorOf(() => inBusiness(SHOP, device(id(0xe1), 'T1'))),
      ).toContain('document_devices_code');
      await inBusiness(SHOP, device(id(0xe2), 'D01'));
      expect(
        await errorOf(() =>
          inBusiness(
            SHOP,
            sql`insert into ${table('document_leases')}
                (id, tenant_id, business_id, lease_key, device_id, document_type, from_sequence, to_sequence)
              values (${id(0x1e1)}, ${SHOP.tenantId}, ${SHOP.businessId}, 'lease-1', ${id(0xe2)},
                      'sales.receipt', 10, 9)`,
          ),
        ),
      ).toContain('document_leases_block');
    });
  });
});
