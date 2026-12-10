import type {
  ChargingService,
  RenewalNote,
  RenewalNotes,
  RenewalOutcome,
} from '@hk/core/billing/application';
import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import { waitFor } from '@hk/platform/testing';
import { DomainError, FixedClock } from '@hk/platform/universal';
import { createRenewalsRunner } from './renewals-runner';

const NOW = '2026-12-10T09:00:00.000Z';
const HOUR = 3_600_000;

const note = (n: number): RenewalNote => ({
  tenantId: `018f0000-0000-7000-8000-${(0xf000 + n).toString(16).padStart(12, '0')}`,
  businessId: `018f0000-0000-7000-8000-${(0xb000 + n).toString(16).padStart(12, '0')}`,
  dueAt: '2026-12-10T10:00:00.000Z',
  revision: 2,
});

const nothing: RenewalOutcome = {
  expired: [],
  issued: null,
  nextDueAt: null,
  rescheduled: true,
};

/** Notes that hand out what is due a batch at a time, and remember each take. */
const fakeNotes = (due: RenewalNote[]) => {
  const takes: { now: string; limit: number; leaseUntil: string }[] = [];
  let failing = false;
  const notes: Pick<RenewalNotes, 'claimDue'> = {
    claimDue: async (now, limit, leaseUntil) => {
      takes.push({ now, limit, leaseUntil });
      if (failing) throw new Error('the database went away');
      return due.splice(0, limit);
    },
  };
  return {
    notes,
    takes,
    failNext: () => {
      failing = true;
    },
    recover: () => {
      failing = false;
    },
  };
};

/** A charging service whose look answers `answer`, and records each business. */
const fakeCharging = (
  answer: (note: RenewalNote) => Promise<RenewalOutcome> = async () => nothing,
) => {
  const looked: string[] = [];
  const charging: Pick<ChargingService, 'renewDue'> = {
    renewDue: async ({ note: taken }) => {
      looked.push(taken.businessId);
      return answer(taken);
    },
  };
  return { charging, looked };
};

const ready = async (): Promise<void> => undefined;

describe('the renewals runner', () => {
  let memory: MemoryLogger;

  beforeEach(() => {
    memory = createMemoryLogger();
  });

  const entries = (message: string) =>
    memory.entries.filter((entry) => entry.message === message);

  const runner = (
    notes: Pick<RenewalNotes, 'claimDue'>,
    charging: Pick<ChargingService, 'renewDue'>,
    overrides: Partial<{
      schemaReady: () => Promise<unknown>;
      intervalMs: number;
      batchSize: number;
    }> = {},
  ) =>
    createRenewalsRunner({
      notes,
      charging,
      clock: new FixedClock(NOW),
      schemaReady: overrides.schemaReady ?? ready,
      logger: memory.logger,
      intervalMs: overrides.intervalMs ?? 60_000,
      retryMs: 10,
      batchSize: overrides.batchSize ?? 100,
      leaseMs: HOUR,
    });

  it('looks at each business that is due, and says what it did', async () => {
    const due = fakeNotes([note(1), note(2), note(3)]);
    const fake = fakeCharging(async (taken) =>
      taken.businessId === note(2).businessId
        ? {
            ...nothing,
            issued: {} as RenewalOutcome['issued'],
            expired: [{}, {}] as unknown as RenewalOutcome['expired'],
          }
        : nothing,
    );
    const subject = runner(due.notes, fake.charging);

    subject.start();
    await waitFor(() => entries('renewals done').length === 1);
    await subject.stop();

    expect(fake.looked).toEqual([1, 2, 3].map((n) => note(n).businessId));
    expect(entries('renewals done')).toEqual([
      expect.objectContaining({
        level: 'info',
        looked: 3,
        issued: 1,
        expired: 2,
        failed: 0,
      }),
    ]);
  });

  it('takes each business with a lease of an hour, from the clock', async () => {
    const due = fakeNotes([note(1)]);
    const subject = runner(due.notes, fakeCharging().charging);

    subject.start();
    await waitFor(() => entries('renewals done').length === 1);
    await subject.stop();

    expect(due.takes[0]).toEqual({
      now: NOW,
      limit: 100,
      leaseUntil: '2026-12-10T10:00:00.000Z',
    });
  });

  it('takes a batch at a time, until fewer than a batch are left', async () => {
    const due = fakeNotes([1, 2, 3, 4, 5].map(note));
    const fake = fakeCharging();
    const subject = runner(due.notes, fake.charging, { batchSize: 2 });

    subject.start();
    await waitFor(() => entries('renewals done').length === 1);
    await subject.stop();

    expect(due.takes.map((take) => take.limit)).toEqual([2, 2, 2]);
    expect(fake.looked).toHaveLength(5);
  });

  it('logs a business whose look failed, and looks at the others', async () => {
    const due = fakeNotes([note(1), note(2), note(3)]);
    const fake = fakeCharging(async (taken) => {
      if (taken.businessId === note(2).businessId) {
        throw new DomainError('TEST_FAILED', 'It failed.', {
          kind: 'invariant',
        });
      }
      return nothing;
    });
    const subject = runner(due.notes, fake.charging);

    subject.start();
    await waitFor(() => entries('renewals done').length === 1);
    await subject.stop();

    expect(fake.looked).toHaveLength(3);
    expect(entries('renewal not done')).toEqual([
      expect.objectContaining({
        level: 'warn',
        tenantId: note(2).tenantId,
        businessId: note(2).businessId,
      }),
    ]);
    expect(entries('renewals done')).toEqual([
      expect.objectContaining({ looked: 3, failed: 1 }),
    ]);
  });

  it('says so when the due businesses cannot be taken, and tries again on the next pass', async () => {
    const due = fakeNotes([note(1)]);
    due.failNext();
    const fake = fakeCharging();
    const subject = runner(due.notes, fake.charging, { intervalMs: 20 });

    subject.start();
    await waitFor(() => entries('renewals not done').length >= 1);
    due.recover();
    await waitFor(() => entries('renewals done').length === 1);
    await subject.stop();

    expect(fake.looked).toEqual([note(1).businessId]);
  });

  it('logs nothing on a pass with nobody due', async () => {
    const due = fakeNotes([]);
    const subject = runner(due.notes, fakeCharging().charging, {
      intervalMs: 5,
    });

    subject.start();
    await waitFor(() => due.takes.length >= 3);
    await subject.stop();

    expect(memory.entries).toEqual([]);
  });

  it('waits for the migrator, and says so once', async () => {
    let calls = 0;
    const due = fakeNotes([note(1)]);
    const subject = runner(due.notes, fakeCharging().charging, {
      schemaReady: async () => {
        calls += 1;
        if (calls < 4) throw new Error('migration 0005 is not applied');
      },
    });

    subject.start();
    await waitFor(() => entries('renewals done').length === 1);
    await subject.stop();

    expect(entries('renewals wait for the migrator')).toHaveLength(1);
  });

  it('stops before the next business, and returns once the pass has', async () => {
    const due = fakeNotes([note(1), note(2), note(3)]);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = fakeCharging(async () => {
      await held;
      return nothing;
    });
    const subject = runner(due.notes, fake.charging);

    subject.start();
    await waitFor(() => fake.looked.length === 1);
    const stopped = subject.stop();
    release();
    await stopped;

    expect(fake.looked).toEqual([note(1).businessId]);
  });
});
