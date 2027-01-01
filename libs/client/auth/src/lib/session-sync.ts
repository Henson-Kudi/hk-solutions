import { z } from 'zod';

/**
 * What a tab holds of a session: never the refresh token (ADR 0131).
 */
export const sessionGrant = z.object({
  userId: z.string(),
  sessionId: z.string(),
  accessToken: z.string(),
  /** ISO 8601. */
  accessExpiresAt: z.string(),
  /** A session that may only set up a passkey or the app (ADR 0094). */
  setupRequired: z.boolean(),
});
export type SessionGrant = z.infer<typeof sessionGrant>;

/** How the session ended, as the tabs tell each other. */
export const endedReason = z.enum(['signed_out', 'ended']);
export type EndedReason = z.infer<typeof endedReason>;

export const syncMessage = z.discriminatedUnion('type', [
  /** A tab refreshed or signed in: every tab uses this token now. */
  z.object({ type: z.literal('grant'), grant: sessionGrant }),
  /** The session is over, in every tab. */
  z.object({ type: z.literal('ended'), reason: endedReason }),
  /** A tab that just opened asks the others for their token. */
  z.object({ type: z.literal('ask') }),
]);
export type SyncMessage = z.infer<typeof syncMessage>;

/**
 * How the tabs of one browser share a session (ADR 0132).
 *
 * They must: the cookie is the same for all of them, and core's rotation
 * kills the old access token at each refresh (ADR 0017). A tab that refreshed alone
 * would sign the others' tokens out from under them, and two refreshing at
 * once would each kill the other's.
 */
export interface SessionSync {
  /** Runs the task while no other tab runs one: a refresh. */
  exclusive<T>(task: () => Promise<T>): Promise<T>;
  /** Tells the other tabs; a tab does not hear its own message. */
  post(message: SyncMessage): void;
  /** Hears the other tabs. Returns the way to stop. */
  listen(listener: (message: SyncMessage) => void): () => void;
  close(): void;
}

/** One task at a time within this tab, in the order asked. */
function queue(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = last.then(task, task);
    last = run.catch(() => undefined);
    return run;
  };
}

/**
 * Tabs in one process: tests, Storybook, and desktop or mobile, where there
 * is one window and this is a formality. Each join is one tab.
 */
export function createSyncBus(): { join(): SessionSync } {
  const members = new Set<(message: SyncMessage) => void>();
  const exclusive = queue();
  return {
    join() {
      const mine = new Set<(message: SyncMessage) => void>();
      const deliver = (message: SyncMessage) => {
        for (const listener of mine) listener(message);
      };
      members.add(deliver);
      return {
        exclusive,
        post(message) {
          for (const member of members)
            if (member !== deliver) queueMicrotask(() => member(message));
        },
        listen(listener) {
          mine.add(listener);
          return () => mine.delete(listener);
        },
        close() {
          members.delete(deliver);
          mine.clear();
        },
      };
    },
  };
}

interface LockManagerLike {
  request<T>(name: string, task: () => Promise<T>): Promise<T>;
}

/**
 * The tabs of a browser: a BroadcastChannel carries the messages and a Web
 * Lock keeps refreshes one at a time. Both are same-origin only. Where the
 * browser has no Web Locks, refreshes are one at a time within each tab,
 * and core's 30-second retry window (ADR 0017) covers two tabs at once.
 *
 * A message that is not one of ours is ignored.
 */
export function browserSessionSync(name = 'hk-session'): SessionSync {
  const channel = new BroadcastChannel(name);
  const locks = (
    globalThis.navigator as { locks?: LockManagerLike } | undefined
  )?.locks;
  const inTab = queue();
  return {
    exclusive: (task) =>
      locks ? locks.request(`${name}:refresh`, task) : inTab(task),
    post: (message) => channel.postMessage(message),
    listen(listener) {
      const onMessage = (event: MessageEvent) => {
        const parsed = syncMessage.safeParse(event.data);
        if (parsed.success) listener(parsed.data);
      };
      channel.addEventListener('message', onMessage);
      return () => channel.removeEventListener('message', onMessage);
    },
    close: () => channel.close(),
  };
}
