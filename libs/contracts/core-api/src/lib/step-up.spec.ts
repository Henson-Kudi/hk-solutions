import { CORE_ME_ROUTES } from './me';
import {
  CORE_STEP_UP_ACTIONS,
  startStepUpRequest,
  verifyStepUpRequest,
} from './step-up';

describe('core actions that need a step-up (ADR 0086, ADR 0087, ADR 0088)', () => {
  it('are adding and removing a passkey, turning on and removing the authenticator, setting the password, renewing backup codes, and adding or changing the phone number or email', () => {
    expect(
      CORE_STEP_UP_ACTIONS.map(({ action, method, route }) => ({
        action,
        method,
        route,
      })),
    ).toEqual([
      {
        action: 'core.passkeys.add',
        method: 'POST',
        route: CORE_ME_ROUTES.passkeys,
      },
      {
        action: 'core.passkeys.remove',
        method: 'DELETE',
        route: CORE_ME_ROUTES.passkey,
      },
      {
        action: 'core.authenticator.turn_on',
        method: 'POST',
        route: CORE_ME_ROUTES.authenticator,
      },
      {
        action: 'core.authenticator.remove',
        method: 'DELETE',
        route: CORE_ME_ROUTES.authenticator,
      },
      {
        action: 'core.password.change',
        method: 'PUT',
        route: CORE_ME_ROUTES.password,
      },
      {
        action: 'core.backup_codes.replace',
        method: 'POST',
        route: CORE_ME_ROUTES.backupCodes,
      },
      {
        action: 'core.identifier.change',
        method: 'PUT',
        route: CORE_ME_ROUTES.identifier,
      },
    ]);
  });

  it('are all on the account: they name no business and need no permission', () => {
    for (const entry of CORE_STEP_UP_ACTIONS) {
      expect({ scope: entry.scope, permission: entry.permission }).toEqual({
        scope: 'account',
        permission: null,
      });
    }
  });

  it('have names that are unique', () => {
    const names = CORE_STEP_UP_ACTIONS.map((entry) => entry.action);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('a request to start a step-up', () => {
  const valid = {
    action: 'core.passkeys.remove',
    idempotencyKey: 'remove-1',
    request: { params: { passkeyId: '0190a000-0000-7000-8000-000000000001' } },
  };

  it('takes the action, its key and its request, with no business for the account', () => {
    expect(startStepUpRequest.parse(valid)).toEqual({
      ...valid,
      request: { ...valid.request, query: {} },
    });
  });

  it.each([
    ['a key with a space', { ...valid, idempotencyKey: 'remove 1' }],
    ['no key', { ...valid, idempotencyKey: undefined }],
    ['a business that is not a UUID', { ...valid, businessId: 'shop' }],
    ['something more', { ...valid, extra: true }],
    [
      'a request too large to confirm',
      { ...valid, request: { body: { padding: 'x'.repeat(70_000) } } },
    ],
  ])('refuses %s', (_label, value) => {
    expect(startStepUpRequest.safeParse(value).success).toBe(false);
  });
});

describe('a proof', () => {
  it('is one of three kinds, each with what it needs', () => {
    expect(
      verifyStepUpRequest.safeParse({ factor: 'code', code: '123456' }).success,
    ).toBe(true);
    expect(
      verifyStepUpRequest.safeParse({
        factor: 'password_and_code',
        code: '123456',
      }).success,
    ).toBe(false);
    expect(
      verifyStepUpRequest.safeParse({ factor: 'pin', pin: '1' }).success,
    ).toBe(false);
    // A code from the app, or a backup code as written down.
    for (const code of ['123456', 'ABCDE-FGHJK']) {
      expect(
        verifyStepUpRequest.safeParse({ factor: 'authenticator', code })
          .success,
      ).toBe(true);
    }
    expect(
      verifyStepUpRequest.safeParse({
        factor: 'authenticator',
        response: {},
      }).success,
    ).toBe(false);
  });
});
