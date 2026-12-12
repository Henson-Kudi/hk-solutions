import {
  ONBOARDING_ERRORS,
  ONBOARDING_STEPS,
  firstFiscalYearStart,
  progressOf,
  type OnboardingFacts,
} from './onboarding';

const facts = (overrides: Partial<OnboardingFacts> = {}): OnboardingFacts => ({
  hasPasskey: true,
  hasAuthenticator: false,
  status: 'SETUP',
  setupStepsDone: [],
  hasChart: false,
  hasFiscalYear: false,
  hasSubscription: false,
  ...overrides,
});

/** Each step as "key: done" or "key: todo". */
const summary = (input: OnboardingFacts): string[] =>
  progressOf(input).steps.map(
    (step) => `${step.key}: ${step.done ? 'done' : 'todo'}`,
  );

describe('progressOf', () => {
  it('lists the steps in the order a person is led through them', () => {
    expect(progressOf(facts()).steps.map((step) => step.key)).toEqual([
      ...ONBOARDING_STEPS,
    ]);
  });

  it('starts a new business at its books', () => {
    const progress = progressOf(facts());
    expect(summary(facts())).toEqual([
      'security: done',
      'business: done',
      'books: todo',
      'products: todo',
    ]);
    expect(progress.next).toBe('books');
    expect(progress.complete).toBe(false);
  });

  it.each([
    [{ hasPasskey: true, hasAuthenticator: false }, true],
    [{ hasPasskey: false, hasAuthenticator: true }, true],
    [{ hasPasskey: false, hasAuthenticator: false }, false],
  ])('counts security done with either factor: %j', (held, done) => {
    const progress = progressOf(facts(held));
    expect(progress.steps[0]).toEqual({
      key: 'security',
      done,
      parts: {
        passkey: held.hasPasskey,
        authenticator: held.hasAuthenticator,
      },
    });
    expect(progress.next).toBe(done ? 'books' : 'security');
  });

  it('counts the books done only with a chart, a fiscal year and the step marked', () => {
    const whole = {
      hasChart: true,
      hasFiscalYear: true,
      setupStepsDone: ['chart'],
    };
    expect(progressOf(facts(whole)).steps[2]).toEqual({
      key: 'books',
      done: true,
      parts: { chart: true, fiscalYear: true, marked: true },
    });
    for (const missing of [
      { hasChart: false },
      { hasFiscalYear: false },
      { setupStepsDone: [] },
    ]) {
      const progress = progressOf(facts({ ...whole, ...missing }));
      expect(progress.steps[2]?.done).toBe(false);
      expect(progress.next).toBe('books');
    }
  });

  it('counts the products done only with a subscription and the step marked', () => {
    expect(
      progressOf(facts({ hasSubscription: true, setupStepsDone: ['products'] }))
        .steps[3],
    ).toEqual({
      key: 'products',
      done: true,
      parts: { subscription: true, marked: true },
    });
    // Marked, with no subscription behind it: not done.
    expect(
      progressOf(facts({ setupStepsDone: ['products'] })).steps[3],
    ).toEqual({
      key: 'products',
      done: false,
      parts: { subscription: false, marked: true },
    });
  });

  it('shows which parts of an interrupted step are there', () => {
    // The chart was created, and the request failed before the year was opened.
    expect(progressOf(facts({ hasChart: true })).steps[2]?.parts).toEqual({
      chart: true,
      fiscalYear: false,
      marked: false,
    });
    // The subscription started, and the step was not marked.
    expect(progressOf(facts({ hasSubscription: true })).steps[3]).toEqual({
      key: 'products',
      done: false,
      parts: { subscription: true, marked: false },
    });
  });

  it('moves on to the products once the books are done', () => {
    const progress = progressOf(
      facts({ hasChart: true, hasFiscalYear: true, setupStepsDone: ['chart'] }),
    );
    expect(progress.next).toBe('products');
    expect(progress.complete).toBe(false);
  });

  it('takes the steps in either order', () => {
    const progress = progressOf(
      facts({ hasSubscription: true, setupStepsDone: ['products'] }),
    );
    expect(
      summary(facts({ hasSubscription: true, setupStepsDone: ['products'] })),
    ).toEqual([
      'security: done',
      'business: done',
      'books: todo',
      'products: done',
    ]);
    expect(progress.next).toBe('books');
  });

  it('is complete when the business is open, which tenancy decides', () => {
    const done = facts({
      status: 'ACTIVE',
      setupStepsDone: ['chart', 'products'],
      hasChart: true,
      hasFiscalYear: true,
      hasSubscription: true,
    });
    expect(progressOf(done)).toMatchObject({ next: null, complete: true });
    // Every step done is not the same thing as open: the status says.
    expect(progressOf({ ...done, status: 'SETUP' }).complete).toBe(false);
  });
});

describe('firstFiscalYearStart', () => {
  const start = (today: unknown, startMonth: unknown) => {
    const result = firstFiscalYearStart({ today, startMonth });
    return result.ok
      ? result.value
      : `${result.error.code} ${String(result.error.details?.['field'])}`;
  };

  it('is the first day of the fiscal year that holds today', () => {
    // A calendar year.
    expect(start('2027-03-10', 1)).toBe('2027-01-01');
    expect(start('2027-01-01', 1)).toBe('2027-01-01');
    expect(start('2027-12-31', 1)).toBe('2027-01-01');
    // July to June: March 2027 is in the year that began in July 2026.
    expect(start('2027-03-10', 7)).toBe('2026-07-01');
    expect(start('2027-06-30', 7)).toBe('2026-07-01');
    expect(start('2027-07-01', 7)).toBe('2027-07-01');
    // December to November.
    expect(start('2027-11-30', 12)).toBe('2026-12-01');
    expect(start('2027-12-01', 12)).toBe('2027-12-01');
  });

  it.each([
    ['a date that is not one', '2027-02-30', 1, 'today'],
    ['no date', undefined, 1, 'today'],
    ['a date that is not text', 20270310, 1, 'today'],
    ['month 0', '2027-03-10', 0, 'startMonth'],
    ['month 13', '2027-03-10', 13, 'startMonth'],
    ['half a month', '2027-03-10', 1.5, 'startMonth'],
    ['a month given as text', '2027-03-10', '1', 'startMonth'],
  ])('refuses %s', (_what, today, month, field) => {
    expect(start(today, month)).toBe(
      `${ONBOARDING_ERRORS.FIELD_INVALID} ${field}`,
    );
  });
});
