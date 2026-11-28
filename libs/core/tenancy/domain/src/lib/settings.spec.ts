import { ok } from '@hk/platform/universal';
import { TENANCY_ERRORS } from './errors';
import {
  SETTING_RULES,
  applySettingPatch,
  changedSettingFields,
  isSettingKey,
  parseSettingPatch,
  resolveSetting,
  type SettingDefinition,
  type SettingLayer,
  type SettingPatch,
} from './settings';
import { TEST_ORDERS_SETTING } from './test-setting';

// The setting used here is made up for the tests.

const definition = TEST_ORDERS_SETTING;

const failureOf = (result: {
  ok: boolean;
  error?: { code: string; details: unknown };
}) => (result.ok ? null : result.error);

const patch = (
  set: Record<string, unknown> = {},
  clear: string[] = [],
): SettingPatch => ({ set, clear });

describe('setting rules', () => {
  it('are the ones the ADR records', () => {
    expect(SETTING_RULES).toEqual({ keyMaxLength: 80, valueMaxLength: 8000 });
  });
});

describe('isSettingKey', () => {
  it('accepts an owner, a dot and a name, in lower case', () => {
    for (const key of [
      'sales.preorders',
      'core.ledger',
      'pos.receipts.footer',
    ]) {
      expect(isSettingKey(key)).toBe(true);
    }
  });

  it('refuses anything else', () => {
    for (const key of [
      '',
      'preorders',
      'Sales.preorders',
      'sales.',
      '.preorders',
      'sales..preorders',
      'sales.pre-orders',
      'sales.preorders ',
      `sales.${'x'.repeat(80)}`,
      7,
      null,
    ]) {
      expect(isSettingKey(key)).toBe(false);
    }
  });
});

describe('resolveSetting', () => {
  it('gives the defaults when nothing was chosen', () => {
    expect(resolveSetting(definition, null, null)).toEqual({
      values: definition.defaults,
      sources: {
        enabled: 'default',
        reservation: 'default',
        expiryDays: 'default',
        minFirstPaymentPercent: 'default',
        ledgerMode: 'default',
      },
    });
  });

  it('lets the business’s choice win over the default, field by field', () => {
    const resolved = resolveSetting(
      definition,
      { reservation: 'never', expiryDays: 30 },
      null,
    );
    expect(resolved.values).toEqual({
      ...definition.defaults,
      reservation: 'never',
      expiryDays: 30,
    });
    expect(resolved.sources).toMatchObject({
      enabled: 'default',
      reservation: 'business',
      expiryDays: 'business',
    });
  });

  it('lets a branch’s override win over the business, and only for the fields it sets', () => {
    const resolved = resolveSetting(
      definition,
      { reservation: 'never', expiryDays: 30, minFirstPaymentPercent: '25' },
      { reservation: 'on_create' },
    );
    expect(resolved.values).toEqual({
      enabled: true,
      // The branch chose this.
      reservation: 'on_create',
      // The business's choices show through for the rest.
      expiryDays: 30,
      minFirstPaymentPercent: '25',
      ledgerMode: 'dimension',
    });
    expect(resolved.sources).toEqual({
      enabled: 'default',
      reservation: 'branch',
      expiryDays: 'business',
      minFirstPaymentPercent: 'business',
      ledgerMode: 'default',
    });
  });

  it('lets a branch override a default the business never touched', () => {
    const resolved = resolveSetting(definition, null, { enabled: false });
    expect(resolved.values.enabled).toBe(false);
    expect(resolved.sources.enabled).toBe('branch');
  });

  it('lets a branch choose false, zero and the empty string, which are values too', () => {
    const resolved = resolveSetting(
      definition,
      { enabled: true, minFirstPaymentPercent: '50' },
      { enabled: false, minFirstPaymentPercent: '0' },
    );
    expect(resolved.values).toMatchObject({
      enabled: false,
      minFirstPaymentPercent: '0',
    });
  });

  it('never reads a business-only field from a branch', () => {
    const resolved = resolveSetting(
      definition,
      { ledgerMode: 'self_balancing' },
      // Planted in storage: the resolver must not honour it.
      { ledgerMode: 'dimension' },
    );
    expect(resolved.values.ledgerMode).toBe('self_balancing');
    expect(resolved.sources.ledgerMode).toBe('business');
  });

  it('ignores a stored field the definition no longer has', () => {
    const resolved = resolveSetting(
      definition,
      { retired: 'x', reservation: 'never' } as SettingLayer,
      { alsoRetired: true } as SettingLayer,
    );
    expect(Object.keys(resolved.values).sort()).toEqual(
      Object.keys(definition.defaults).sort(),
    );
    expect(resolved.values.reservation).toBe('never');
  });
});

