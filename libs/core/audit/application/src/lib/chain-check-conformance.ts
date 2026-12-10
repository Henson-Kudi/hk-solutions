import {
  AUDIT_CHECK_ERRORS,
  accountAuditScope,
  type AuditScope,
  type SavedHead,
} from '@hk/core/audit/domain';
import { isDomainError } from '@hk/platform/universal';
import type { ChainDirectory, HeadVault } from './chain-check';

/**
 * What every ChainDirectory and HeadVault must do (ADR 0075). Each adapter
 * runs these: in memory, on PostgreSQL, on S3.
 */

export interface ChainDirectorySubject {
  directory: ChainDirectory;
  /** Makes the business's chain exist, as its first audit event would. */
  addBusinessChain(scope: AuditScope): Promise<void>;
  /** Makes the account's chain exist, as its first audit event would. */
  addAccountChain(userId: string): Promise<void>;
}

export interface HeadVaultSubject {
  /** A vault that keeps heads write-once, and starts empty. */
  vault: HeadVault;
  /** One that does not. */
  unlocked: HeadVault;
}

interface ConformanceCase<Subject> {
  name: string;
  run(subject: Subject): Promise<void>;
}

const scope = (tenant: string, business: string): AuditScope => ({
  tenantId: `018f0000-0000-7000-8000-${tenant.padStart(12, '0')}`,
  businessId: `018f0000-0000-7000-8000-${business.padStart(12, '0')}`,
});
const user = (n: string): string =>
  `018f0000-0000-7000-8000-${n.padStart(12, '0')}`;

const fail = (message: string): never => {
  throw new Error(message);
};
const expectSame = (actual: unknown, expected: unknown, what: string) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) fail(`${what}: expected ${e}, got ${a}`);
};

const everything = async (
  list: (after: AuditScope | null, limit: number) => Promise<AuditScope[]>,
  limit: number,
): Promise<AuditScope[]> => {
  const all: AuditScope[] = [];
  let after: AuditScope | null = null;
  for (let pages = 0; pages < 100; pages += 1) {
    const page = await list(after, limit);
    if (page.length > limit) fail(`a page of ${limit} held ${page.length}`);
    all.push(...page);
    if (page.length < limit) return all;
    after = page[page.length - 1] as AuditScope;
  }
  return fail('The list never ended.');
};

const plain = (scopes: readonly AuditScope[]) =>
  scopes.map((s) => ({ tenantId: s.tenantId, businessId: s.businessId }));

export const chainDirectoryConformance: readonly ConformanceCase<ChainDirectorySubject>[] =
  [
    {
      name: 'lists nothing when there are no chains',
      run: async ({ directory }) => {
        expectSame(await directory.list(null, 10), [], 'the list');
      },
    },
    {
      name: 'lists every business and account chain once, accounts first, in order',
      run: async (subject) => {
        await subject.addBusinessChain(scope('b', '2'));
        await subject.addBusinessChain(scope('a', '9'));
        await subject.addAccountChain(user('77'));
        await subject.addBusinessChain(scope('a', '3'));
        // A second event changes nothing.
        await subject.addBusinessChain(scope('a', '3'));
        await subject.addAccountChain(user('11'));

        expectSame(
          plain(await subject.directory.list(null, 10)),
          [
            accountAuditScope(user('11')),
            accountAuditScope(user('77')),
            scope('a', '3'),
            scope('a', '9'),
            scope('b', '2'),
          ],
          'the list',
        );
      },
    },
    {
      name: 'pages through them, with no gap and no repeat',
      run: async (subject) => {
        for (const n of ['1', '2', '3']) {
          await subject.addAccountChain(user(n));
        }
        for (const n of ['4', '5', '6', '7']) {
          await subject.addBusinessChain(scope('a', n));
        }

        for (const limit of [1, 2, 3, 4]) {
          const all = await everything(
            (after, size) => subject.directory.list(after, size),
            limit,
          );
          expectSame(
            plain(all),
            plain(await subject.directory.list(null, 100)),
            `pages of ${limit}`,
          );
          if (all.length !== 7) fail(`pages of ${limit}: ${all.length}`);
        }
      },
    },
    {
      name: 'lists nothing after the last chain',
      run: async (subject) => {
        await subject.addBusinessChain(scope('a', '1'));
        expectSame(
          await subject.directory.list(scope('f', 'fff'), 10),
          [],
          'after the last',
        );
      },
    },
  ];

