import { INBOX_RETENTION_DAYS } from '@hk/platform/inbox';
import { OUTBOX_RETENTION_DAYS } from '@hk/platform/outbox';

describe('how long the outbox and the inbox keep their rows (ADR 0078)', () => {
  it('keeps an inbox row at least as long as a published event: a replay of any event still kept is a duplicate', () => {
    expect(INBOX_RETENTION_DAYS).toBeGreaterThanOrEqual(OUTBOX_RETENTION_DAYS);
  });
});
