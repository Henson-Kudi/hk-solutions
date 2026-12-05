import { objectKeyFor, type FileScope } from '@hk/core/files/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { FILE_CLEANUP_INCOMPLETE, createFileCleanup } from './file-cleanup';
import { createFileService, type FileService } from './file-service';
import {
  InMemoryFileCleanups,
  InMemoryFileRecords,
  InMemoryFileStorage,
  createInsecureTestHasher,
  inlineUnitOfWork,
} from './in-memory';
import type { FileStorage } from './ports';
import { streamOf } from './streams';

const scopeA: FileScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000a',
  businessId: '018f0000-0000-7000-8000-00000000000b',
};
const scopeB: FileScope = {
  tenantId: scopeA.tenantId,
  businessId: '018f0000-0000-7000-8000-00000000000c',
};

const START = '2026-12-05T09:00:00.000Z';
const HOUR = 60 * 60 * 1000;

const pdf = (): Uint8Array => {
  const bytes = new Uint8Array(500).fill(0x20);
  bytes.set(Array.from('%PDF-1.7\n', (char) => char.charCodeAt(0)));
  return bytes;
};

describe('clearing up after files (ADR 0074)', () => {
  let storage: InMemoryFileStorage;
  let records: InMemoryFileRecords;
  let cleanups: InMemoryFileCleanups;
  let clock: FixedClock;
  let files: FileService;
  let ids: () => string;

  const job = (overrides: { storage?: FileStorage; batchSize?: number } = {}) =>
    createFileCleanup({
      storage: overrides.storage ?? storage,
      records,
      cleanups,
      unitOfWork: inlineUnitOfWork,
      clock,
      ...(overrides.batchSize === undefined
        ? {}
        : { batchSize: overrides.batchSize }),
    });

  const later = (ms: number): void => {
    clock.set(new Date(clock.now().getTime() + ms));
  };

  /** A pending record with its note, and bytes or not, as a crash leaves it. */
  const abandoned = async (
    scope: FileScope,
    withBytes: boolean,
  ): Promise<string> => {
    const id = ids();
    await records.create(scope, {
      id,
      purpose: 'attachment',
      name: 'scan.pdf',
      contentType: 'application/pdf',
      objectKey: objectKeyFor(scope, id),
      createdAt: clock.now().toISOString(),
      createdBy: null,
    });
    await cleanups.schedule(scope, {
      fileId: id,
      reason: 'upload',
      dueAt: new Date(clock.now().getTime() + 24 * HOUR).toISOString(),
    });
    if (withBytes) {
      await storage.put(objectKeyFor(scope, id), streamOf(pdf()), {
        contentType: 'application/pdf',
      });
    }
    return id;
  };

  beforeEach(() => {
    storage = new InMemoryFileStorage();
    records = new InMemoryFileRecords();
    cleanups = new InMemoryFileCleanups();
    clock = new FixedClock(START);
    ids = sequentialIds(40);
    files = createFileService({
      storage,
      records,
      cleanups,
      unitOfWork: inlineUnitOfWork,
      createHasher: createInsecureTestHasher,
      clock,
      newId: sequentialIds(7),
    });
  });

  it('is named, and takes 100 at a time', () => {
    expect(job()).toMatchObject({ name: 'orphaned files', batchSize: 100 });
  });

  describe('an upload that never ended', () => {
    it('is left alone for a day', async () => {
      await abandoned(scopeA, true);
      later(24 * HOUR - 1);

      expect(await job().purge()).toBe(0);
      expect(records.all()).toHaveLength(1);
      expect(storage.keys()).toHaveLength(1);
    });

    it('then loses its record and its bytes, and its note', async () => {
      await abandoned(scopeA, true);
      await abandoned(scopeB, false);
      later(24 * HOUR);

      expect(await job().purge()).toBe(2);

      expect(records.all()).toEqual([]);
      expect(storage.keys()).toEqual([]);
      expect(cleanups.all()).toEqual([]);
    });

    it('that did end is never touched: its note is dropped', async () => {
      const id = await abandoned(scopeA, true);
      // Stored, but the note was left, as if dropping it had failed.
      await records.markStored(scopeA, id, {
        size: 500,
        sha256: 'ab'.repeat(32),
      });
      later(24 * HOUR);

      expect(await job().purge()).toBe(1);

      expect((await records.find(scopeA, id))?.status).toBe('stored');
      expect(storage.keys()).toEqual([objectKeyFor(scopeA, id)]);
      expect(cleanups.all()).toEqual([]);
    });

    it('loses its record before its bytes, and keeps the note until the bytes are gone', async () => {
      await abandoned(scopeA, true);
      later(24 * HOUR);
      const down: FileStorage = {
        put: (key, body, options) => storage.put(key, body, options),
        get: (key) => storage.get(key),
        exists: (key) => storage.exists(key),
        delete: async () => {
          throw new Error('storage is down');
        },
      };

      const failure = await job({ storage: down })
        .purge()
        .catch((error: unknown) => error);

      expect(isDomainError(failure) && failure.code).toBe(
        FILE_CLEANUP_INCOMPLETE,
      );
      expect(isDomainError(failure) && failure.details).toEqual({
        failed: 1,
        taken: 1,
      });
      // An upload that still ended now would find no record, and fail.
      expect(records.all()).toEqual([]);
      expect(storage.keys()).toHaveLength(1);
      expect(cleanups.all()).toEqual([
        expect.objectContaining({
          reason: 'removal',
          attempts: 1,
          dueAt: new Date(clock.now().getTime() + HOUR).toISOString(),
        }),
      ]);

      // An hour on, with the store back.
      later(HOUR);
      expect(await job().purge()).toBe(1);
      expect(storage.keys()).toEqual([]);
      expect(cleanups.all()).toEqual([]);
    });

    it('that ends after it was given up fails, and its bytes are noted again and removed', async () => {
      // The bytes are written only once the worker has given the upload up.
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slow: FileStorage = {
        put: async (key, body, options) => {
          await released;
          return storage.put(key, body, options);
        },
        get: (key) => storage.get(key),
        exists: (key) => storage.exists(key),
        delete: (key) => storage.delete(key),
      };
      const uploading = createFileService({
        storage: slow,
        records,
        cleanups,
        unitOfWork: inlineUnitOfWork,
        createHasher: createInsecureTestHasher,
        clock,
        newId: sequentialIds(80),
      })
        .upload(scopeA, {
          purpose: 'attachment',
          name: 'invoice.pdf',
          declaredType: 'application/pdf',
          body: streamOf(pdf()),
        })
        .catch((error: unknown) => error);
      // Let the upload write its record and its note.
      await new Promise((resolve) => setImmediate(resolve));
      later(24 * HOUR);
      expect(await job().purge()).toBe(1);
      expect(records.all()).toEqual([]);
      expect(cleanups.all()).toEqual([]);

      release();
      const failure = await uploading;

      expect(isDomainError(failure) && failure.code).toBe('FILE_NOT_FOUND');
      expect(storage.keys()).toHaveLength(1);
      expect(cleanups.all()).toEqual([
        expect.objectContaining({
          reason: 'removal',
          dueAt: clock.now().toISOString(),
        }),
      ]);
      expect(await job().purge()).toBe(1);
      expect(storage.keys()).toEqual([]);
      expect(cleanups.all()).toEqual([]);
    });
  });

  describe('a removal whose bytes stayed', () => {
    it('loses its bytes an hour after, keeps its record, marked deleted, and loses its note', async () => {
      const uploaded = await files.upload(scopeA, {
        purpose: 'attachment',
        name: 'invoice.pdf',
        declaredType: 'application/pdf',
        body: streamOf(pdf()),
      });
      const down: FileStorage = {
        put: (key, body, options) => storage.put(key, body, options),
        get: (key) => storage.get(key),
        exists: (key) => storage.exists(key),
        delete: async () => {
          throw new Error('storage is down');
        },
      };
      await expect(
        createFileService({
          storage: down,
          records,
          cleanups,
          unitOfWork: inlineUnitOfWork,
          createHasher: createInsecureTestHasher,
          clock,
          newId: sequentialIds(70),
        }).remove(scopeA, uploaded.id),
      ).rejects.toThrow('storage is down');

      later(HOUR - 1);
      expect(await job().purge()).toBe(0);
      later(1);
      expect(await job().purge()).toBe(1);

      expect(storage.keys()).toEqual([]);
      expect((await records.find(scopeA, uploaded.id))?.status).toBe('deleted');
      expect(cleanups.all()).toEqual([]);
    });

    it('never removes the bytes of a stored file, whatever its note says', async () => {
      const uploaded = await files.upload(scopeA, {
        purpose: 'attachment',
        name: 'invoice.pdf',
        declaredType: 'application/pdf',
        body: streamOf(pdf()),
      });
      await cleanups.schedule(scopeA, {
        fileId: uploaded.id,
        reason: 'removal',
        dueAt: START,
      });

      expect(await job().purge()).toBe(1);

      expect(storage.keys()).toEqual([uploaded.objectKey]);
      expect(cleanups.all()).toEqual([]);
    });

    it('sends a pending file it finds back to waiting as an upload', async () => {
      const id = await abandoned(scopeA, true);
      await cleanups.schedule(scopeA, {
        fileId: id,
        reason: 'removal',
        dueAt: START,
      });

      expect(await job().purge()).toBe(1);

      expect((await records.find(scopeA, id))?.status).toBe('pending');
      expect(storage.keys()).toHaveLength(1);
      expect(cleanups.all()).toEqual([
        expect.objectContaining({
          reason: 'upload',
          dueAt: '2026-12-06T09:00:00.000Z',
        }),
      ]);
    });
  });

  describe('every call', () => {
    it('takes one batch, oldest first, and settles the rest after one that failed', async () => {
      const first = await abandoned(scopeA, true);
      later(1000);
      await abandoned(scopeA, true);
      later(1000);
      const third = await abandoned(scopeA, true);
      later(24 * HOUR);
      const failOn = objectKeyFor(scopeA, first);
      const flaky: FileStorage = {
        put: (key, body, options) => storage.put(key, body, options),
        get: (key) => storage.get(key),
        exists: (key) => storage.exists(key),
        delete: async (key) => {
          if (key === failOn) throw new Error('storage is down');
          return storage.delete(key);
        },
      };

      await expect(
        job({ storage: flaky, batchSize: 2 }).purge(),
      ).rejects.toMatchObject({
        code: FILE_CLEANUP_INCOMPLETE,
      });

      // The oldest two were taken; the second was settled despite the first.
      expect(storage.keys()).toEqual(
        [objectKeyFor(scopeA, first), objectKeyFor(scopeA, third)].sort(),
      );
      expect(await job({ batchSize: 2 }).purge()).toBe(1);
      expect(storage.keys()).toEqual([objectKeyFor(scopeA, first)]);
    });

    it.each([
      ['an upload that never ended', 'upload'],
      ['bytes left by a removal', 'removal'],
    ] as const)(
      'takes a note only once while it is being settled: %s',
      async (_name, reason) => {
        const id = await abandoned(scopeA, true);
        if (reason === 'removal') {
          // No record, only bytes and a note: nothing re-writes the note
          // while it is settled, so only the lease keeps others away.
          await records.discardPending(scopeA, id);
          await cleanups.schedule(scopeA, { fileId: id, reason, dueAt: START });
        }
        later(24 * HOUR);
        let inside = 0;
        const slow: FileStorage = {
          put: (key, body, options) => storage.put(key, body, options),
          get: (key) => storage.get(key),
          exists: (key) => storage.exists(key),
          delete: async (key) => {
            inside += 1;
            // A second worker comes by meanwhile.
            expect(await job().purge()).toBe(0);
            return storage.delete(key);
          },
        };

        expect(await job({ storage: slow }).purge()).toBe(1);
        expect(inside).toBe(1);
      },
    );
  });
});