const head = (
  chain: AuditScope,
  sequence: number,
  savedAt = '2026-12-06T02:00:00.000Z',
): SavedHead => ({
  scope: chain,
  sequence,
  hash: sequence.toString(16).padStart(64, '0'),
  savedAt,
});

export const headVaultConformance: readonly ConformanceCase<HeadVaultSubject>[] =
  [
    {
      name: 'says whether it is write-once',
      run: async ({ vault, unlocked }) => {
        await vault.assertWriteOnce();
        const code = await unlocked.assertWriteOnce().then(
          () => 'nothing was thrown',
          (error: unknown) => (isDomainError(error) ? error.code : 'other'),
        );
        expectSame(code, AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE, 'unlocked');
      },
    },
    {
      name: 'has no head for a chain it never saved one for',
      run: async ({ vault }) => {
        expectSame(await vault.latest(scope('a', '1')), null, 'latest');
      },
    },
    {
      name: 'gives back the head it saved, and the latest of several',
      run: async ({ vault }) => {
        await vault.save(head(scope('a', '1'), 3));
        expectSame(
          await vault.latest(scope('a', '1')),
          head(scope('a', '1'), 3),
          'the first',
        );
        await vault.save(head(scope('a', '1'), 12, '2026-12-07T02:00:00.000Z'));
        await vault.save(
          head(scope('a', '1'), 140, '2026-12-08T02:00:00.000Z'),
        );
        expectSame(
          await vault.latest(scope('a', '1')),
          head(scope('a', '1'), 140, '2026-12-08T02:00:00.000Z'),
          'the latest',
        );
      },
    },
    {
      name: 'takes the same head twice without complaint',
      run: async ({ vault }) => {
        await vault.save(head(scope('a', '1'), 3));
        await vault.save(head(scope('a', '1'), 3));
        expectSame(
          await vault.latest(scope('a', '1')),
          head(scope('a', '1'), 3),
          'latest',
        );
      },
    },
    {
      name: 'keeps chains apart, businesses and accounts',
      run: async ({ vault }) => {
        await vault.save(head(scope('a', '1'), 3));
        await vault.save(head(scope('b', '1'), 4));
        await vault.save(head(accountAuditScope(user('1')), 5));
        expectSame(
          (await vault.latest(scope('a', '1')))?.sequence,
          3,
          'business a',
        );
        expectSame(
          (await vault.latest(scope('b', '1')))?.sequence,
          4,
          'business b',
        );
        expectSame(
          (await vault.latest(accountAuditScope(user('1'))))?.sequence,
          5,
          'the account',
        );
        expectSame(await vault.latest(scope('a', '2')), null, 'another');
      },
    },
    {
      name: 'lists each chain with a head once, in order, a page at a time',
      run: async ({ vault }) => {
        await vault.save(head(scope('b', '1'), 1));
        await vault.save(head(scope('a', '2'), 1));
        await vault.save(head(scope('a', '2'), 2));
        await vault.save(head(accountAuditScope(user('9')), 1));
        await vault.save(head(scope('a', '1'), 1));

        const expected = [
          accountAuditScope(user('9')),
          scope('a', '1'),
          scope('a', '2'),
          scope('b', '1'),
        ];
        for (const limit of [1, 2, 10]) {
          expectSame(
            plain(
              await everything((after, size) => vault.list(after, size), limit),
            ),
            expected,
            `pages of ${limit}`,
          );
        }
      },
    },
  ];
