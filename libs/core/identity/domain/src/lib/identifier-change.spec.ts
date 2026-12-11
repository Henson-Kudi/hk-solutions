import {
  IDENTIFIER_CHANGE_RULES,
  identifierChangeSettlesAt,
  isUnsettled,
  secondsUntilSettled,
  type IdentifierChange,
} from './identifier-change';

const DAY = 24 * 60 * 60 * 1000;
const MADE = new Date('2026-12-12T10:00:00.000Z');
const at = (ms: number) => new Date(MADE.getTime() + ms);

const change = (
  overrides: Partial<IdentifierChange> = {},
): IdentifierChange => ({
  id: '018f2c3a-7b1e-7000-8000-000000000001',
  userId: '018f2c3a-7b1e-7000-8000-000000000002',
  kind: 'phone',
  oldValue: '+237600000001',
  newValue: '+237600000002',
  cancelTokenHash: 'a'.repeat(64),
  status: 'made',
  madeAt: MADE.toISOString(),
  settlesAt: identifierChangeSettlesAt(MADE),
  cancelledAt: null,
  ...overrides,
});

describe('a change of phone number or email (ADR 0087, ADR 0092)', () => {
  it('binds for seven days, as ADR 0087 decided', () => {
    expect(IDENTIFIER_CHANGE_RULES.settleSeconds).toBe(7 * 24 * 60 * 60);
    expect(identifierChangeSettlesAt(MADE)).toBe(at(7 * DAY).toISOString());
  });

  it('binds until the instant it settles, and not from then on', () => {
    expect(isUnsettled(change(), MADE)).toBe(true);
    expect(isUnsettled(change(), at(7 * DAY - 1))).toBe(true);
    expect(isUnsettled(change(), at(7 * DAY))).toBe(false);
  });

  it('no longer binds once cancelled, even inside the seven days', () => {
    expect(
      isUnsettled(
        change({ status: 'cancelled', cancelledAt: at(DAY).toISOString() }),
        at(DAY),
      ),
    ).toBe(false);
  });

  it('says how long is left, rounded up, and never less than nothing', () => {
    expect(secondsUntilSettled(change(), at(7 * DAY - 1500))).toBe(2);
    expect(secondsUntilSettled(change(), at(8 * DAY))).toBe(0);
  });
});
