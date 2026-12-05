import {
  AUDIT_CHECK_ERRORS,
  CHAIN_CHECK_RULES,
  accountAuditScope,
  insecureTestHash,
  isFullRereadDay,
  sealEvent,
  type AuditEvent,
  type AuditScope,
} from '@hk/core/audit/domain';
import { sequentialIds } from '@hk/platform/test-kit';
import { FixedClock, isDomainError } from '@hk/platform/universal';
import { createAuditLog, type AuditLog } from './audit-log';
import {
  createAuditChainCheck,
  type ChainReader,
  type HeadVault,
} from './chain-check';
import { InMemoryAuditStore } from './in-memory-audit-store';
import {
  InMemoryChainDirectory,
  InMemoryHeadVault,
} from './in-memory-chain-check';

/**
 * What checking the audit chains must catch (ADR 0075), written before the
 * code (tests first). Each test plays someone with access to the database:
 * it changes the stored events behind the store's back, with `tamper`, and
 * the check must say so.
 *
 * Each is marked `it.failing` until the implementation PR, which turns it
 * into `it` and changes nothing else in it.
 */

const scopeA: AuditScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000a',
  businessId: '018f0000-0000-7000-8000-00000000000b',
};
const scopeB: AuditScope = {
  tenantId: scopeA.tenantId,
  businessId: '018f0000-0000-7000-8000-00000000000c',
};
const scopeC: AuditScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000d',
  businessId: '018f0000-0000-7000-8000-00000000000e',
};
const account = accountAuditScope('018f0000-0000-7000-8000-0000000000aa');

const DAY = CHAIN_CHECK_RULES.intervalSeconds * 1000;
const START = Date.parse('2026-12-06T02:00:00.000Z');

/** The first day, from START, on which `wanted` says yes. */
const dayWhere = (wanted: (at: Date) => boolean): Date => {
  for (let n = 0; n < CHAIN_CHECK_RULES.fullRereadDays * 2; n += 1) {
    const at = new Date(START + n * DAY);
    if (wanted(at)) return at;
  }
  throw new Error('No such day.');
};

/** A day on which none of the chains is read again from its first event. */
const ordinaryDay = (...scopes: AuditScope[]): Date =>
  dayWhere((at) => scopes.every((scope) => !isFullRereadDay(scope, at)));

const codeOf = async (action: () => Promise<unknown>): Promise<string> => {
  try {
    await action();
  } catch (error) {
    return isDomainError(error) ? error.code : String(error);
  }
  return 'nothing was thrown';
};