describe('parseSettingPatch', () => {
  it('sets a field given a value and clears a field given null', () => {
    expect(
      parseSettingPatch({
        reservation: 'never',
        enabled: false,
        expiryDays: null,
        skipped: undefined,
      }),
    ).toEqual({
      ok: true,
      value: {
        set: { reservation: 'never', enabled: false },
        clear: ['expiryDays'],
      },
    });
  });

  it('refuses nothing, and anything that is not a list of fields', () => {
    for (const input of [{}, { a: undefined }, null, undefined, 'x', 7, []]) {
      expect(failureOf(parseSettingPatch(input))?.code).toBe(
        TENANCY_ERRORS.SETTING_INVALID,
      );
    }
  });
});

describe('applySettingPatch', () => {
  it('adds the checked fields to what the layer already holds', () => {
    expect(
      applySettingPatch(
        definition,
        'business',
        { reservation: 'never' },
        patch({ expiryDays: 14, minFirstPaymentPercent: '10.5' }),
      ),
    ).toEqual({
      ok: true,
      value: {
        reservation: 'never',
        expiryDays: 14,
        minFirstPaymentPercent: '10.5',
      },
    });
  });

  it('replaces a field, and removes one that is cleared', () => {
    expect(
      applySettingPatch(
        definition,
        'branch',
        { reservation: 'never', expiryDays: 14 },
        patch({ reservation: 'on_create' }, ['expiryDays']),
      ),
    ).toEqual({ ok: true, value: { reservation: 'on_create' } });
  });

  it('can empty a layer, and clearing what is not there is fine', () => {
    expect(
      applySettingPatch(
        definition,
        'branch',
        { enabled: false },
        patch({}, ['enabled', 'expiryDays']),
      ),
    ).toEqual({ ok: true, value: {} });
  });

  it('refuses a value the definition does not accept', () => {
    for (const set of [
      { enabled: 'yes' },
      { reservation: 'sometimes' },
      { expiryDays: 0 },
      { expiryDays: 2.5 },
      // A percentage is a decimal string, never a number.
      { minFirstPaymentPercent: 25 },
      { minFirstPaymentPercent: '101' },
    ]) {
      expect(
        applySettingPatch(definition, 'business', null, patch(set)).ok,
      ).toBe(false);
    }
  });

  it('refuses a field the setting does not have, to set or to clear, without repeating its name', () => {
    for (const change of [patch({ smuggled: 1 }), patch({}, ['smuggled'])]) {
      const failure = failureOf(
        applySettingPatch(definition, 'business', null, change),
      );
      expect(failure?.code).toBe(TENANCY_ERRORS.SETTING_INVALID);
      expect(failure?.details).toEqual({ key: 'test.orders' });
    }
  });

  it('lets the business set a business-only field, and no branch touch it', () => {
    expect(
      applySettingPatch(
        definition,
        'business',
        null,
        patch({ ledgerMode: 'self_balancing' }),
      ),
    ).toEqual({ ok: true, value: { ledgerMode: 'self_balancing' } });
    for (const change of [
      patch({ ledgerMode: 'self_balancing' }),
      patch({}, ['ledgerMode']),
      patch({ enabled: false, ledgerMode: 'dimension' }),
    ]) {
      const failure = failureOf(
        applySettingPatch(definition, 'branch', null, change),
      );
      expect(failure?.code).toBe(TENANCY_ERRORS.SETTING_NOT_OVERRIDABLE);
      expect(failure?.details).toEqual({
        key: 'test.orders',
        field: 'ledgerMode',
      });
    }
  });

  it('drops a stored field the definition no longer has', () => {
    expect(
      applySettingPatch(
        definition,
        'business',
        { retired: 'x', reservation: 'never' } as SettingLayer,
        patch({ enabled: false }),
      ),
    ).toEqual({ ok: true, value: { enabled: false, reservation: 'never' } });
  });

  it('refuses a layer that would be too large to store', () => {
    const roomy: SettingDefinition<{ note: string }> = {
      key: 'test.notes',
      defaults: { note: '' },
      parse: (input) => ok(input as { note?: string }),
      permission: 'business:update',
    };
    expect(
      applySettingPatch(
        roomy,
        'business',
        null,
        patch({ note: 'x'.repeat(7000) }),
      ).ok,
    ).toBe(true);
    expect(
      failureOf(
        applySettingPatch(
          roomy,
          'business',
          null,
          patch({ note: 'x'.repeat(8000) }),
        ),
      )?.code,
    ).toBe(TENANCY_ERRORS.SETTING_INVALID);
  });
});

describe('changedSettingFields', () => {
  it('names the fields set, replaced or removed, in order', () => {
    expect(
      changedSettingFields(
        { reservation: 'never', expiryDays: 14, enabled: true },
        {
          reservation: 'on_create',
          enabled: true,
          minFirstPaymentPercent: '5',
        },
      ),
    ).toEqual(['expiryDays', 'minFirstPaymentPercent', 'reservation']);
    expect(changedSettingFields(null, { enabled: false })).toEqual(['enabled']);
    expect(
      changedSettingFields({ enabled: false }, { enabled: false }),
    ).toEqual([]);
  });
});
