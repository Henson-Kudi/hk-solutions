import { PRODUCT_KEYS } from '@hk/contracts/product-manifest';
import {
  ADMISSION_REFUSALS,
  CORE_GATEWAY_ROUTES,
  CORE_PUBLIC_ROUTES,
  CORE_SERVICE,
  GATEWAY_FORWARD_SCOPE,
  GATEWAY_SCOPES,
  GATEWAY_SERVICE,
  admission,
  admissionRequest,
  authenticateSessionRequest,
  authenticatedSession,
  routeKind,
  routeProduct,
} from './gateway';

const USER = '018f2c3a-7b1e-7000-8000-000000000001';
const SESSION = '018f2c3a-7b1e-7000-8000-000000000002';
const TENANT = '018f2c3a-7b1e-7000-8000-00000000000a';
const BUSINESS = '018f2c3a-7b1e-7000-8000-0000000000a1';
const BRANCH = '018f2c3a-7b1e-7000-8000-0000000000b1';

/** The form of a scope, as @hk/platform/internal-auth requires it. */
const SCOPE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*:[a-z][a-z0-9_-]*$/;

describe('what the gateway asks core', () => {
  it('is addressed to core, by the gateway', () => {
    expect(CORE_SERVICE).toBe('core');
    expect(GATEWAY_SERVICE).toBe('gateway');
  });

  it('has a scope of the right form for each question, and no two the same', () => {
    const scopes = Object.values(GATEWAY_SCOPES);

    for (const scope of scopes) {
      expect(scope).toMatch(SCOPE);
    }
    expect(new Set(scopes).size).toBe(scopes.length);
  });

  it('forwards a public request with a scope of its own, which is no question (ADR 0079)', () => {
    expect(GATEWAY_FORWARD_SCOPE).toMatch(SCOPE);
    expect(Object.values(GATEWAY_SCOPES)).not.toContain(GATEWAY_FORWARD_SCOPE);
  });

  it('has a route for each question, under /internal', () => {
    expect(Object.keys(CORE_GATEWAY_ROUTES).sort()).toEqual(
      Object.keys(GATEWAY_SCOPES).sort(),
    );
    for (const route of Object.values(CORE_GATEWAY_ROUTES)) {
      expect(route).toMatch(/^\/internal\/[a-z/-]+$/);
    }
  });
});

describe('the refusals of an admission', () => {
  it('are the seven of the five questions, each with the status the client gets', () => {
    expect(ADMISSION_REFUSALS).toEqual({
      IDENTITY_SESSION_INVALID: 401,
      IDENTITY_STRONG_FACTOR_REQUIRED: 403,
      IDENTITY_ACCESS_DENIED: 403,
      TENANCY_BUSINESS_IN_SETUP: 403,
      TENANCY_BRANCH_NOT_FOUND: 404,
      PRODUCT_NOT_ENABLED: 402,
      PRODUCT_READ_ONLY: 402,
    });
  });

  it('have no code that core also answers for a reason of its own', () => {
    // Core answers these to the gateway itself: a bad service token, a
    // missing scope, a bad question, a route that is not there. None may be
    // passed on to a client as if it were about the client.
    for (const code of [
      'UNAUTHENTICATED',
      'PERMISSION_DENIED',
      'REQUEST_INVALID',
      'NOT_FOUND',
    ]) {
      expect(Object.keys(ADMISSION_REFUSALS)).not.toContain(code);
    }
  });
});

describe("core's own public routes", () => {
  it('are prefixes as a manifest writes them, each once, and none a product’s', () => {
    const prefixes = CORE_PUBLIC_ROUTES.map(({ prefix }) => prefix);
    for (const prefix of prefixes) {
      expect(prefix).toMatch(/^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/);
      // A product is known by its key: core may not take one.
      expect(
        PRODUCT_KEYS.map((key) => `/${key.replaceAll('_', '-')}`),
      ).not.toContain(prefix);
    }
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });

  it('each say what they need: public, account or business (ADR 0079)', () => {
    for (const { kind } of CORE_PUBLIC_ROUTES) {
      expect(routeKind.options).toContain(kind);
    }
    expect(routeKind.options).toEqual(['public', 'account', 'business']);
  });
});