describe('checking the audit chains (ADR 0075): what it must catch', () => {
  let store: InMemoryAuditStore;
  let clock: FixedClock;
  let log: AuditLog;
  let directory: InMemoryChainDirectory;
  let vault: InMemoryHeadVault;

  const check = (
    overrides: {
      vault?: HeadVault;
      reader?: ChainReader;
      pageSize?: number;
    } = {},
  ) =>
    createAuditChainCheck({
      directory,
      vault: overrides.vault ?? vault,
      reader: overrides.reader ?? store,
      sha256: insecureTestHash,
      clock,
      ...(overrides.pageSize === undefined
        ? {}
        : { pageSize: overrides.pageSize }),
    });

  /** Records `count` more events in the chain. */
  const fill = async (scope: AuditScope, count: number): Promise<void> => {
    directory.add(scope);
    for (let n = 1; n <= count; n += 1) {
      await log.record(scope, {
        actor: { type: 'system', id: null },
        action: 'update',
        entityType: 'sales.invoice',
        entityId: `inv-${n}`,
        details: { field: 'status', to: 'issued' },
      });
    }
  };

  /** Saves the chain's current head, as yesterday's check would have. */
  const savedYesterday = async (scope: AuditScope): Promise<number> => {
    const head = await store.head(scope);
    if (!head) throw new Error('The chain is empty.');
    await vault.save({
      scope,
      ...head,
      savedAt: new Date(clock.now().getTime() - DAY).toISOString(),
    });
    return head.sequence;
  };

  /** A day on which no chain of these tests is read again in full. */
  const onOrdinaryDay = (): void => {
    clock.set(ordinaryDay(scopeA, scopeB, scopeC, account));
  };

  const edit = (scope: AuditScope, sequence: number): void => {
    store.tamper(scope, (events) =>
      events.map((event) =>
        event.sequence === sequence
          ? { ...event, details: { field: 'total', to: '0' } }
          : event,
      ),
    );
  };

  /** Seals events again from `from`, with changed content: a forged chain. */
  const rebuildFrom = (scope: AuditScope, from: number): void => {
    store.tamper(scope, (events) => {
      const kept = events.filter((event) => event.sequence < from);
      let head =
        kept.length === 0
          ? null
          : {
              sequence: (kept[kept.length - 1] as AuditEvent).sequence,
              hash: (kept[kept.length - 1] as AuditEvent).hash,
            };
      const forged = events
        .filter((event) => event.sequence >= from)
        .map((event) => {
          const sealed = sealEvent(
            head,
            scope,
            { ...event, details: { forged: true } },
            insecureTestHash,
          );
          head = { sequence: sealed.sequence, hash: sealed.hash };
          return sealed;
        });
      return [...kept, ...forged];
    });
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
  });

  describe('the place heads are saved in', () => {
    it.failing(
      'must be write-once, or nothing is checked and nothing saved',
      async () => {
        await fill(scopeA, 3);
        const unlocked = new InMemoryHeadVault(false);

        expect(await codeOf(() => check({ vault: unlocked }).run())).toBe(
          AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE,
        );
        expect(unlocked.all(scopeA)).toEqual([]);
      },
    );
  });

  describe('since the last saved head', () => {
    it.failing('catches an event edited, and saves no head', async () => {
      onOrdinaryDay();
      await fill(scopeA, 10);
      await savedYesterday(scopeA);
      await fill(scopeA, 5);
      edit(scopeA, 13);

      const report = await check().run();

      expect(report.problems).toEqual([
        { scope: scopeA, reason: 'hash', brokenAt: 13 },
      ]);
      expect(vault.all(scopeA)).toHaveLength(1);
    });

    it.failing('catches an event removed', async () => {
      onOrdinaryDay();
      await fill(scopeA, 10);
      await savedYesterday(scopeA);
      await fill(scopeA, 5);
      store.tamper(scopeA, (events) =>
        events.filter((event) => event.sequence !== 12),
      );

      expect((await check().run()).problems).toEqual([
        { scope: scopeA, reason: 'sequence', brokenAt: 13 },
      ]);
    });

    it.failing('catches an event put in twice', async () => {
      onOrdinaryDay();
      await fill(scopeA, 10);
      await savedYesterday(scopeA);
      await fill(scopeA, 5);
      store.tamper(scopeA, (events) =>
        events.flatMap((event) =>
          event.sequence === 12 ? [event, event] : [event],
        ),
      );

      expect((await check().run()).problems).toEqual([
        { scope: scopeA, reason: 'sequence', brokenAt: 12 },
      ]);
    });

    it.failing('catches an event of another chain slipped in', async () => {
      onOrdinaryDay();
      await fill(scopeA, 10);
      await savedYesterday(scopeA);
      await fill(scopeA, 2);
      store.tamper(scopeA, (events) =>
        events.map((event) =>
          event.sequence === 12
            ? { ...event, businessId: scopeB.businessId }
            : event,
        ),
      );

      expect((await check().run()).problems).toEqual([
        { scope: scopeA, reason: 'scope', brokenAt: 12 },
      ]);
    });
  });

  describe('against the saved head', () => {
    it.failing('catches the end cut off below it', async () => {
      onOrdinaryDay();
      await fill(scopeA, 10);
      const saved = await savedYesterday(scopeA);
      store.tamper(scopeA, (events) =>
        events.filter((event) => event.sequence <= 7),
      );

      expect((await check().run()).problems).toEqual([
        { scope: scopeA, reason: 'head', brokenAt: saved },
      ]);
    });

    it.failing(
      'catches the end cut off and new events written in its place',
      async () => {
        onOrdinaryDay();
        await fill(scopeA, 10);
        await savedYesterday(scopeA);
        store.tamper(scopeA, (events) =>
          events.filter((event) => event.sequence <= 7),
        );
        // The application goes on recording after the cut.
        await fill(scopeA, 6);

        expect((await check().run()).problems).toEqual([
          { scope: scopeA, reason: 'head', brokenAt: 10 },
        ]);
      },
    );

    it.failing(
      'catches the chain rebuilt from before it, with fresh hashes',
      async () => {
        onOrdinaryDay();
        await fill(scopeA, 10);
        await savedYesterday(scopeA);
        rebuildFrom(scopeA, 4);

        expect((await check().run()).problems).toEqual([
          { scope: scopeA, reason: 'head', brokenAt: 10 },
        ]);
      },
    );

    it.failing('catches a chain whose events are all gone', async () => {
      onOrdinaryDay();
      await fill(scopeA, 10);
      await savedYesterday(scopeA);
      store.tamper(scopeA, () => []);

      expect((await check().run()).problems).toEqual([
        { scope: scopeA, reason: 'missing', brokenAt: 10 },
      ]);
    });

    it.failing(
      'still checks a chain whose row in the directory is gone',
      async () => {
        onOrdinaryDay();
        await fill(scopeA, 10);
        await savedYesterday(scopeA);
        directory.remove(scopeA);
        store.tamper(scopeA, () => []);

        expect((await check().run()).problems).toEqual([
          { scope: scopeA, reason: 'missing', brokenAt: 10 },
        ]);
      },
    );
  });

  describe('on a chain’s re-read day', () => {
    it.failing(
      'catches an old event edited and its hash left alone',
      async () => {
        await fill(scopeA, 10);
        await savedYesterday(scopeA);
        edit(scopeA, 3);

        clock.set(ordinaryDay(scopeA));
        expect((await check().run()).problems).toEqual([]);

        clock.set(dayWhere((at) => isFullRereadDay(scopeA, at)));
        expect((await check().run()).problems).toEqual([
          { scope: scopeA, reason: 'hash', brokenAt: 3 },
        ]);
      },
    );
  });

  describe('an account’s chain', () => {
    it.failing('is checked as a business’s is', async () => {
      clock.set(ordinaryDay(account));
      await fill(account, 4);
      await savedYesterday(account);
      await fill(account, 2);
      edit(account, 6);

      expect((await check().run()).problems).toEqual([
        { scope: account, reason: 'hash', brokenAt: 6 },
      ]);
    });
  });

  describe('a broken chain', () => {
    it.failing('does not stop the others, whose heads are saved', async () => {
      onOrdinaryDay();
      await fill(scopeA, 3);
      await fill(scopeB, 4);
      await fill(scopeC, 5);
      await savedYesterday(scopeB);
      rebuildFrom(scopeB, 2);

      const report = await check().run();

      expect(report.problems).toEqual([
        { scope: scopeB, reason: 'head', brokenAt: 4 },
      ]);
      expect(report.saved).toBe(2);
      expect((await vault.latest(scopeA))?.sequence).toBe(3);
      expect((await vault.latest(scopeC))?.sequence).toBe(5);
    });

    it.failing(
      'never has its head saved, and is reported again the next day',
      async () => {
        onOrdinaryDay();
        await fill(scopeA, 10);
        await savedYesterday(scopeA);
        await fill(scopeA, 3);
        edit(scopeA, 12);

        await check().run();
        clock.set(
          dayWhere(
            (at) =>
              at.getTime() > clock.now().getTime() &&
              !isFullRereadDay(scopeA, at),
          ),
        );
        const again = await check().run();

        expect(again.problems).toEqual([
          { scope: scopeA, reason: 'hash', brokenAt: 12 },
        ]);
        // Only the head saved before it broke.
        expect(vault.all(scopeA)).toHaveLength(1);
      },
    );

    it.failing('is found however many pages it is read in', async () => {
      onOrdinaryDay();
      await fill(scopeA, 3);
      await savedYesterday(scopeA);
      await fill(scopeA, 20);
      edit(scopeA, 19);

      expect((await check({ pageSize: 4 }).run()).problems).toEqual([
        { scope: scopeA, reason: 'hash', brokenAt: 19 },
      ]);
    });
  });

  describe('a chain that cannot be checked', () => {
    it.failing(
      'is a failure, keeps its head, and does not stop the others',
      async () => {
        onOrdinaryDay();
        await fill(scopeA, 3);
        await fill(scopeB, 3);
        await savedYesterday(scopeA);
        const reader: ChainReader = {
          read: async (scope, query) => {
            if (scope.businessId === scopeA.businessId) {
              throw new Error('the database is down');
            }
            return store.read(scope, query);
          },
        };

        const report = await check({ reader }).run();

        expect(report.failures).toEqual([
          { scope: scopeA, error: expect.any(Error) },
        ]);
        expect(report.problems).toEqual([]);
        expect(vault.all(scopeA)).toHaveLength(1);
        expect((await vault.latest(scopeB))?.sequence).toBe(3);
      },
    );

    it.failing(
      'includes one whose head could not be saved, and the others go on',
      async () => {
        onOrdinaryDay();
        await fill(scopeA, 3);
        await fill(scopeB, 3);
        const flaky: HeadVault = {
          assertWriteOnce: () => vault.assertWriteOnce(),
          latest: (scope) => vault.latest(scope),
          list: (after, limit) => vault.list(after, limit),
          save: async (head) => {
            if (head.scope.businessId === scopeA.businessId) {
              throw new Error('the bucket is down');
            }
            return vault.save(head);
          },
        };

        const report = await check({ vault: flaky }).run();

        expect(report.failures).toEqual([
          { scope: scopeA, error: expect.any(Error) },
        ]);
        expect(report.saved).toBe(1);
        expect((await vault.latest(scopeB))?.sequence).toBe(3);
      },
    );
  });
});

