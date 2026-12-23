import { accountById, accountWithRole } from '@hk/core/accounts/domain';
import type { SystemRole } from '@hk/country-packs/kernel';
import {
  Decimal,
  DomainError,
  addDays,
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

/** Which side of the books a difference is booked against. */
type FxClass = 'trade' | 'financial' | 'loans';

/** Where the other side of a difference goes, by class, under `profit_or_loss`. */
const RESULT_ROLES: Record<FxClass, { gain: SystemRole; loss: SystemRole }> = {
  trade: { gain: 'fx.gain.trade', loss: 'fx.loss.trade' },
  financial: { gain: 'fx.gain.financial', loss: 'fx.loss.financial' },
  loans: { gain: 'fx.gain.financial', loss: 'fx.loss.financial' },
};

/**
 * Where the other side goes under `conversion_difference` (SYSCOHADA, AUDCIF
 * Art. 54): by whether the account is owed to the business or by it.
 */
const CONVERSION_ROLES = {
  receivables: {
    gain: 'fx.unrealised.gain.receivables',
    loss: 'fx.unrealised.loss.receivables',
  },
  payables: {
    gain: 'fx.unrealised.gain.payables',
    loss: 'fx.unrealised.loss.payables',
  },
} as const satisfies Record<string, { gain: SystemRole; loss: SystemRole }>;

/** A probable loss takes a provision of the same amount (Art. 54). */
const PROVISION: SystemRole = 'fx.loss.provision';
const PROVISION_CHARGE: SystemRole = 'fx.loss.provision.charge';

/** A line, and whether it is reversed the next day. */
interface PlannedLine {
  line: JournalLine;
  reversed: boolean;
}

/** The other side of the differences, summed by branch, role and direction. */
interface CounterSide {
  branchId: string;
  role: SystemRole;
  /** A debit on the role's account, or a credit. */
  debit: boolean;
  reversed: boolean;
  amount: Decimal;
}

/**
 * Plans a revaluation by the country's rules (ADR 0118): the journals at
 * the period end, one per currency, and the reversals of what is owed the
 * next day.
 *
 * For each account, branch, contact and currency, the balance in foreign
 * money times the rate is what the books should show; what they show now
 * is the functional balance. The difference goes on the account.
 *
 * - Cash, bank and wallets (`financial`): the other side to the exchange
 *   gain or loss. Realised: never reversed.
 * - What is owed (`trade`, `loans`), under `profit_or_loss`: to the gain or
 *   loss of its class. Reversed the next day.
 * - What is owed under `conversion_difference` (trade only): to the
 *   conversion difference of a receivable or a payable, never to the
 *   result; a probable loss also takes a provision of the same amount.
 *   Reversed the next day.
 *
 * Gains are not netted against losses, and a reversed amount is never on
 * the same line as one that is not. What the pack leaves out is listed,
 * and asks for no rate. `totals` is what every account holds through
 * `asOf`, from the ledger: revaluing twice at the same rate plans nothing
 * the second time.
 */
export const planRevaluationWithReversals = (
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
): Result<RevaluationPlan> => {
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
  const nextDay = addDays(asOf.value, 1);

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

  const { classes } = input;
  const owed = classes.owed ?? 'profit_or_loss';
  const classOf = (subtype: string): FxClass | null =>
    classes.trade.includes(subtype)
      ? 'trade'
      : classes.financial.includes(subtype)
        ? 'financial'
        : (classes.loans ?? []).includes(subtype)
          ? 'loans'
          : null;
  const leftOut = new Map(
    (classes.notRevalued ?? []).map((item) => [item.subtype, item.reason]),
  );

  const notRevalued = new Map<string, NotRevalued>();
  const journals: JournalDraft[] = [];
  const reversals: JournalDraft[] = [];
  const currencies = [
    ...new Set(
      totals
        .map((total) => total.currency)
        .filter((currency) => currency !== functional.value),
    ),
  ].sort();

  for (const currency of currencies) {
    const planned: PlannedLine[] = [];
    const counter = new Map<string, CounterSide>();
    const addCounter = (side: Omit<CounterSide, 'amount'>, amount: Decimal) => {
      const key = `${side.branchId}|${side.role}|${side.debit ? 'D' : 'C'}|${side.reversed ? 1 : 0}`;
      const sum = counter.get(key);
      counter.set(key, {
        ...side,
        amount: (sum?.amount ?? Decimal.ZERO).plus(amount),
      });
    };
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
      if (!account) continue;
      const held = Decimal.from(total.amountTxn);
      const booked = netOf(total);
      if (held.isZero() && booked.isZero()) continue;

      const reason = leftOut.get(account.subtype);
      if (reason !== undefined) {
        // Listed, never passed over in silence; no rate is asked for it.
        notRevalued.set(`${account.id}|${currency}`, {
          accountId: account.id,
          currency,
          reason,
        });
        continue;
      }
      const fxClass = classOf(account.subtype);
      if (!fxClass) continue;

      const rate = rates.get(currency);
      if (!rate) return invalid('rate_missing', currency);
      const difference = held.times(rate).round(scale, mode).minus(booked);
      if (difference.isZero()) continue;

      // Worth more than booked: a debit on the account, and a gain.
      const gain = difference.isPositive();
      const amount = difference.abs();
      // Money is realised; what is owed is put back the next day.
      const reversed = fxClass !== 'financial';
      planned.push({
        reversed,
        line: {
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
        },
      });

      const branchId = total.branchId;
      if (fxClass === 'financial' || owed === 'profit_or_loss') {
        const roles = RESULT_ROLES[fxClass];
        addCounter(
          {
            branchId,
            role: gain ? roles.gain : roles.loss,
            debit: !gain,
            reversed,
          },
          amount,
        );
        continue;
      }
      // A conversion difference is kept for customer and supplier
      // balances; the pack has no accounts for loans this way.
      if (fxClass === 'loans')
        return invalid('loans_unsupported', account.subtype);
      const roles =
        account.type === 'ASSET'
          ? CONVERSION_ROLES.receivables
          : CONVERSION_ROLES.payables;
      addCounter(
        {
          branchId,
          role: gain ? roles.gain : roles.loss,
          debit: !gain,
          reversed,
        },
        amount,
      );
      if (!gain) {
        addCounter(
          { branchId, role: PROVISION_CHARGE, debit: true, reversed },
          amount,
        );
        addCounter(
          { branchId, role: PROVISION, debit: false, reversed },
          amount,
        );
      }
    }
    if (planned.length === 0) continue;

    for (const key of [...counter.keys()].sort()) {
      const side = counter.get(key);
      if (!side) continue;
      const account = accountWithRole(context.chart, side.role);
      if (!account) return invalid('role_unheld', side.role);
      planned.push({
        reversed: side.reversed,
        line: {
          accountId: account.id,
          debit: side.debit ? side.amount.toFixed(scale) : '0',
          credit: side.debit ? '0' : side.amount.toFixed(scale),
          amountTxn: '0',
          branchId: side.branchId,
        },
      });
    }

    const rate = (rates.get(currency) as Decimal).toString();
    const journal = validateJournal(
      {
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
        exchangeRate: rate,
        lines: planned.map((entry) => entry.line),
      },
      context,
    );
    if (!journal.ok) return journal;
    journals.push(journal.value);

    const toReverse = planned.filter((entry) => entry.reversed);
    if (toReverse.length === 0) continue;
    const nextPeriod = judgePostingDate(nextDay, context).period;
    if (!nextPeriod) {
      // The application opens the next fiscal year before planning.
      return err(
        new DomainError(
          LEDGER_ERRORS.PERIOD_NOT_FOUND,
          'No period holds the day after the revaluation.',
        ),
      );
    }
    const reversal = validateJournal(
      {
        journalType: 'FX',
        postingDate: nextDay,
        documentDate: nextDay,
        periodId: nextPeriod.id,
        source: {
          product: 'core',
          documentType: 'fx.revaluation.reversal',
          documentId: asOf.value,
          eventId: `${input.requestId}:${currency}:reversal`,
        },
        currency,
        exchangeRate: rate,
        // Line for line, each side swapped.
        lines: toReverse.map(({ line }) => ({
          ...line,
          debit: line.credit,
          credit: line.debit,
        })),
      },
      context,
    );
    if (!reversal.ok) return reversal;
    reversals.push(reversal.value);
  }
  return ok({
    journals,
    reversals,
    notRevalued: [...notRevalued.values()].sort((a, b) =>
      `${a.accountId}|${a.currency}` < `${b.accountId}|${b.currency}` ? -1 : 1,
    ),
  });
};

/**
 * The journals at the period end of `planRevaluationWithReversals`,
 * without the reversals. Kept for what only needs those.
 */
export const planRevaluation = (
  totals: readonly AccountTotal[],
  input: {
    asOf: unknown;
    rates: unknown;
    requestId: string;
    classes: RevaluationClasses;
    rounding?: RoundingMode;
  },
  context: LedgerContext,
): Result<JournalDraft[]> => {
  const plan = planRevaluationWithReversals(totals, input, context);
  return plan.ok ? ok(plan.value.journals) : plan;
};
