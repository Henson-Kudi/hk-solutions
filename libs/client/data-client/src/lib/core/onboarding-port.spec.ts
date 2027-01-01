import { IDEMPOTENCY_KEY_HEADER } from '@hk/contracts/core-api';
import { createApiClient } from '../api-client';
import { json, recordingFetch } from '../recording-fetch';
import { createTransport } from '../transport';
import { httpCore } from './core-port';
import { FakeCore } from './fake-core';
import { FakeOnboarding } from './fake-onboarding';
import { httpOnboarding } from './onboarding-port';

// Every value is made up.
const BUSINESS = '01940000-0000-7000-8000-000000000001';
const TENANT = '01940000-0000-7000-8000-000000000009';
const BRANCH = '01940000-0000-7000-8000-00000000000a';
const place = { businessId: BUSINESS };
const progress = {
  steps: [{ key: 'books', done: false, parts: {} }],
  next: 'books',
  complete: false,
};
const request = { country: 'CM', name: 'Ada Boutique', legalForm: 'sarl' };

const client = (fetch: typeof globalThis.fetch) =>
  createApiClient({
    transport: createTransport({ baseUrl: '', fetch }),
    session: { accessToken: async () => 'token', renew: async () => null },
  });

describe('onboarding over HTTP', () => {
  it('starts a business with the form’s key, then asks in it', async () => {
    const { fetch, asked } = recordingFetch(
      json(201, {
        businessId: BUSINESS,
        tenantId: TENANT,
        mainBranchId: BRANCH,
        progress,
      }),
      json(200, { shared: [] }),
      json(200, progress),
      json(200, { chartCreated: true, fiscalYearOpened: null, progress }),
      new Response(null, { status: 204 }),
    );
    const api = client(fetch);
    const onboarding = httpOnboarding(api);
    await onboarding.startBusiness(request, 'form-key-1');
    await onboarding.checkRegistration({
      country: 'CM',
      registration: { niu: 'M000000000000A' },
    });
    await onboarding.progress(place);
    await onboarding.setUpBooks(place, { chart: { from: 'template' } });
    await httpCore(api).setHomeFocus(place, 'accountant');

    expect(asked.map((each) => `${each.init.method} ${each.url}`)).toEqual([
      'POST /v1/me/businesses',
      'POST /v1/me/registration-check',
      'GET /v1/onboarding',
      'POST /v1/onboarding/books',
      'PUT /v1/business/home-focus',
    ]);
    expect(asked[0]?.init.headers).toMatchObject({
      [IDEMPOTENCY_KEY_HEADER]: 'form-key-1',
    });
    // Starting one is before any business; the rest are in it.
    expect(asked[0]?.init.headers).not.toHaveProperty('x-business-id');
    for (const each of asked.slice(2))
      expect(each.init.headers).toMatchObject({ 'x-business-id': BUSINESS });
    expect(JSON.parse(String(asked[4]?.init.body))).toEqual({
      focus: 'accountant',
    });
  });
});

describe('the fake onboarding', () => {
  it('lists a business it starts, in setup, once for the same key', async () => {
    const core = new FakeCore();
    const onboarding = new FakeOnboarding(core);
    const first = await onboarding.startBusiness(
      { ...request, currency: 'XAF' },
      'key-1',
    );
    const again = await onboarding.startBusiness(request, 'key-1');
    expect(again.businessId).toBe(first.businessId);
    expect((await core.myBusinesses()).businesses).toEqual([
      expect.objectContaining({
        businessId: first.businessId,
        name: 'Ada Boutique',
        status: 'SETUP',
        isOwner: true,
        currency: 'XAF',
      }),
    ]);
    expect(first.progress.next).toBe('books');
  });

  it('sets the books up once, and keeps the Home focus on the business', async () => {
    const core = new FakeCore();
    const onboarding = new FakeOnboarding(core);
    const { businessId } = await onboarding.startBusiness(request, 'key-1');
    const at = { businessId };
    expect(
      (await onboarding.setUpBooks(at, { chart: { from: 'template' } }))
        .chartCreated,
    ).toBe(true);
    expect(
      (await onboarding.setUpBooks(at, { chart: { from: 'template' } }))
        .chartCreated,
    ).toBe(false);
    expect((await onboarding.progress(at)).next).toBe('products');
    await core.setHomeFocus(at, 'manager');
    expect((await core.access(at)).homeFocus).toBe('manager');
  });

  it('refuses as core does for a person with no strong factor', async () => {
    const onboarding = new FakeOnboarding(new FakeCore(), {
      strongFactor: false,
    });
    await expect(
      onboarding.startBusiness(request, 'key-1'),
    ).rejects.toMatchObject({
      problem: { code: 'IDENTITY_STRONG_FACTOR_REQUIRED' },
    });
  });
});
