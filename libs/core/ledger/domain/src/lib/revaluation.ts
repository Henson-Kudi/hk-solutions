import { accountById, accountWithRole } from '@hk/core/accounts/domain';
import type { SystemRole } from '@hk/country-packs/kernel';
import {
  Decimal,
  DomainError,
  err,
  minorUnitsOf,
  ok,
  parseCurrencyCode,
  parseLocalDate,
  type Result,
  type RoundingMode,
} from '@hk/platform/universal';
import { LEDGER_ERRORS } from './errors';
import {
  validateJournal,
  type JournalDraft,
  type JournalLine,
  type LedgerContext,
} from './journal';
import { judgePostingDate } from './periods';
import { netOf, type AccountTotal } from './totals';

/**
 * Revaluing what a business holds in foreign money.
 *
 * A receivable of 10 in foreign money was booked at the rate of its day.
 * At the end of a period it is worth 10 at that day's rate, and the books
 * must say so. The difference is an exchange gain or loss.
 *
 * Only money and amounts owed are revalued: receivables and payables
 * ("trade"), and cash, bank and wallets ("financial"). Which accounts are
 * which is told by their subtype, and the country's pack says which
 * subtypes belong to each.
 */

/**
 * The subtypes of the accounts that are revalued, by class, and how
 * (ADR 0118). The country's pack gives them.
 */
export interface RevaluationClasses {
  /** Customer and supplier balances: reversed the next day. */
  trade: readonly string[];
  /** Cash, bank and wallets: realised, never reversed. */
  financial: readonly string[];
  /** Loans owed or lent: their differences are financial; reversed the next day. */
  loans?: readonly string[];
  /**
   * Where the differences on what is owed (trade and loans) go. Left out,
   * `profit_or_loss`.
   */
  owed?: 'profit_or_loss' | 'conversion_difference';
  /** Subtypes held in foreign money that are not revalued, and why. */
  notRevalued?: readonly { subtype: string; reason: string }[];
}

/** An account held in foreign money that was not revalued, and why. */
export interface NotRevalued {
  accountId: string;
  currency: string;
  reason: string;
}

/** What a revaluation posts (ADR 0118). */
export interface RevaluationPlan {
  /** Dated the last day of the period: one per currency that needs one. */
  journals: JournalDraft[];
  /**
   * Dated the next day: what is owed put back at its historical cost, one
   * per currency that holds something owed. Money is never reversed.
   */
  reversals: JournalDraft[];
  /** What is held in foreign money and was deliberately left out. */
  notRevalued: NotRevalued[];
}

/**
 * Plans a revaluation by the country's rules: the journals at the period
 * end and the reversals of what is owed the next day (ADR 0118).
 *
 * ⚑ The contract of ADR 0118. Its failure-path tests are merged first,
 * marked `it.failing`; the implementation follows in its own PR.
 */
export const planRevaluationWithReversals = (
  totals: readonly AccountTotal[],
  input: {
    asOf: unknown;
    rates: unknown;
    requestId: string;
    classes: RevaluationClasses;
    rounding?: RoundingMode;
  },
  context: LedgerContext,
): Result<RevaluationPlan> => {
  void totals;
  void input;
  void context;
  throw new Error('Not built yet: ADR 0118.');
};

type FxClass = 'trade' | 'financial';

const ROLES: Record<FxClass, { gain: SystemRole; loss: SystemRole }> = {
  trade: { gain: 'fx.gain.trade', loss: 'fx.loss.trade' },
  financial: { gain: 'fx.gain.financial', loss: 'fx.loss.financial' },
};

/**
 * Plans the journals that bring balances in foreign money to a rate: one
 * per currency.
 *
 * For each account, branch and currency, the balance in foreign money times
 * the rate is what the books should show; what they show now is the
 * functional balance. The difference goes on the account, and the other
 * side to the gain or the loss account of its class, per branch. Gains and
 * losses are not netted against each other.
 *
 * `totals` is what every account holds through `asOf`, from the ledger.
 * Revaluing twice at the same rate changes nothing the second time: there
 * is no difference left.
 */