describe('the re-read day (ADR 0075)', () => {
  const scopes = Array.from({ length: 300 }, (_, n) => ({
    tenantId: scopeA.tenantId,
    businessId: `018f0000-0000-7000-8000-${(n * 7919 + 17).toString(16).padStart(12, '0')}`,
  }));
  const days = (from: number): Date[] =>
    Array.from(
      { length: CHAIN_CHECK_RULES.fullRereadDays },
      (_, n) => new Date(from + n * DAY),
    );

  it.failing(
    'comes exactly once in any run of fullRereadDays days, for every chain',
    () => {
      for (const from of [START, START + 11 * DAY, START + 400 * DAY]) {
        for (const scope of [...scopes, account]) {
          expect(
            days(from).filter((at) => isFullRereadDay(scope, at)),
          ).toHaveLength(1);
        }
      }
    },
  );

  it.failing('depends on the day, not the hour', () => {
    const midnight = Date.parse('2026-12-06T00:00:00.000Z');
    for (const scope of scopes.slice(0, 20)) {
      const early = isFullRereadDay(scope, new Date(midnight));
      expect(isFullRereadDay(scope, new Date(midnight + DAY - 1))).toBe(early);
    }
  });

  it.failing(
    'spreads the chains over the days, no day with more than twice its share',
    () => {
      const share = scopes.length / CHAIN_CHECK_RULES.fullRereadDays;
      for (const at of days(START)) {
        const count = scopes.filter((scope) =>
          isFullRereadDay(scope, at),
        ).length;
        expect(count).toBeLessThanOrEqual(share * 2);
      }
    },
  );
});