describe('whose session is this?', () => {
  it('takes an access token and nothing else', () => {
    expect(authenticateSessionRequest.parse({ accessToken: 'hka_x' })).toEqual({
      accessToken: 'hka_x',
    });
    for (const bad of [
      {},
      { accessToken: '' },
      { accessToken: 42 },
      { accessToken: 'x'.repeat(513) },
      { accessToken: 'hka_x', userId: USER },
    ]) {
      expect(authenticateSessionRequest.safeParse(bad).success).toBe(false);
    }
  });

  it('answers with who, which session, how they signed in and until when', () => {
    const answer = {
      userId: USER,
      sessionId: SESSION,
      method: 'otp',
      signedInAt: '2026-12-04T09:00:00.000Z',
      accessExpiresAt: '2026-12-04T09:15:00.000Z',
      setupOnly: false,
    };

    expect(authenticatedSession.parse(answer)).toEqual(answer);
    expect(
      authenticatedSession.safeParse({ ...answer, method: 'magic' }).success,
    ).toBe(false);
    expect(
      authenticatedSession.safeParse({ ...answer, userId: 'ada' }).success,
    ).toBe(false);
  });
});

describe('an answer of core', () => {
  const session = {
    userId: USER,
    sessionId: SESSION,
    method: 'password',
    signedInAt: '2026-12-04T09:00:00.000Z',
    accessExpiresAt: '2026-12-04T09:15:00.000Z',
    setupOnly: true,
  };
  const admitted = {
    userId: USER,
    sessionId: SESSION,
    tenantId: TENANT,
    businessId: BUSINESS,
    branchId: null,
    isOwner: false,
    permissions: [],
    accessExpiresAt: '2026-12-04T09:15:00.000Z',
  };

  it.each(Object.keys(session))(
    'about a session is not one without its %s',
    (field) => {
      const rest = Object.fromEntries(
        Object.entries(session).filter(([key]) => key !== field),
      );

      expect(authenticatedSession.safeParse(session).success).toBe(true);
      expect(authenticatedSession.safeParse(rest).success).toBe(false);
    },
  );

  it.each(Object.keys(admitted))(
    'about an admission is not one without its %s',
    (field) => {
      const rest = Object.fromEntries(
        Object.entries(admitted).filter(([key]) => key !== field),
      );

      expect(admission.safeParse(admitted).success).toBe(true);
      expect(admission.safeParse(rest).success).toBe(false);
    },
  );
});

describe('may this request go through?', () => {
  const request = {
    accessToken: 'hka_x',
    businessId: BUSINESS,
    product: 'sales',
    mode: 'write',
  };

  it('takes the token, the business, the product and whether the request writes', () => {
    expect(admissionRequest.parse(request)).toEqual(request);
  });

  it('takes a branch, or none', () => {
    expect(
      admissionRequest.parse({ ...request, branchId: BRANCH }).branchId,
    ).toBe(BRANCH);
    expect(
      admissionRequest.parse({ ...request, branchId: null }).branchId,
    ).toBe(null);
    expect(admissionRequest.parse(request).branchId).toBeUndefined();
  });

  it('knows every product, and core for core’s own routes', () => {
    expect([...routeProduct.options].sort()).toEqual(
      ['core', ...PRODUCT_KEYS].sort(),
    );
    for (const product of ['core', ...PRODUCT_KEYS]) {
      expect(admissionRequest.safeParse({ ...request, product }).success).toBe(
        true,
      );
    }
  });

  it.each([
    ['no business', { businessId: undefined }],
    ['a business that is not an id', { businessId: 'ada-boutique' }],
    ['a branch that is not an id', { branchId: 'main' }],
    ['a product that does not exist', { product: 'astrology' }],
    ['no mode', { mode: undefined }],
    ['a mode that is neither read nor write', { mode: 'delete' }],
    ['an empty token', { accessToken: '' }],
    ['a field the contract does not have', { isOwner: true }],
  ])('refuses %s', (_case, change) => {
    expect(admissionRequest.safeParse({ ...request, ...change }).success).toBe(
      false,
    );
  });

  it('answers with what the gateway puts in the token it mints', () => {
    const answer = {
      userId: USER,
      sessionId: SESSION,
      tenantId: TENANT,
      businessId: BUSINESS,
      branchId: null,
      isOwner: true,
      permissions: ['accounts:view', 'invoices:issue'],
      accessExpiresAt: '2026-12-04T09:15:00.000Z',
    };

    expect(admission.parse(answer)).toEqual(answer);
    expect(admission.parse({ ...answer, branchId: BRANCH }).branchId).toBe(
      BRANCH,
    );
    expect(admission.safeParse({ ...answer, tenantId: 'acme' }).success).toBe(
      false,
    );
    expect(
      admission.safeParse({ ...answer, permissions: 'accounts:view' }).success,
    ).toBe(false);
  });
});
