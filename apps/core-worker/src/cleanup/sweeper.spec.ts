import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import { waitFor } from '@hk/platform/testing';
import { createSweeper, type CleanupJob } from './sweeper';

/** A job with `rows` to delete, `batchSize` at a time, that counts its calls. */
const fakeJob = (name: string, rows: number, batchSize = 10) => {
  let left = rows;
  let calls = 0;
  const job: CleanupJob = {
    name,
    batchSize,
    purge: async () => {
      calls += 1;
      const deleted = Math.min(left, batchSize);
      left -= deleted;
      return deleted;
    },
  };
  return { job, calls: () => calls, left: () => left };
};

const ready = async (): Promise<void> => undefined;

describe('the cleanup sweeper', () => {
  let memory: MemoryLogger;

  beforeEach(() => {
    memory = createMemoryLogger();
  });

  const entries = (message: string) =>
    memory.entries.filter((entry) => entry.message === message);

  it('runs every job at once, batch after batch until one is not full, and says what it deleted', async () => {
    const codes = fakeJob('codes', 25);
    const keys = fakeJob('keys', 0);
    const sweeper = createSweeper({
      jobs: [codes.job, keys.job],
      schemaReady: ready,
      logger: memory.logger,
      intervalMs: 60_000,
    });

    sweeper.start();
    await waitFor(() => keys.calls() === 1);
    await sweeper.stop();

    // 10, 10, then 5: not a full batch, so no fourth call.
    expect(codes.calls()).toBe(3);
    expect(codes.left()).toBe(0);
    expect(entries('cleanup deleted rows')).toEqual([
      expect.objectContaining({ level: 'info', job: 'codes', deleted: 25 }),
    ]);
  });

  it('runs again after the interval', async () => {
    const codes = fakeJob('codes', 0);
    const sweeper = createSweeper({
      jobs: [codes.job],
      schemaReady: ready,
      logger: memory.logger,
      intervalMs: 20,
    });

    sweeper.start();
    await waitFor(() => codes.calls() >= 3);
    await sweeper.stop();

    expect(memory.entries).toEqual([]);
  });

  it('waits the interval between two passes', async () => {
    const codes = fakeJob('codes', 0);
    const sweeper = createSweeper({
      jobs: [codes.job],
      schemaReady: ready,
      logger: memory.logger,
      intervalMs: 300,
    });

    sweeper.start();
    await new Promise((resolve) => setTimeout(resolve, 450));
    await sweeper.stop();

    expect(codes.calls()).toBe(2);
  });

  it('deletes at most its batches in one pass, and leaves the rest for the next', async () => {
    const codes = fakeJob('codes', 1_000);
    const sweeper = createSweeper({
      jobs: [codes.job],
      schemaReady: ready,
      logger: memory.logger,
      intervalMs: 60_000,
      maxBatchesPerPass: 3,
    });

    sweeper.start();
    await waitFor(() => entries('cleanup deleted rows').length === 1);
    await sweeper.stop();

    expect(codes.calls()).toBe(3);
    expect(entries('cleanup deleted rows')[0]).toMatchObject({ deleted: 30 });
  });

  it('deletes at most 100 batches of a job in one pass, unless told otherwise', async () => {
    const codes = fakeJob('codes', 100_000, 1);
    const sweeper = createSweeper({
      jobs: [codes.job],
      schemaReady: ready,
      logger: memory.logger,
      intervalMs: 60_000,
    });

    sweeper.start();
    await waitFor(() => entries('cleanup deleted rows').length === 1);
    await sweeper.stop();

    expect(codes.calls()).toBe(100);
  });

  it('logs a job that fails, with what it deleted before, and still runs the others', async () => {
    let calls = 0;
    const failing: CleanupJob = {
      name: 'sessions',
      batchSize: 2,
      purge: async () => {
        calls += 1;
        if (calls === 1) return 2;
        throw new Error('The database went away.');
      },
    };
    const keys = fakeJob('keys', 3);
    const sweeper = createSweeper({
      jobs: [failing, keys.job],
      schemaReady: ready,
      logger: memory.logger,
      intervalMs: 60_000,
    });

    sweeper.start();
    await waitFor(() => keys.calls() === 1);
    await sweeper.stop();

    expect(entries('cleanup failed')).toEqual([
      expect.objectContaining({
        level: 'warn',
        job: 'sessions',
        deleted: 2,
        err: expect.objectContaining({ message: 'The database went away.' }),
      }),
    ]);
    expect(entries('cleanup deleted rows')).toEqual([
      expect.objectContaining({ job: 'keys', deleted: 3 }),
    ]);
  });

  it('runs no job while the schema is older than the code, says so once, and runs once it is not', async () => {
    const codes = fakeJob('codes', 0);
    let upToDate = false;
    let asked = 0;
    const sweeper = createSweeper({
      jobs: [codes.job],
      schemaReady: async () => {
        asked += 1;
        if (!upToDate)
          throw new Error('The schema is older than this release.');
      },
      logger: memory.logger,
      intervalMs: 10,
    });

    sweeper.start();
    await waitFor(() => asked >= 3);
    expect(codes.calls()).toBe(0);
    upToDate = true;
    await waitFor(() => codes.calls() > 0);
    await sweeper.stop();

    expect(entries('cleanup waits for the migrator')).toHaveLength(1);
    expect(entries('cleanup waits for the migrator')[0]).toMatchObject({
      level: 'warn',
    });
  });

  it('stops waiting at once when told to stop', async () => {
    const codes = fakeJob('codes', 0);
    const sweeper = createSweeper({
      jobs: [codes.job],
      schemaReady: ready,
      logger: memory.logger,
      intervalMs: 60_000,
    });
    sweeper.start();
    await waitFor(() => codes.calls() === 1);
    const started = Date.now();

    await sweeper.stop();

    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('stops after the batch in progress, starts no other, and returns only then', async () => {
    let finish: (count: number) => void = () => undefined;
    let calls = 0;
    const slow: CleanupJob = {
      name: 'codes',
      batchSize: 1,
      purge: () => {
        calls += 1;
        return new Promise<number>((resolve) => (finish = resolve));
      },
    };
    const keys = fakeJob('keys', 5);
    const sweeper = createSweeper({
      jobs: [slow, keys.job],
      schemaReady: ready,
      logger: memory.logger,
      intervalMs: 60_000,
    });
    sweeper.start();
    await waitFor(() => calls === 1);

    let stopped = false;
    const stopping = sweeper.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    // A full batch: there would be more, but the sweeper was told to stop.
    finish(1);
    await stopping;

    expect(calls).toBe(1);
    expect(keys.calls()).toBe(0);
    expect(entries('cleanup deleted rows')).toEqual([
      expect.objectContaining({ job: 'codes', deleted: 1 }),
    ]);
  });

  it('starts once, however often it is told to start', async () => {
    const codes = fakeJob('codes', 0);
    const sweeper = createSweeper({
      jobs: [codes.job],
      schemaReady: ready,
      logger: memory.logger,
      intervalMs: 60_000,
    });

    sweeper.start();
    sweeper.start();
    await waitFor(() => codes.calls() > 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await sweeper.stop();

    expect(codes.calls()).toBe(1);
  });
});
