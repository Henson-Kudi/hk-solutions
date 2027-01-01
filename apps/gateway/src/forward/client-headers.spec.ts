import {
  API_PREFIX as CLIENT_API_PREFIX,
  IDEMPOTENCY_KEY_HEADER as CLIENT_IDEMPOTENCY_KEY_HEADER,
} from '@hk/contracts/core-api';
import { API_PREFIX } from '@hk/platform/edge';
import { IDEMPOTENCY_KEY_HEADER } from '@hk/platform/idempotency';

// The clients read these from the contracts, which cannot import the
// platform's server libs: the two must say the same.
describe('what a client is told to send', () => {
  it('is what the gateway and the services read', () => {
    expect(CLIENT_API_PREFIX).toBe(API_PREFIX);
    expect(CLIENT_IDEMPOTENCY_KEY_HEADER).toBe(IDEMPOTENCY_KEY_HEADER);
  });
});
