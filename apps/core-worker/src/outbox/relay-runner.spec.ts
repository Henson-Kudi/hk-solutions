import { createMemoryLogger, type MemoryLogger } from '@hk/platform/logger';
import { waitFor } from '@hk/platform/testing';
import { createRelayRunner } from './relay-runner';

/** A relay that records what it was asked to do. */
const fakeRelay = () => {
  const calls: string[] = [];
  let stopping: Promise<void> = Promise.resolve();
  return {
    calls,
    holdStop(until: Promise<void>) {
      stopping = until;
    },
    relay: {
      start: () => {
        calls.push('start');
      },
      stop: async () => {
        calls.push('stop');
        await stopping;
      },
    },
  };
};

/** The schema's answers in turn: false is "not yet", true is "up to date". */
const schemaAnswering = (answers: boolean[]) => {
  let asked = 0;
  return {
    asked: () => asked,
    schemaReady: async () => {
      const answer = answers[Math.min(asked, answers.length - 1)];
      asked += 1;
      if (!answer) {
        throw new Error('The schema is older than this release.');
      }
    },
  };
};

describe('running the outbox relay', () => {
  let memory: MemoryLogger;

  beforeEach(() => {
    memory = createMemoryLogger();
  });

  const messages = (): string[] => memory.entries.map((entry) => entry.message);

  it('starts the relay once the schema is up to date, and says so', async () => {
    const { calls, relay } = fakeRelay();
    const schema = schemaAnswering([true]);
    const runner = createRelayRunner({
      relay,
      schemaReady: schema.schemaReady,
      logger: memory.logger,
      retryMs: 10,
    });

    runner.start();
    await waitFor(() => calls.length > 0);

    expect(calls).toEqual(['start']);
    expect(messages()).toEqual(['outbox relay started']);
    await runner.stop();
  });

  it('does not start the relay while the schema is older, asks again, and says it waits once', async () => {
    const { calls, relay } = fakeRelay();
    // Older until the test says the migrator has run.
    let upToDate = false;
    let asked = 0;
    const runner = createRelayRunner({
      relay,
      schemaReady: async () => {
        asked += 1;
        if (!upToDate) {
          throw new Error('The schema is older than this release.');
        }
      },
      logger: memory.logger,
      retryMs: 10,
    });

    runner.start();
    await waitFor(() => asked >= 3);
    expect(calls).toEqual([]);
    upToDate = true;
    await waitFor(() => calls.length > 0);

    expect(calls).toEqual(['start']);
    expect(messages()).toEqual([
      'the outbox relay waits for the migrator',
      'outbox relay started',
    ]);
    expect(memory.entries[0]).toMatchObject({ level: 'warn' });
    await runner.stop();
  });

  it('waits between two questions', async () => {
    const { relay } = fakeRelay();
    const schema = schemaAnswering([false]);
    const runner = createRelayRunner({
      relay,
      schemaReady: schema.schemaReady,
      logger: memory.logger,
      retryMs: 300,
    });

    runner.start();
    await new Promise((resolve) => setTimeout(resolve, 450));
    await runner.stop();

    expect(schema.asked()).toBe(2);
  });

  it('stops waiting when told to stop, at once, and never starts the relay', async () => {
    const { calls, relay } = fakeRelay();
    const schema = schemaAnswering([false]);
    const runner = createRelayRunner({
      relay,
      schemaReady: schema.schemaReady,
      logger: memory.logger,
      retryMs: 60_000,
    });
    runner.start();
    await waitFor(() => schema.asked() === 1);
    const started = Date.now();

    await runner.stop();

    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls).toEqual(['stop']);
    expect(schema.asked()).toBe(1);
  });

  it('never starts the relay when told to stop while the schema is being asked, and waits for the answer', async () => {
    const { calls, relay } = fakeRelay();
    let answer: () => void = () => undefined;
    let asked = false;
    const runner = createRelayRunner({
      relay,
      schemaReady: () => {
        asked = true;
        return new Promise<void>((resolve) => (answer = resolve));
      },
      logger: memory.logger,
      retryMs: 10,
    });
    runner.start();
    await waitFor(() => asked);

    let stopped = false;
    const stopping = runner.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The question is still out: its connection is still in use.
    expect(stopped).toBe(false);
    answer();
    await stopping;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(calls).toEqual(['stop']);
    expect(messages()).not.toContain('outbox relay started');
  });

  it('stops the relay, and returns only once the relay has stopped', async () => {
    const { calls, relay, holdStop } = fakeRelay();
    let release: () => void = () => undefined;
    holdStop(new Promise<void>((resolve) => (release = resolve)));
    const runner = createRelayRunner({
      relay,
      schemaReady: schemaAnswering([true]).schemaReady,
      logger: memory.logger,
      retryMs: 10,
    });
    runner.start();
    await waitFor(() => calls.length > 0);

    let stopped = false;
    const stopping = runner.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    release();
    await stopping;

    expect(calls).toEqual(['start', 'stop']);
  });

  it('starts once, however often it is told to start', async () => {
    const { calls, relay } = fakeRelay();
    const schema = schemaAnswering([true]);
    const runner = createRelayRunner({
      relay,
      schemaReady: schema.schemaReady,
      logger: memory.logger,
      retryMs: 10,
    });

    runner.start();
    runner.start();
    await waitFor(() => calls.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(calls).toEqual(['start']);
    expect(schema.asked()).toBe(1);
    await runner.stop();
  });
});
