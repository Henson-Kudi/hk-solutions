import {
  CreateBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { headVaultConformance } from '@hk/core/audit/application';
import {
  AUDIT_CHECK_ERRORS,
  type AuditScope,
  type SavedHead,
} from '@hk/core/audit/domain';
import {
  acquireObjectStore,
  objectStoreAvailable,
  type StartedObjectStore,
} from '@hk/platform/testing';
import { isDomainError } from '@hk/platform/universal';
import { S3HeadVault, lockedUntil } from './s3-head-vault';

/**
 * These need an S3-compatible server: the one at HK_TEST_S3_ENDPOINT
 * (`pnpm infra:up` locally), or a container when HK_TEST_CONTAINERS=1. CI
 * starts a container.
 *
 * S3Mock keeps a bucket's Object Lock setting but does not enforce a lock:
 * it lets a locked version be deleted. So these tests check what the vault
 * asks S3 for (compliance mode, ten years); that Amazon S3 then keeps it is
 * Amazon's promise, not something a test here can show.
 */
const describeWithObjectStore = objectStoreAvailable()
  ? describe
  : describe.skip;

const scopeA: AuditScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000a',
  businessId: '018f0000-0000-7000-8000-00000000000b',
};
const headA = (sequence: number, hash = 'ab'.repeat(32)): SavedHead => ({
  scope: scopeA,
  sequence,
  hash,
  savedAt: '2026-12-06T02:00:00.000Z',
});

const codeOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => 'nothing was thrown',
    (error: unknown) =>
      isDomainError(error) ? error.code : (error as Error).message,
  );

describe('lockedUntil', () => {
  it('is the same day and time, years later', () => {
    expect(lockedUntil('2026-12-06T02:00:00.000Z', 10).toISOString()).toBe(
      '2036-12-06T02:00:00.000Z',
    );
  });

  it('refuses a savedAt that is not a date', () => {
    expect(() => lockedUntil('soon', 10)).toThrow(/not a date/);
  });
});

describe('S3HeadVault options', () => {
  it('refuses an empty bucket name', () => {
    const client = new S3Client({ region: 'us-east-1' });
    expect(() => new S3HeadVault({ client, bucket: ' ' })).toThrow(
      /bucket name is required/,
    );
    client.destroy();
  });
});

describe('S3HeadVault, asked whether it is write-once', () => {
  it('says no when the bucket answers with Object Lock not on', async () => {
    const client = {
      send: async () => ({ ObjectLockConfiguration: {} }),
    } as unknown as S3Client;
    const vault = new S3HeadVault({ client, bucket: 'heads' });

    expect(await codeOf(vault.assertWriteOnce())).toBe(
      AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE,
    );
  });
});

describe('test setup', () => {
  it('has an object store to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(objectStoreAvailable()).toBe(true);
    }
  });
});

describeWithObjectStore('S3HeadVault', () => {
  let store: StartedObjectStore;
  let client: S3Client;
  let count = 0;

  /** A new, empty bucket, with Object Lock on or not. */
  const bucket = async (locked: boolean): Promise<string> => {
    count += 1;
    const name = `audit-heads-${Date.now()}-${count}`;
    await client.send(
      new CreateBucketCommand({
        Bucket: name,
        ...(locked ? { ObjectLockEnabledForBucket: true } : {}),
      }),
    );
    return name;
  };

  const vaultIn = async (locked = true) =>
    new S3HeadVault({ client, bucket: await bucket(locked) });

  beforeAll(async () => {
    const acquired = await acquireObjectStore();
    if (!acquired) throw new Error('no object store available');
    store = acquired;
    client = new S3Client({
      endpoint: store.endpoint,
      region: store.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: store.accessKeyId,
        secretAccessKey: store.secretAccessKey,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }, 120_000);

  afterAll(async () => {
    client?.destroy();
    await store?.stop();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('conformance', () => {
    for (const testCase of headVaultConformance) {
      it(testCase.name, async () =>
        testCase.run({
          vault: await vaultIn(true),
          unlocked: await vaultIn(false),
        }),
      );
    }
  });

  it('locks each head in compliance mode for ten years, and never overwrites one', async () => {
    const vault = await vaultIn();
    const send = jest.spyOn(client, 'send');

    await vault.save(headA(7));

    const puts = send.mock.calls
      .map(([command]) => command)
      .filter((command) => command instanceof PutObjectCommand)
      .map((command) => (command as PutObjectCommand).input);
    expect(puts).toHaveLength(2);
    for (const input of puts) {
      expect(input).toMatchObject({
        ObjectLockMode: 'COMPLIANCE',
        ObjectLockRetainUntilDate: new Date('2036-12-06T02:00:00.000Z'),
        ChecksumAlgorithm: 'SHA256',
        IfNoneMatch: '*',
      });
    }
    expect(puts.map((input) => input.Key)).toEqual([
      `heads/${scopeA.tenantId}/${scopeA.businessId}/999999999999992`,
      `chains/${scopeA.tenantId}/${scopeA.businessId}`,
    ]);
  });

  it('refuses to save a different head where one is saved already', async () => {
    const vault = await vaultIn();
    await vault.save(headA(7));

    expect(await codeOf(vault.save(headA(7, 'cd'.repeat(32))))).toMatch(
      /different head is already saved/,
    );
    expect((await vault.latest(scopeA))?.hash).toBe('ab'.repeat(32));
  });

  it('finds the latest head among many, by its key alone', async () => {
    const vault = await vaultIn();
    for (const sequence of [1, 9, 10, 99, 100, 12_345]) {
      await vault.save(headA(sequence));
    }
    expect((await vault.latest(scopeA))?.sequence).toBe(12_345);
  });

  it('says the bucket is not write-once, rather than failing some other way', async () => {
    const vault = await vaultIn(false);
    expect(await codeOf(vault.assertWriteOnce())).toBe(
      AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE,
    );
  });

  it('treats a missing bucket as not write-once, and passes on any other error', async () => {
    const vault = new S3HeadVault({
      client,
      bucket: `audit-heads-missing-${Date.now()}`,
    });
    const code = await codeOf(vault.assertWriteOnce());
    // A bucket that does not exist is a 404 too, and is not write-once.
    expect(code).toBe(AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE);

    const unreachable = new S3Client({
      endpoint: 'http://127.0.0.1:9',
      region: 'us-east-1',
      forcePathStyle: true,
      maxAttempts: 1,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    });
    const broken = new S3HeadVault({
      client: unreachable,
      bucket: 'unreachable',
    });
    try {
      expect(await codeOf(broken.assertWriteOnce())).not.toBe(
        AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE,
      );
    } finally {
      unreachable.destroy();
    }
  });

  it('refuses a chain whose ids are not uuids, so no key can be forged', async () => {
    const vault = await vaultIn();
    expect(
      await codeOf(
        vault.latest({ tenantId: scopeA.tenantId, businessId: '../x' }),
      ),
    ).toMatch(/two lower-case uuids/);
  });
});
