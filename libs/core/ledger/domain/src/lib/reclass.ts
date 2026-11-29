import { accountById } from '@hk/core/accounts/domain';
import {
  Decimal,
  DomainError,
  err,
  minorUnitsOf,
  ok,
  parseCurrencyCode,
  parseLocalDate,
  type Result,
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
 * Moving the whole balance of one account to another.
 *
 * It is what happens when an account in use gains its first sub-account:
 * the account becomes a parent, a parent is not posted to, and so what it
 * held moves to the sub-account that takes it over (core/accounts). History
 * is not rewritten: journals are posted, dated the day of the move.
 */

/** The number of decimals an exchange rate is kept to. */
const RATE_SCALE = 10;

/**
 * Plans the journals that move an account's balance to another: one per
 * currency of document, with a pair of lines per branch, so each branch's
 * balance and each currency's amount arrive where they were.
 *
 * `totals` is what the account holds, from the ledger. An account that
 * holds nothing gives no journal.
 *
 * The account moved from may have just become a parent. These journals are
 * the one case where a line goes to an account with sub-accounts: to empty
 * it. Every other check a journal passes still applies, to both accounts.
 */
export const planReclass = (
  totals: readonly AccountTotal[],
  input: {
    fromAccountId: string;
    toAccountId: string;
    postingDate: unknown;
    /** Makes the move safe to ask for twice. */
    requestId: string;
  },
  context: LedgerContext,
): Result<JournalDraft[]> => {
  const invalid = (reason: string) =>
    err(
      new DomainError(
        LEDGER_ERRORS.RECLASS_INVALID,
        'The balance cannot be moved this way.',
        { details: { reason } },
      ),
    );
  if (input.fromAccountId === input.toAccountId) return invalid('same_account');
  if (typeof input.requestId !== 'string' || input.requestId.trim() === '') {
    return invalid('request_missing');
  }
  const date =
    typeof input.postingDate === 'string'
      ? parseLocalDate(input.postingDate)
      : null;
  if (!date || !date.ok) return invalid('date_invalid');
  const from = accountById(context.chart, input.fromAccountId);
  if (!from) return invalid('account_missing');
  if (totals.some((total) => total.accountId !== input.fromAccountId)) {
    return invalid('totals_of_another_account');
  }

  const functional = parseCurrencyCode(context.functionalCurrency);
  const scale = functional.ok ? minorUnitsOf(functional.value) : 0;
  const period = judgePostingDate(date.value, context).period;
  // The account being emptied takes these lines though it may be a parent.
  const emptying: LedgerContext = {
    ...context,
    chart: context.chart.map((account) =>
      account.id === from.id ? { ...account, isPostable: true } : account,
    ),
  };

  const drafts: JournalDraft[] = [];
  const currencies = [...new Set(totals.map((total) => total.currency))].sort();
  for (const currency of currencies) {
    const lines: JournalLine[] = [];
    let moved = Decimal.ZERO;
    let movedTxn = Decimal.ZERO;
    const ofCurrency = totals
      .filter((total) => total.currency === currency)
      // By branch, then contact: each customer's or supplier's share moves
      // under their own name.
      .sort((a, b) =>
        `${a.branchId}|${a.contactId ?? ''}` <
        `${b.branchId}|${b.contactId ?? ''}`
          ? -1
          : 1,
      );
    for (const total of ofCurrency) {
      const net = netOf(total);
      if (net.isZero()) continue;
      const txn = Decimal.from(total.amountTxn);
      // The documents' amount moves with the balance when the two agree in
      // sign; when they do not, it is left for a revaluation to settle.
      const agrees = txn.isZero() || txn.isPositive() === net.isPositive();
      const amount = net.abs().toFixed(scale);
      const debitSide = (accountId: string): JournalLine => ({
        accountId,
        debit: amount,
        credit: '0',
        amountTxn: agrees ? txn.abs().toString() : '0',
        branchId: total.branchId,
        ...(total.contactId === undefined
          ? {}
          : { contactId: total.contactId }),
      });
      const creditSide = (accountId: string): JournalLine => ({
        accountId,
        debit: '0',
        credit: amount,
        amountTxn: agrees ? txn.abs().negated().toString() : '0',
        branchId: total.branchId,
        ...(total.contactId === undefined
          ? {}
          : { contactId: total.contactId }),
      });
      // A debit balance leaves by a credit and arrives by a debit.
      if (net.isPositive()) {
        lines.push(
          creditSide(input.fromAccountId),
          debitSide(input.toAccountId),
        );
      } else {
        lines.push(
          debitSide(input.fromAccountId),
          creditSide(input.toAccountId),
        );
      }
      moved = moved.plus(net.abs());
      if (agrees) movedTxn = movedTxn.plus(txn.abs());
    }
    if (lines.length === 0) continue;

    const draft: JournalDraft = {
      journalType: 'GENERAL',
      postingDate: date.value,
      documentDate: date.value,
      periodId: period?.id ?? '',
      source: {
        product: 'core',
        documentType: 'account.reclass',
        documentId: input.toAccountId,
        eventId: `${input.requestId}:${currency}`,
      },
      currency,
      // What the balance was carried at, on average. Nothing is converted
      // by it: the lines carry both amounts.
      exchangeRate:
        currency === context.functionalCurrency || movedTxn.isZero()
          ? '1'
          : moved.dividedBy(movedTxn).round(RATE_SCALE).toString(),
      lines,
    };
    const checked = validateJournal(draft, emptying);
    if (!checked.ok) return checked;
    drafts.push(checked.value);
  }
  return ok(drafts);
};
