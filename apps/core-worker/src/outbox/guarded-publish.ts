import type { OutboxEvent, Publish } from '@hk/platform/outbox';

export interface GuardedPublishOptions {
  /** Hands an event to the queue. */
  publish: Publish;
  /** The connection the queue uses. Only whether it is connected is read. */
  connection: { readonly status: string };
  /** How long one event may take to be handed over. */
  timeoutMs: number;
}

export const REDIS_NOT_CONNECTED = 'Redis is not connected.';
export const PUBLISH_TOO_SLOW = 'Handing the event to the queue took too long.';

/**
 * A publish that always ends, and soon (ADR 0072).
 *
 * The relay hands events over inside the database transaction that locks
 * them. A publish that never ends would keep that transaction, and its
 * locks, open for as long as Redis is away, and a stop would wait for it.
 * Two ways that happens, both of the queue library:
 *
 * - before its first connection it waits for Redis, with no limit;
 * - after it, a command may wait for the connection to come back.
 *
 * So an event is not handed over at all while Redis is not connected, and
 * no hand-over may take longer than `timeoutMs`. Either way the publish
 * fails, and the relay keeps the event and tries it again later. One that
 * timed out may still reach the queue: it is then published twice, with
 * the same id, which delivery at least once allows for.
 */
export const guardedPublish =
  (options: GuardedPublishOptions): Publish =>
  async (event: OutboxEvent) => {
    if (options.connection.status !== 'ready') {
      throw new Error(REDIS_NOT_CONNECTED);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        options.publish(event),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(PUBLISH_TOO_SLOW)),
            options.timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
