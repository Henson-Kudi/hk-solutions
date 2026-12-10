import type {
  AuditChainCheck,
  ChainCheckReport,
  StopSignal,
} from '@hk/core/audit/application';
import { AUDIT_CHECK_ERRORS, type AuditScope } from '@hk/core/audit/domain';
import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import { waitFor } from '@hk/platform/testing';
import { DomainError } from '@hk/platform/universal';
import { createChainCheckRunner } from './chain-check-runner';

const scope: AuditScope = {
  tenantId: '018f0000-0000-7000-8000-00000000000a',
  businessId: '018f0000-0000-7000-8000-00000000000b',
};

const clean: ChainCheckReport = {
  chains: 3,
  reread: 1,
  saved: 2,
  problems: [],
  failures: [],
};

/** A check that answers `answer` and counts its runs. */
const fakeCheck = (answer: () => Promise<ChainCheckReport>) => {
  let runs = 0;
  const signals: (StopSignal | undefined)[] = [];
  const check: Pick<AuditChainCheck, 'run'> = {
    run: async (options) => {
      runs += 1;
      signals.push(options?.signal);
      return answer();
    },
  };
  return { check, runs: () => runs, signals };
};

const ready = async (): Promise<void> => undefined;

describe('the audit check runner', () => {
  let memory: MemoryLogger;

  beforeEach(() => {
    memory = createMemoryLogger();
  });

  const entries = (message: string) =>
    memory.entries.filter((entry) => entry.message === message);

  const runner = (
    check: Pick<AuditChainCheck, 'run'>,
    overrides: Partial<{
      schemaReady: () => Promise<unknown>;
      intervalMs: number;
    }> = {},
  ) =>
    createChainCheckRunner({
      check,
      schemaReady: overrides.schemaReady ?? ready,
      logger: memory.logger,
      intervalMs: overrides.intervalMs ?? 60_000,
      retryMs: 10,
    });

  it('checks at once, and says what it found', async () => {
    const fake = fakeCheck(async () => clean);
    const subject = runner(fake.check);

    subject.start();
    await waitFor(() => entries('audit chains checked').length === 1);
    await subject.stop();

    expect(fake.runs()).toBe(1);
    expect(entries('audit chains checked')).toEqual([
      expect.objectContaining({
        level: 'info',
        chains: 3,
        reread: 1,
        saved: 2,
        broken: 0,
        notChecked: 0,
      }),
    ]);
  });

  it('checks again after the interval', async () => {
    const fake = fakeCheck(async () => clean);
    const subject = runner(fake.check, { intervalMs: 20 });

    subject.start();
    await waitFor(() => fake.runs() >= 3);
    await subject.stop();
  });

  it('logs each broken chain as an error, and each unchecked one as a warning', async () => {
    const fake = fakeCheck(async () => ({
      ...clean,
      problems: [{ scope, reason: 'hash', brokenAt: 7 }],
      failures: [{ scope, error: new Error('read timed out') }],
    }));
    const subject = runner(fake.check);

    subject.start();
    await waitFor(() => entries('audit chains checked').length === 1);
    await subject.stop();

    expect(entries('audit chain broken')).toEqual([
      expect.objectContaining({
        level: 'error',
        tenantId: scope.tenantId,
        businessId: scope.businessId,
        reason: 'hash',
        brokenAt: 7,
      }),
    ]);
    expect(entries('audit chain not checked')).toEqual([
      expect.objectContaining({ level: 'warn', businessId: scope.businessId }),
    ]);
    expect(entries('audit chains checked')).toEqual([
      expect.objectContaining({ broken: 1, notChecked: 1 }),
    ]);
  });

  it('says loudly when the heads are not write-once, and keeps running', async () => {
    const fake = fakeCheck(async () => {
      throw new DomainError(AUDIT_CHECK_ERRORS.HEADS_NOT_WRITE_ONCE, 'no', {
        kind: 'invariant',
      });
    });
    const subject = runner(fake.check, { intervalMs: 20 });

    subject.start();
    await waitFor(() => fake.runs() >= 2);
    await subject.stop();

    expect(entries('audit heads not write-once')[0]).toMatchObject({
      level: 'error',
    });
  });

  it('warns when a run fails some other way', async () => {
    const fake = fakeCheck(async () => {
      throw new Error('the database is down');
    });
    const subject = runner(fake.check);

    subject.start();
    await waitFor(() => entries('audit chains not checked').length === 1);
    await subject.stop();

    expect(entries('audit chains not checked')[0]).toMatchObject({
      level: 'warn',
    });
  });

  it('waits for the migrator, saying so once, then checks', async () => {
    let asked = 0;
    const fake = fakeCheck(async () => clean);
    const subject = runner(fake.check, {
      schemaReady: async () => {
        asked += 1;
        if (asked < 4) throw new Error('0004_add_audit_chains is not applied');
      },
    });

    subject.start();
    await waitFor(() => fake.runs() === 1);
    await subject.stop();

    expect(asked).toBe(4);
    expect(entries('the audit check waits for the migrator')).toHaveLength(1);
  });

  it('tells a running check to stop, and waits for it', async () => {
    let finish: (() => void) | undefined;
    const fake = fakeCheck(
      () =>
        new Promise<ChainCheckReport>((resolve) => {
          finish = () => resolve(clean);
        }),
    );
    const subject = runner(fake.check);

    subject.start();
    await waitFor(() => fake.runs() === 1);
    let stopped = false;
    const stopping = subject.stop().then(() => {
      stopped = true;
    });
    await waitFor(() => fake.signals[0]?.aborted === true);
    expect(stopped).toBe(false);

    finish?.();
    await stopping;
    expect(fake.runs()).toBe(1);
  });

  it('stops while waiting for the next day, at once', async () => {
    const fake = fakeCheck(async () => clean);
    const subject = runner(fake.check, { intervalMs: 24 * 60 * 60 * 1000 });

    subject.start();
    await waitFor(() => fake.runs() === 1);
    await subject.stop();

    expect(fake.runs()).toBe(1);
  });
});
