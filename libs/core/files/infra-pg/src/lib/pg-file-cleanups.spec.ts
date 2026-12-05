import {
  InMemoryFileStorage,
  createFileCleanup,
  createFileService,
  createInsecureTestHasher,
  fileCleanupsConformance,
  streamOf,
  type FileCleanupsSubject,
} from '@hk/core/files/application';
import { objectKeyFor, type FileScope } from '@hk/core/files/domain';
import {
  createDatabase,
  findTenantCatalogViolations,
  findTenantSchemaViolations,
  withSystemTransaction,
  type Database,
} from '@hk/platform/db';
import { sequentialIds } from '@hk/platform/test-kit';
import {
  createTestSchema,
  postgresTestUrl,
  type TestSchema,
} from '@hk/platform/testing';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { PgFileCleanups } from './pg-file-cleanups';
import { PgFileRecords, createPgUnitOfWork } from './pg-file-records';
import {
  FILES_GLOBAL_TABLES,
  fileCleanupsTable,
  filesTable,
  type FileCleanupsTable,
  type FilesTable,
} from './schema';

/**
 * The clean-up notes on a real PostgreSQL (ADR 0074): HK_TEST_DATABASE_URL,
 * or `pnpm infra:up` locally. CI always has one.
 */
const adminUrl = postgresTestUrl();
const describeWithPostgres = adminUrl ? describe : describe.skip;

const scopeA: FileScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000a',
  businessId: '018f0000-0000-7000-8000-00000000000b',
};
const scopeB: FileScope = {
  tenantId: scopeA.tenantId,
  businessId: '018f0000-0000-7000-8000-00000000000c',
};

const fileId = (n: number): string =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const messageOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error.code;
    const cause = (error as { cause?: { message?: string } }).cause;
    return cause?.message ?? (error as Error).message;
  }
  return 'nothing was thrown';
};

const pdf = (): Uint8Array => {
  const bytes = new Uint8Array(500).fill(0x20);
  bytes.set(Array.from('%PDF-1.7\n', (char) => char.charCodeAt(0)));
  return bytes;
};