export const planRevaluation = (
  totals: readonly AccountTotal[],
  input: {
    /** The last day of a period. */
    asOf: unknown;
    /** One unit of each foreign currency in the functional currency. */
    rates: unknown;
    /** Makes the revaluation safe to ask for twice. */
    requestId: string;
    classes: RevaluationClasses;
    rounding?: RoundingMode;
  },
  context: LedgerContext,
): Result<JournalDraft[]> => {
  const invalid = (reason: string, subject: string | null = null) =>
    err(
      new DomainError(
        LEDGER_ERRORS.REVALUATION_INVALID,
        'The balances cannot be revalued this way.',
        { details: { reason, subject } },
      ),
    );
  if (typeof input.requestId !== 'string' || input.requestId.trim() === '') {
    return invalid('request_missing');
  }
  const asOf =
    typeof input.asOf === 'string' ? parseLocalDate(input.asOf) : null;
  if (!asOf || !asOf.ok) return invalid('date_invalid');
  const period = judgePostingDate(asOf.value, context).period;
  if (!period) {
    // Even with nothing to revalue: the date has to be one of the books'.
    return err(
      new DomainError(
        LEDGER_ERRORS.PERIOD_NOT_FOUND,
        'No period holds this date.',
      ),
    );
  }
  // A revaluation states the books at the end of a period.
  if (period.endDate !== asOf.value) return invalid('not_period_end');

  const functional = parseCurrencyCode(context.functionalCurrency);
  if (!functional.ok) return invalid('currency_invalid');
  const scale = minorUnitsOf(functional.value);
  const mode = input.rounding ?? 'HALF_EVEN';

  if (
    typeof input.rates !== 'object' ||
    input.rates === null ||
    Array.isArray(input.rates)
  ) {
    return invalid('rates_invalid');
  }
  const rates = new Map<string, Decimal>();
  for (const [currency, value] of Object.entries(input.rates)) {
    const code = parseCurrencyCode(currency);
    const rate = typeof value === 'string' ? Decimal.parse(value) : null;
    if (
      !code.ok ||
      !rate ||
      !rate.ok ||
      !rate.value.isPositive() ||
      // The books' own currency has no rate: it is worth itself.
      code.value === functional.value
    ) {
      return invalid('rates_invalid', currency);
    }
    rates.set(code.value, rate.value);
  }

  const classOf = (subtype: string): FxClass | null =>
    input.classes.trade.includes(subtype)
      ? 'trade'
      : input.classes.financial.includes(subtype)
        ? 'financial'
        : null;

  const drafts: JournalDraft[] = [];
  const currencies = [
    ...new Set(
      totals
        .map((total) => total.currency)
        .filter((currency) => currency !== functional.value),
    ),
  ].sort();

  for (const currency of currencies) {
    const lines: JournalLine[] = [];
    // The other side, by branch, class and direction.
    const counter = new Map<
      string,
      { branchId: string; role: SystemRole; gain: boolean; amount: Decimal }
    >();
    const ofCurrency = totals
      .filter((total) => total.currency === currency)
      .sort((a, b) =>
        `${a.accountId}|${a.branchId}|${a.contactId ?? ''}` <
        `${b.accountId}|${b.branchId}|${b.contactId ?? ''}`
          ? -1
          : 1,
      );
    for (const total of ofCurrency) {
      const account = accountById(context.chart, total.accountId);
      const fxClass = account ? classOf(account.subtype) : null;
      if (!account || !fxClass) continue;
      const held = Decimal.from(total.amountTxn);
      const booked = netOf(total);
      if (held.isZero() && booked.isZero()) continue;

      const rate = rates.get(currency);
      if (!rate) return invalid('rate_missing', currency);
      const difference = held.times(rate).round(scale, mode).minus(booked);
      if (difference.isZero()) continue;

      // Worth more than booked: a debit on the account, and a gain.
      const gain = difference.isPositive();
      const amount = difference.abs();
      lines.push({
        accountId: account.id,
        debit: gain ? amount.toFixed(scale) : '0',
        credit: gain ? '0' : amount.toFixed(scale),
        // Nothing changes in the foreign money itself.
        amountTxn: '0',
        branchId: total.branchId,
        // Each customer's or supplier's difference under their own name.
        ...(total.contactId === undefined
          ? {}
          : { contactId: total.contactId }),
      });
      const role = gain ? ROLES[fxClass].gain : ROLES[fxClass].loss;
      const key = `${total.branchId}|${role}`;
      const sum = counter.get(key);
      counter.set(key, {
        branchId: total.branchId,
        role,
        gain,
        amount: (sum?.amount ?? Decimal.ZERO).plus(amount),
      });
    }
    if (lines.length === 0) continue;

    for (const key of [...counter.keys()].sort()) {
      const side = counter.get(key);
      if (!side) continue;
      const account = accountWithRole(context.chart, side.role);
      if (!account) return invalid('role_unheld', side.role);
      lines.push({
        accountId: account.id,
        debit: side.gain ? '0' : side.amount.toFixed(scale),
        credit: side.gain ? side.amount.toFixed(scale) : '0',
        amountTxn: '0',
        branchId: side.branchId,
      });
    }

    const draft: JournalDraft = {
      journalType: 'FX',
      postingDate: asOf.value,
      documentDate: asOf.value,
      periodId: period.id,
      source: {
        product: 'core',
        documentType: 'fx.revaluation',
        documentId: asOf.value,
        eventId: `${input.requestId}:${currency}`,
      },
      currency,
      exchangeRate: (rates.get(currency) as Decimal).toString(),
      lines,
    };
    const checked = validateJournal(draft, context);
    if (!checked.ok) return checked;
    drafts.push(checked.value);
  }
  return ok(drafts);
};
