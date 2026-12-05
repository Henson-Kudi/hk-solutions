import type { OutboxEvent } from '@hk/platform/outbox';
import {
  PUBLISH_TOO_SLOW,
  REDIS_NOT_CONNECTED,
  guardedPublish,
} from './guarded-publish';

const EVENT: OutboxEvent = {
  id: '01900000-0000-7000-8000-000000000001',
  topic: 'core.spec-topic',
  payload: {},
  tenantId: null,
  businessId: null,
  headers: {},
  occurredAt: '2026-12-05T10:00:00.000Z',
};

describe('handing an event to the queue', () => {
  const connected = { status: 'ready' };

  it('hands it over while Redis is connected', async () => {
    const handed: OutboxEvent[] = [];
    const publish = guardedPublish({
      publish: async (event) => {
        handed.push(event);
      },
      connection: connected,
      timeoutMs: 1_000,
    });

    await publish(EVENT);

    expect(handed).toEqual([EVENT]);
  });

  it.each(['connecting', 'reconnecting', 'close', 'end', 'wait'])(
    'fails at once, without trying, while the connection is %s',
    async (status) => {
      let tried = false;
      const publish = guardedPublish({
        publish: async () => {
          tried = true;
        },
        connection: { status },
        timeoutMs: 60_000,
      });

      await expect(publish(EVENT)).rejects.toThrow(REDIS_NOT_CONNECTED);
      expect(tried).toBe(false);
    },
  );

  it('fails when the hand-over takes longer than allowed, and does not wait for it', async () => {
    const publish = guardedPublish({
      publish: () => new Promise<void>(() => undefined),
      connection: connected,
      timeoutMs: 50,
    });
    const started = Date.now();

    await expect(publish(EVENT)).rejects.toThrow(PUBLISH_TOO_SLOW);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('passes on the failure of the hand-over itself', async () => {
    const publish = guardedPublish({
      publish: async () => {
        throw new Error('the queue refused it');
      },
      connection: connected,
      timeoutMs: 1_000,
    });

    await expect(publish(EVENT)).rejects.toThrow('the queue refused it');
  });

  it('leaves no timer behind once handed over', async () => {
    jest.useFakeTimers();
    try {
      const publish = guardedPublish({
        publish: async () => undefined,
        connection: connected,
        timeoutMs: 60_000,
      });

      await publish(EVENT);

      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
