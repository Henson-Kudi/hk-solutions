import {
  CHAIN_CHECK_RULES,
  accountAuditScope,
  insecureTestHash,
  isFullRereadDay,
  type AuditScope,
} from '@hk/core/audit/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock } from '@hk/platform/universal';
import { createAuditLog, type AuditLog } from './audit-log';
import {
  chainDirectoryConformance,
  headVaultConformance,
} from './chain-check-conformance';
import {
  compareChains,
  createAuditChainCheck,
  type ChainReader,
} from './chain-check';
import { InMemoryAuditStore } from './in-memory-audit-store';
import {
  InMemoryChainDirectory,
  InMemoryHeadVault,
} from './in-memory-chain-check';

const tenant = '018f0000-0000-7000-8000-00000000000a';
const business = (n: number): AuditScope => ({
  tenantId: tenant,
  businessId: `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
});
const account = accountAuditScope('018f0000-0000-7000-8000-0000000000aa');

const DAY = CHAIN_CHECK_RULES.intervalSeconds * 1000;
const START = Date.parse('2026-12-06T02:00:00.000Z');

const dayWhere = (wanted: (at: Date) => boolean, after = START): Date => {
  for (let n = 0; n < CHAIN_CHECK_RULES.fullRereadDays * 2; n += 1) {
    const at = new Date(after + n * DAY);
    if (wanted(at)) return at;
  }
  throw new Error('No such day.');
};

describe('checking the audit chains (ADR 0075)', () => {
  let store: InMemoryAuditStore;
  let clock: FixedClock;
  let log: AuditLog;
  let directory: InMemoryChainDirectory;
  let vault: InMemoryHeadVault;
  let reads: { scope: AuditScope; afterSequence: number }[];

  const reader: ChainReader = {
    read: (scope, query) => {
      reads.push({ scope, afterSequence: query.afterSequence });
      return store.read(scope, query);
    },
  };

  const check = (sizes: { pageSize?: number; listSize?: number } = {}) =>
    createAuditChainCheck({
      directory,
      vault,
      reader,
      sha256: insecureTestHash,
      clock,
      ...sizes,
    });

  const fill = async (scope: AuditScope, count: number): Promise<void> => {
    directory.add(scope);
    for (let n = 1; n <= count; n += 1) {
      await log.record(scope, {
        actor: { type: 'system', id: null },
        action: 'update',
        entityType: 'sales.invoice',
        entityId: `inv-${n}`,
      });
    }
  };

  const ordinary = (...scopes: AuditScope[]): void => {
    clock.set(
      dayWhere(
        (at) =>
          at.getTime() > clock.now().getTime() &&
          scopes.every((scope) => !isFullRereadDay(scope, at)),
        clock.now().getTime(),
      ),
    );
  };

  beforeEach(() => {
    store = new InMemoryAuditStore();
    clock = new FixedClock(new Date(START).toISOString());
    log = createAuditLog({
      store,
      sha256: insecureTestHash,
      clock,
      newId: sequentialIds(1),
    });
    directory = new InMemoryChainDirectory();
    vault = new InMemoryHeadVault();
    reads = [];
  });

  it('is named', () => {
    expect(check().name).toBe('audit chains');
  });

  it('saves the head of each new chain, read from its first event', async () => {
    await fill(business(1), 3);
    await fill(account, 2);

    const report = await check().run();

    expect(report).toEqual({
      chains: 2,
      reread: 2,
      saved: 2,
      problems: [],
      failures: [],
    });
    expect(vault.all(business(1))).toEqual([
      {
        scope: business(1),
        sequence: 3,
        hash: (await store.head(business(1)))?.hash,
        savedAt: clock.now().toISOString(),
      },
    ]);
    expect((await vault.latest(account))?.sequence).toBe(2);
  });

  it('saves nothing for a chain that has not moved, and reads only from its head', async () => {
    await fill(business(1), 5);
    await check().run();
    ordinary(business(1));
    reads = [];

    const report = await check().run();

    expect(report).toMatchObject({ chains: 1, reread: 0, saved: 0 });
    expect(vault.all(business(1))).toHaveLength(1);
    expect(reads[0]).toEqual({ scope: business(1), afterSequence: 4 });
  });

  it('saves a new head when the chain moved, keeping the old one', async () => {
    await fill(business(1), 5);
    await check().run();
    await fill(business(1), 4);
    ordinary(business(1));

    expect((await check().run()).saved).toBe(1);
    expect(vault.all(business(1)).map((head) => head.sequence)).toEqual([5, 9]);
  });

  it('reads a chain from its first event on its re-read day, and counts it', async () => {
    await fill(business(1), 5);
    await check().run();
    clock.set(
      dayWhere(
        (at) =>
          at.getTime() > clock.now().getTime() &&
          isFullRereadDay(business(1), at),
      ),
    );
    reads = [];

    expect((await check().run()).reread).toBe(1);
    expect(reads[0]).toEqual({ scope: business(1), afterSequence: 0 });
  });

  it('reports a chain whose events are all gone on its re-read day too', async () => {
    await fill(business(1), 5);
    await check().run();
    clock.set(
      dayWhere(
        (at) =>
          at.getTime() > clock.now().getTime() &&
          isFullRereadDay(business(1), at),
      ),
    );
    store.tamper(business(1), () => []);

    expect((await check().run()).problems).toEqual([
      { scope: business(1), reason: 'missing', brokenAt: 5 },
    ]);
  });

  it('skips a chain with no events and no head, saving nothing for it', async () => {
    directory.add(business(1));

    expect(await check().run()).toEqual({
      chains: 1,
      reread: 1,
      saved: 0,
      problems: [],
      failures: [],
    });
  });

  it('checks every chain once, from the directory and the vault, a page at a time', async () => {
    for (let n = 1; n <= 7; n += 1) {
      await fill(business(n), 2);
    }
    await check().run();
    // Two only in the vault now, one only in the directory.
    directory.remove(business(2));
    directory.remove(business(6));
    await fill(business(8), 1);
    ordinary(...[1, 2, 3, 4, 5, 6, 7, 8].map(business));

    const report = await check({ listSize: 3, pageSize: 2 }).run();

    expect(report).toMatchObject({ chains: 8, saved: 1, problems: [] });
    expect(new Set(reads.map((read) => read.scope.businessId)).size).toBe(8);
  });

  it('reads a long chain a page at a time', async () => {
    await fill(business(1), 11);

    expect((await check({ pageSize: 3 }).run()).saved).toBe(1);
    expect(reads.map((read) => read.afterSequence)).toEqual([0, 3, 6, 9]);
  });

  it('stops before the next chain when told to, keeping what it did', async () => {
    for (let n = 1; n <= 3; n += 1) {
      await fill(business(n), 2);
    }
    const stop = new AbortController();
    const stopping: ChainReader = {
      read: async (scope, query) => {
        // Told to stop while reading the second chain.
        if (scope.businessId === business(2).businessId) stop.abort();
        return reader.read(scope, query);
      },
    };

    const report = await createAuditChainCheck({
      directory,
      vault,
      reader: stopping,
      sha256: insecureTestHash,
      clock,
    }).run({ signal: stop.signal });

    expect(report).toMatchObject({ chains: 2, saved: 2 });
    expect(await vault.latest(business(3))).toBeNull();
  });

  it('checks nothing when told to stop before it starts', async () => {
    await fill(business(1), 2);
    const stop = new AbortController();
    stop.abort();

    expect(await check().run({ signal: stop.signal })).toEqual({
      chains: 0,
      reread: 0,
      saved: 0,
      problems: [],
      failures: [],
    });
  });
});

describe('the order of chains', () => {
  it('is that of the tenant, then the business, character by character', () => {
    const scopes: AuditScope[] = [
      { tenantId: 'b', businessId: '1' },
      { tenantId: 'a', businessId: 'f' },
      { tenantId: 'a', businessId: '9' },
      account,
    ];
    expect([...scopes].sort(compareChains)).toEqual([
      account,
      { tenantId: 'a', businessId: '9' },
      { tenantId: 'a', businessId: 'f' },
      { tenantId: 'b', businessId: '1' },
    ]);
  });
});

describe('InMemoryChainDirectory conformance', () => {
  for (const testCase of chainDirectoryConformance) {
    it(testCase.name, () => {
      const directory = new InMemoryChainDirectory();
      return testCase.run({
        directory,
        addBusinessChain: async (scope) => directory.add(scope),
        addAccountChain: async (userId) =>
          directory.add(accountAuditScope(userId)),
      });
    });
  }
});

describe('InMemoryHeadVault conformance', () => {
  for (const testCase of headVaultConformance) {
    it(testCase.name, () =>
      testCase.run({
        vault: new InMemoryHeadVault(),
        unlocked: new InMemoryHeadVault(false),
      }),
    );
  }
});
