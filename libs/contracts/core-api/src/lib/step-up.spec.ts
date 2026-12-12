import { CORE_BILLING_ROUTES } from './billing';
import { CORE_LEDGER_ROUTES } from './ledger';
import { ALL_PERMISSIONS } from '@hk/contracts/permissions';
import { CORE_ME_ROUTES } from './me';
import { CORE_BUSINESS_ROUTES } from './business';
import { CORE_MEMBER_ROUTES } from './members';
import { CORE_ROLE_ROUTES } from './roles';
import {
  CORE_STEP_UP_ACTIONS,
  startStepUpRequest,
  verifyStepUpRequest,
} from './step-up';

describe('core actions that need a step-up (ADR 0086, ADR 0087, ADR 0088)', () => {
  it('are adding and removing a passkey, turning on and removing the authenticator, setting the password, renewing backup codes, adding or changing the phone number or email, changing a role, changing the role of a member, and removing a member', () => {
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
      {
        action: 'core.roles.update',
        method: 'PATCH',
        route: CORE_ROLE_ROUTES.role,
      },
      {
        action: 'core.members.change_role',
        method: 'PUT',
        route: CORE_MEMBER_ROUTES.role,
      },
      {
        action: 'core.members.remove',
        method: 'DELETE',
        route: CORE_MEMBER_ROUTES.member,
      },
      {
        action: 'core.business.change_legal_details',
        method: 'PATCH',
        route: CORE_BUSINESS_ROUTES.legalDetails,
      },
      {
        action: 'core.billing.cancel_subscription',
        method: 'POST',
        route: CORE_BILLING_ROUTES.cancel,
      },
      {
        action: 'core.periods.reopen',
        method: 'POST',
        route: CORE_LEDGER_ROUTES.reopen,
      },
    ]);
  });

  it('are on the account, under /me, and need no permission; or in a business, and name one', () => {
    for (const { action, scope, permission, route } of CORE_STEP_UP_ACTIONS) {
      const onAccount = route.startsWith('/me/');
      expect({ action, scope }).toEqual({
        action,
        scope: onAccount ? 'account' : 'business',
      });
      if (onAccount) expect(permission).toBeNull();
      else expect(ALL_PERMISSIONS).toContain(permission);
    }
    expect(
      CORE_STEP_UP_ACTIONS.filter(({ scope }) => scope === 'business').map(
        ({ action, permission }) => [action, permission],
      ),
    ).toEqual([
      ['core.roles.update', 'roles:manage'],
      ['core.members.change_role', 'members:update'],
      ['core.members.remove', 'members:remove'],
      ['core.business.change_legal_details', 'business:update'],
      ['core.billing.cancel_subscription', 'billing:manage'],
      ['core.periods.reopen', 'periods:reopen'],
    ]);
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