describeWithPostgres('PgFileCleanups', () => {
  let schema: TestSchema<{
    files: FilesTable;
    fileCleanups: FileCleanupsTable;
  }>;
  let database: Database;
  let cleanups: PgFileCleanups;
  let records: PgFileRecords;
  let within: FileCleanupsSubject['within'];

  const notes = async (): Promise<Record<string, unknown>[]> =>
    (
      await schema.admin.query(
        `select file_id, business_id, reason, due_at, attempts from ${schema.name}.file_cleanups order by file_id`,
      )
    ).rows;

  beforeAll(async () => {
    schema = await createTestSchema({
      adminUrl: adminUrl as string,
      prefix: 'filecleanups',
      define: (pgSchema) => ({
        files: filesTable(pgSchema),
        fileCleanups: fileCleanupsTable(pgSchema),
      }),
    });
    database = createDatabase({
      url: schema.appUrl,
      name: 'file-cleanups-spec',
    });
    cleanups = new PgFileCleanups(schema.tables.fileCleanups, database);
    records = new PgFileRecords(schema.tables.files);
    const unitOfWork = createPgUnitOfWork(database);
    within = (scope, action) => unitOfWork.run(scope, action);
  });

  afterAll(async () => {
    await database?.close();
    await schema?.drop();
  });

  beforeEach(async () => {
    await schema.truncate('file_cleanups', 'files');
  });

  describe('conformance', () => {
    for (const testCase of fileCleanupsConformance) {
      it(testCase.name, () =>
        testCase.run({ cleanups, scopeA, scopeB, within }),
      );
    }
  });

  describe('the table', () => {
    it('is the one files table outside the tenancy rules, and files is not', async () => {
      expect(FILES_GLOBAL_TABLES).toEqual(['file_cleanups']);
      expect(findTenantSchemaViolations([schema.tables.files])).toEqual([]);
      const violations = await withSystemTransaction(database, (transaction) =>
        findTenantCatalogViolations(transaction, schema.name, {
          exempt: FILES_GLOBAL_TABLES.map((name) => `${schema.name}.${name}`),
        }),
      );
      expect(violations).toEqual([]);
    });

    it.each([
      [
        'a reason that does not exist',
        `reason = 'archive'`,
        'file_cleanups_reason',
      ],
      [
        'a negative count of failures',
        `attempts = -1`,
        'file_cleanups_attempts',
      ],
    ])('refuses %s', async (_name, change, constraint) => {
      await within(scopeA, () =>
        cleanups.schedule(scopeA, {
          fileId: fileId(1),
          reason: 'upload',
          dueAt: '2026-12-05T12:00:00.000Z',
        }),
      );
      const message = await messageOf(() =>
        schema.admin.query(`update ${schema.name}.file_cleanups set ${change}`),
      );
      expect(message).toMatch(constraint);
    });
  });

  describe('with the record it goes with', () => {
    it('is written in the same transaction, or not at all', async () => {
      await expect(
        within(scopeA, async () => {
          await records.create(scopeA, {
            id: fileId(1),
            purpose: 'attachment',
            name: 'a.pdf',
            contentType: 'application/pdf',
            objectKey: objectKeyFor(scopeA, fileId(1)),
            createdAt: '2026-12-05T12:00:00.000Z',
            createdBy: null,
          });
          await cleanups.schedule(scopeA, {
            fileId: fileId(1),
            reason: 'upload',
            dueAt: '2026-12-06T12:00:00.000Z',
          });
          throw new Error('something failed');
        }),
      ).rejects.toThrow('something failed');

      expect(await notes()).toEqual([]);
      const files = await schema.admin.query(
        `select id from ${schema.name}.files`,
      );
      expect(files.rows).toEqual([]);
    });

    it('refuses a scope that is not the business the work runs for', async () => {
      const actions: (() => Promise<unknown>)[] = [
        () =>
          cleanups.schedule(scopeA, {
            fileId: fileId(1),
            reason: 'upload',
            dueAt: '2026-12-05T12:00:00.000Z',
          }),
        () => cleanups.cancel(scopeA, fileId(1)),
      ];
      for (const action of actions) {
        // Running as business B, naming business A.
        expect(await messageOf(() => within(scopeB, action))).toBe(
          'FILE_SCOPE_MISMATCH',
        );
      }
    });

    it('never moves one business’s note to another, even for the same file id', async () => {
      await within(scopeA, () =>
        cleanups.schedule(scopeA, {
          fileId: fileId(1),
          reason: 'upload',
          dueAt: '2026-12-06T12:00:00.000Z',
        }),
      );

      await within(scopeB, () =>
        cleanups.schedule(scopeB, {
          fileId: fileId(1),
          reason: 'removal',
          dueAt: '2026-12-05T12:00:00.000Z',
        }),
      );

      expect(await notes()).toEqual([
        expect.objectContaining({
          business_id: scopeA.businessId,
          reason: 'upload',
        }),
      ]);
    });

    it('cannot be scheduled without a tenant transaction', async () => {
      expect(
        await messageOf(() =>
          cleanups.schedule(scopeA, {
            fileId: fileId(1),
            reason: 'upload',
            dueAt: '2026-12-05T12:00:00.000Z',
          }),
        ),
      ).not.toBe('nothing was thrown');
    });
  });

  describe('taking notes', () => {
    const scheduleMany = async (count: number): Promise<void> => {
      for (let n = 1; n <= count; n += 1) {
        await within(scopeA, () =>
          cleanups.schedule(scopeA, {
            fileId: fileId(n),
            reason: 'removal',
            dueAt: new Date(Date.UTC(2026, 11, 5, 12, n)).toISOString(),
          }),
        );
      }
    };

    it('skips a note another transaction holds, without waiting for it', async () => {
      await scheduleMany(2);
      const other = new Client({ connectionString: adminUrl as string });
      await other.connect();
      try {
        await other.query('begin');
        await other.query(
          `select file_id from ${schema.name}.file_cleanups where file_id = $1 for update`,
          [fileId(1)],
        );

        const started = Date.now();
        const taken = await cleanups.claimDue(
          '2026-12-06T00:00:00.000Z',
          10,
          '2026-12-06T00:10:00.000Z',
        );

        expect(Date.now() - started).toBeLessThan(2_000);
        expect(taken.map((note) => note.fileId)).toEqual([fileId(2)]);
      } finally {
        await other.query('rollback');
        await other.end();
      }
    });

    it('gives two workers taking at once different notes', async () => {
      await scheduleMany(20);
      const take = () =>
        cleanups.claimDue(
          '2026-12-06T00:00:00.000Z',
          10,
          '2026-12-06T00:10:00.000Z',
        );

      const [first, second] = await Promise.all([take(), take()]);

      const ids = [...first, ...second].map((note) => note.fileId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(20);
    });
  });

  describe('core’s worker clearing up, through the business’s own records', () => {
    it('removes an upload that never ended and the bytes of a removal, and leaves a stored file alone', async () => {
      const storage = new InMemoryFileStorage();
      const unitOfWork = createPgUnitOfWork(database);
      const clock = new FixedClock('2026-12-05T09:00:00.000Z');
      const service = createFileService({
        storage,
        records,
        cleanups,
        unitOfWork,
        createHasher: createInsecureTestHasher,
        clock,
        newId: sequentialIds(50),
      });
      const upload = (scope: FileScope) =>
        service.upload(scope, {
          purpose: 'attachment',
          name: 'invoice.pdf',
          declaredType: 'application/pdf',
          body: streamOf(pdf()),
        });

      // A stored file in A, one removed whose bytes stayed in B, and an
      // upload in A that never ended.
      const kept = await upload(scopeA);
      const removed = await upload(scopeB);
      await within(scopeB, async () => {
        await records.markDeleted(scopeB, removed.id);
        await cleanups.schedule(scopeB, {
          fileId: removed.id,
          reason: 'removal',
          dueAt: '2026-12-05T10:00:00.000Z',
        });
      });
      const abandonedId = fileId(99);
      await within(scopeA, async () => {
        await records.create(scopeA, {
          id: abandonedId,
          purpose: 'attachment',
          name: 'scan.pdf',
          contentType: 'application/pdf',
          objectKey: objectKeyFor(scopeA, abandonedId),
          createdAt: '2026-12-05T09:00:00.000Z',
          createdBy: null,
        });
        await cleanups.schedule(scopeA, {
          fileId: abandonedId,
          reason: 'upload',
          dueAt: '2026-12-06T09:00:00.000Z',
        });
      });
      await storage.put(objectKeyFor(scopeA, abandonedId), streamOf(pdf()), {
        contentType: 'application/pdf',
      });

      clock.set('2026-12-06T09:00:00.000Z');
      const job = createFileCleanup({
        storage,
        records,
        cleanups,
        unitOfWork,
        clock,
      });

      expect(await job.purge()).toBe(2);

      expect(storage.keys()).toEqual([kept.objectKey]);
      expect(await notes()).toEqual([]);
      const rows = await schema.admin.query(
        `select id, status from ${schema.name}.files order by id`,
      );
      expect(rows.rows).toEqual(
        [
          { id: kept.id, status: 'stored' },
          { id: removed.id, status: 'deleted' },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      );
    });

    it('reads no business’s files without opening that business', async () => {
      await within(scopeA, () =>
        cleanups.schedule(scopeA, {
          fileId: fileId(1),
          reason: 'removal',
          dueAt: '2026-12-05T09:00:00.000Z',
        }),
      );
      // The notes are seen from no business at all; the files are not.
      const seen = await withSystemTransaction(database, (transaction) =>
        transaction.execute(
          sql`select file_id from ${sql.raw(`${schema.name}.file_cleanups`)}`,
        ),
      );
      expect(seen.rows).toHaveLength(1);
      await within(scopeA, () =>
        records.create(scopeA, {
          id: fileId(1),
          purpose: 'attachment',
          name: 'a.pdf',
          contentType: 'application/pdf',
          objectKey: objectKeyFor(scopeA, fileId(1)),
          createdAt: '2026-12-05T09:00:00.000Z',
          createdBy: null,
        }),
      );
      const files = await withSystemTransaction(database, (transaction) =>
        transaction.execute(
          sql`select id from ${sql.raw(`${schema.name}.files`)}`,
        ),
      );
      expect(files.rows).toEqual([]);
    });
  });
});
