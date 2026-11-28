import { DomainError, err, ok, type Result } from '@hk/platform/universal';
import type { SettingDefinition } from './settings';

/**
 * A made-up setting, FOR TESTS ONLY.
 *
 * Tenancy's tests must not depend on any real product's settings, so they
 * use this one. It is shaped like the plan's pre-order settings: a switch,
 * a choice from a list, a whole number that may be absent, a percentage
 * kept as a string, and one field that belongs to the business alone.
 */
export interface TestOrdersSetting {
  enabled: boolean;
  reservation: 'never' | 'on_create' | 'on_first_payment';
  /** Days before an order expires, or null for never. */
  expiryDays: number | null;
  /** A decimal as a string, from "0" to "100". */
  minFirstPaymentPercent: string;
  /** Business-only: how the books treat branches. */
  ledgerMode: 'dimension' | 'self_balancing';
}

const RESERVATIONS = ['never', 'on_create', 'on_first_payment'] as const;
const LEDGER_MODES = ['dimension', 'self_balancing'] as const;

const invalid = (field: string): DomainError =>
  new DomainError(
    'TEST_SETTING_INVALID',
    'A field of the setting is not valid.',
    {
      // The field's name is one of ours here, never the value.
      details: { field },
    },
  );

const parse = (
  input: Readonly<Record<string, unknown>>,
): Result<Partial<TestOrdersSetting>> => {
  const out: Partial<TestOrdersSetting> = {};
  for (const [field, value] of Object.entries(input)) {
    switch (field) {
      case 'enabled':
        if (typeof value !== 'boolean') return err(invalid(field));
        out.enabled = value;
        break;
      case 'reservation': {
        const found = RESERVATIONS.find((item) => item === value);
        if (!found) return err(invalid(field));
        out.reservation = found;
        break;
      }
      case 'expiryDays':
        if (
          typeof value !== 'number' ||
          !Number.isInteger(value) ||
          value < 1 ||
          value > 365
        ) {
          return err(invalid(field));
        }
        out.expiryDays = value;
        break;
      case 'minFirstPaymentPercent': {
        // A decimal string, never a JS number.
        if (
          typeof value !== 'string' ||
          !/^(100|[0-9]{1,2})(\.[0-9]{1,2})?$/.test(value)
        ) {
          return err(invalid(field));
        }
        if (Number.parseFloat(value) > 100) return err(invalid(field));
        out.minFirstPaymentPercent = value;
        break;
      }
      case 'ledgerMode': {
        const found = LEDGER_MODES.find((item) => item === value);
        if (!found) return err(invalid(field));
        out.ledgerMode = found;
        break;
      }
      default:
        return err(invalid('?'));
    }
  }
  return ok(out);
};

export const TEST_ORDERS_SETTING: SettingDefinition<TestOrdersSetting> = {
  key: 'test.orders',
  defaults: {
    enabled: true,
    reservation: 'on_first_payment',
    expiryDays: null,
    minFirstPaymentPercent: '0',
    ledgerMode: 'dimension',
  },
  parse,
  // A rule that spans fields: reserving stock when an order is created
  // makes no sense while orders are switched off.
  validate: (values) =>
    !values.enabled && values.reservation === 'on_create'
      ? err(invalid('reservation'))
      : ok(values),
  businessOnly: ['ledgerMode'],
  permission: 'business:update',
};
