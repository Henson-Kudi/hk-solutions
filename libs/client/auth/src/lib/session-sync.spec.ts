import {
  browserSessionSync,
  createSyncBus,
  type SessionGrant,
  type SyncMessage,
} from './session-sync';

const GRANT: SessionGrant = {
  userId: '00000000-0000-4000-8000-000000000001',
  sessionId: '00000000-0000-4000-8000-000000000002',
  accessToken: 'access-made-up',
  accessExpiresAt: '2027-01-04T09:15:00.000Z',
  setupRequired: false,
};

/** Waits for a message to cross a channel. */
const heard = (listen: (fn: (m: SyncMessage) => void) => () => void) =>
  new Promise<SyncMessage>((resolve) => {
    const stop = listen((message) => {
      stop();
      resolve(message);
    });
  });

describe('the bus of one process', () => {
  it('tells the other tabs, not the one that spoke', async () => {
    const bus = createSyncBus();
    const [a, b] = [bus.join(), bus.join()];
    const toA = vi.fn();
    a.listen(toA);
    const toB = heard((fn) => b.listen(fn));

    a.post({ type: 'grant', grant: GRANT });

    await expect(toB).resolves.toEqual({ type: 'grant', grant: GRANT });
    expect(toA).not.toHaveBeenCalled();
  });

  it('runs one task at a time, in order, even when one fails', async () => {
    const bus = createSyncBus();
    const [a, b] = [bus.join(), bus.join()];
    const order: string[] = [];
    const task =
      (name: string, fail = false) =>
      async () => {
        order.push(`${name} starts`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`${name} ends`);
        if (fail) throw new Error('made up');
      };

    await Promise.allSettled([
      a.exclusive(task('a', true)),
      b.exclusive(task('b')),
    ]);

    expect(order).toEqual(['a starts', 'a ends', 'b starts', 'b ends']);
  });

  it('stops telling a tab that closed', async () => {
    const bus = createSyncBus();
    const [a, b] = [bus.join(), bus.join()];
    const toB = vi.fn();
    b.listen(toB);
    b.close();
    a.post({ type: 'ask' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(toB).not.toHaveBeenCalled();
  });
});

describe("the browser's channel", () => {
  it('carries the messages between tabs', async () => {
    const [a, b] = [
      browserSessionSync('hk-test-1'),
      browserSessionSync('hk-test-1'),
    ];
    try {
      const toB = heard((fn) => b.listen(fn));
      a.post({ type: 'ended', reason: 'signed_out' });
      await expect(toB).resolves.toEqual({
        type: 'ended',
        reason: 'signed_out',
      });
    } finally {
      a.close();
      b.close();
    }
  });

  it('ignores a message that is not one of ours', async () => {
    const [a, b] = [
      browserSessionSync('hk-test-2'),
      browserSessionSync('hk-test-2'),
    ];
    const stranger = new BroadcastChannel('hk-test-2');
    try {
      const toB = heard((fn) => b.listen(fn));
      stranger.postMessage({ type: 'grant', grant: { accessToken: 1 } });
      stranger.postMessage('hello');
      a.post({ type: 'ask' });
      await expect(toB).resolves.toEqual({ type: 'ask' });
    } finally {
      stranger.close();
      a.close();
      b.close();
    }
  });

  it('uses a Web Lock when the browser has them', async () => {
    const request = vi.fn((_name: string, task: () => Promise<unknown>) =>
      task(),
    );
    vi.stubGlobal('navigator', { ...globalThis.navigator, locks: { request } });
    const sync = browserSessionSync('hk-test-3');
    try {
      await expect(sync.exclusive(async () => 'done')).resolves.toBe('done');
      expect(request).toHaveBeenCalledWith(
        'hk-test-3:refresh',
        expect.any(Function),
      );
    } finally {
      sync.close();
      vi.unstubAllGlobals();
    }
  });
});
