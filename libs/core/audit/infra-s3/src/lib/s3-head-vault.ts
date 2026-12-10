import {
  GetObjectCommand,
  GetObjectLockConfigurationCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import type { HeadVault } from '@hk/core/audit/application';
import {
  AUDIT_CHECK_ERRORS,
  CHAIN_CHECK_RULES,
  type AuditScope,
  type SavedHead,
} from '@hk/core/audit/domain';
import { DomainError } from '@hk/platform/universal';

/**
 * Where core's worker saves the head of each audit chain (ADR 0075): an S3
 * bucket with Object Lock, each head locked in compliance mode for
 * CHAIN_CHECK_RULES.lockYears. In compliance mode nobody, not the account's
 * root user either, can delete a locked version or shorten its lock, so a
 * head saved here outlives any change made to the database.
 *
 * The bucket is made with Object Lock on, by whoever runs the platform; this
 * code never creates or configures it, and refuses to save anything until
 * the bucket says Object Lock is on (assertWriteOnce).
 *
 * The keys:
 * - `heads/<tenant>/<business>/<n>`: one object per saved head, never
 *   overwritten (If-None-Match). `n` is 999 999 999 999 999 minus the
 *   sequence, as 15 digits, so S3, which lists keys in order, lists the
 *   latest head first;
 * - `chains/<tenant>/<business>`: one marker per chain, so `list` can page
 *   through the chains in ChainDirectory's order. S3 orders keys byte by
 *   byte, as compareChains orders `<tenant>/<business>`.
 *
 * An account's chain is filed under the nil tenant, as everywhere else.
 */
export interface S3HeadVaultOptions {
  client: S3Client;
  /** The Object Lock bucket for heads; not the bucket for files. */
  bucket: string;
}

const MAX_SEQUENCE = 999_999_999_999_999;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;

const pathOf = (scope: AuditScope): string => {
  if (!UUID.test(scope.tenantId) || !UUID.test(scope.businessId)) {
    throw new Error('A chain is named by two lower-case uuids.');
  }
  return `${scope.tenantId}/${scope.businessId}`;
};

const headKey = (head: { scope: AuditScope; sequence: number }): string => {
  if (
    !Number.isSafeInteger(head.sequence) ||
    head.sequence < 1 ||
    head.sequence > MAX_SEQUENCE
  ) {
    throw new Error('A head sequence is a whole number from 1.');
  }
  const inverted = String(MAX_SEQUENCE - head.sequence).padStart(15, '0');
  return `heads/${pathOf(head.scope)}/${inverted}`;
};

const chainKey = (scope: AuditScope): string => `chains/${pathOf(scope)}`;

const scopeOfChainKey = (key: string): AuditScope => {
  const [, tenantId, businessId] = key.split('/');
  if (
    !tenantId ||
    !businessId ||
    !UUID.test(tenantId) ||
    !UUID.test(businessId)
  ) {
    throw new Error(
      'The heads bucket holds a chain key this code never wrote.',
    );
  }
  return { tenantId, businessId };
};

/** The head as saved, with its keys in a fixed order. */
const bodyOf = (head: SavedHead): string =>
  JSON.stringify({
    scope: { tenantId: head.scope.tenantId, businessId: head.scope.businessId },
    sequence: head.sequence,
    hash: head.hash,
    savedAt: head.savedAt,
  });

const parseHead = (text: string, scope: AuditScope): SavedHead => {
  const value = JSON.parse(text) as Partial<SavedHead>;
  if (
    value.scope?.tenantId !== scope.tenantId ||
    value.scope?.businessId !== scope.businessId ||
    !Number.isSafeInteger(value.sequence) ||
    typeof value.hash !== 'string' ||
    !HASH.test(value.hash) ||
    typeof value.savedAt !== 'string'
  ) {
    throw new Error('A saved head does not read back as one.');
  }
  return {
    scope: { tenantId: scope.tenantId, businessId: scope.businessId },
    sequence: value.sequence as number,
    hash: value.hash,
    savedAt: value.savedAt,
  };
};

/** The date `years` after `iso`, the same day and time (UTC). */
export const lockedUntil = (iso: string, years: number): Date => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new Error('savedAt is not a date.');
  }
  date.setUTCFullYear(date.getUTCFullYear() + years);
  return date;
};

const statusOf = (error: unknown): number | undefined =>
  (error as { $metadata?: { httpStatusCode?: number } })?.$metadata
    ?.httpStatusCode;

export class S3HeadVault implements HeadVault {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(options: S3HeadVaultOptions) {
    if (options.bucket.trim() === '') {
      throw new Error('A bucket name is required.');
    }
    this.client = options.client;
    this.bucket = options.bucket;
  }

  async assertWriteOnce(): Promise<void> {
    let enabled = false;
    try {
      const answer = await this.client.send(
        new GetObjectLockConfigurationCommand({ Bucket: this.bucket }),
      );
      enabled = answer.ObjectLockConfiguration?.ObjectLockEnabled === 'Enabled';
    } catch (error) {
      // Amazon S3 answers 404 (ObjectLockConfigurationNotFoundError) for a
      // bucket without Object Lock; some S3-compatible servers answer 400.
      // Anything else, such as no access or no network, is not an answer.
      const status = statusOf(error);
      if (status !== 404 && status !== 400) throw error;
    }
    if (!enabled) {
      throw new DomainError(
        AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE,
        'The bucket for audit heads does not have Object Lock on.',
        { kind: 'invariant' },
      );
    }
  }

  async latest(scope: AuditScope): Promise<SavedHead | null> {
    const listed = await this.client.send(
      new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: `heads/${pathOf(scope)}/`,
        MaxKeys: 1,
      }),
    );
    const key = listed.Contents?.[0]?.Key;
    return key === undefined ? null : this.read(key, scope);
  }

  async save(head: SavedHead): Promise<void> {
    const key = headKey(head);
    const body = bodyOf(head);
    const lock = lockedUntil(head.savedAt, CHAIN_CHECK_RULES.lockYears);
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: 'application/json',
          // Amazon S3 requires a checksum on a write that sets a lock.
          ChecksumAlgorithm: 'SHA256',
          ObjectLockMode: 'COMPLIANCE',
          ObjectLockRetainUntilDate: lock,
          IfNoneMatch: '*',
        }),
      );
    } catch (error) {
      if (statusOf(error) !== 412) throw error;
      // Saved already, as when a run is retried. It must be the same head.
      const there = await this.read(key, head.scope);
      if (there.sequence !== head.sequence || there.hash !== head.hash) {
        throw new Error(
          'A different head is already saved at this place in the chain.',
          { cause: error },
        );
      }
    }
    await this.putIfAbsent(
      chainKey(head.scope),
      JSON.stringify(head.scope),
      lock,
    );
  }

  async list(after: AuditScope | null, limit: number): Promise<AuditScope[]> {
    const listed = await this.client.send(
      new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: 'chains/',
        MaxKeys: limit,
        ...(after === null ? {} : { StartAfter: chainKey(after) }),
      }),
    );
    return (listed.Contents ?? []).map((object) =>
      scopeOfChainKey(object.Key as string),
    );
  }

  private async read(key: string, scope: AuditScope): Promise<SavedHead> {
    const object = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    const text = (await object.Body?.transformToString('utf8')) ?? '';
    return parseHead(text, scope);
  }

  private async putIfAbsent(key: string, body: string, lock: Date) {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: 'application/json',
          ChecksumAlgorithm: 'SHA256',
          ObjectLockMode: 'COMPLIANCE',
          ObjectLockRetainUntilDate: lock,
          IfNoneMatch: '*',
        }),
      );
    } catch (error) {
      if (statusOf(error) !== 412) throw error;
    }
  }
}
