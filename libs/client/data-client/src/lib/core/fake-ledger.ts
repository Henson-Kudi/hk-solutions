import type {
  JournalView,
  OpeningBalancesPosted,
  OpeningBalancesView,
  PostOpeningBalancesRequest,
  PostStartingMoneyRequest,
  StartingMoneyPosted,
  StartingMoneyView,
} from '@hk/contracts/core-api';
import { Decimal } from '@hk/platform/universal';
import type { Place } from '../api-client';
import { ApiProblem } from '../errors';
import type { LedgerPort } from './ledger-port';

const ID = (n: number) =>
  `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

export interface FakeLedgerOptions {
  /** The business's today: a later date is refused. */
  readonly today?: string;
  /** Where capital goes: the account of the ownership's capital role. */
  readonly capitalAccountId?: string;
  /** What the business owes its owners for the costs they paid. */
  readonly owedAccountId?: string;
  /** The currency the journal is kept in. */
  readonly currency?: string;
  /**
   * The income and expense accounts, by id, and the first day of each
   * fiscal year ("2027-01-01"): an opening on such a day refuses them.
   */
  readonly resultAccountIds?: readonly string[];
  readonly yearStarts?: readonly string[];
}

interface HeldOpening {
  journal: JournalView;
  replacements: number;
  request: PostOpeningBalancesRequest;
}

/** What an opening records, whatever it replaces: the same twice posts nothing. */
const balancesOf = (request: PostOpeningBalancesRequest) =>
  JSON.stringify([request.asOf, request.lines, request.difference]);

/** What a request records, whatever it replaces: the same twice posts nothing. */
const figuresOf = (request: PostStartingMoneyRequest) =>
  JSON.stringify([request.date, request.capital, request.costs]);

interface Held {
  journal: JournalView;
  replacements: number;
  request: PostStartingMoneyRequest;
}

/**
 * Core's starting money for the screens' tests and stories, in memory,
 * with its rules (ADR 0142): something to record, no account twice in a
 * list, not after today; the same figures again post nothing; other
 * figures name what they replace, once.
 */
export class FakeLedger implements LedgerPort {
  /** The methods called, in order. */
  readonly calls: (keyof LedgerPort)[] = [];
  /** The requests that were posted, as they came. */
  readonly posted: PostStartingMoneyRequest[] = [];
  private readonly held = new Map<string, Held>();
  private readonly byKey = new Map<string, StartingMoneyPosted>();
  private readonly openings = new Map<string, HeldOpening>();
  private readonly openingByKey = new Map<string, OpeningBalancesPosted>();
  /** The opening balances that were sent and posted, as they came. */
  readonly openingsPosted: PostOpeningBalancesRequest[] = [];
  private next = 1;
  /** Set to refuse the next request, once, with this problem. */
  refuseNext: { status: number; code: string } | null = null;

  constructor(private readonly options: FakeLedgerOptions = {}) {}

  async startingMoney(place: Place): Promise<StartingMoneyView> {
    this.calls.push('startingMoney');
    const held = this.held.get(place.businessId);
    return {
      startingMoney:
        held === undefined
          ? null
          : {
              journal: held.journal,
              replacements: held.replacements,
              mayReplace: held.replacements === 0,
            },
    };
  }

  async postStartingMoney(
    place: Place,
    request: PostStartingMoneyRequest,
    idempotencyKey: string,
  ): Promise<StartingMoneyPosted> {
    this.calls.push('postStartingMoney');
    const again = this.byKey.get(idempotencyKey);
    if (again !== undefined) return again;
    const refusal = this.refuseNext;
    if (refusal !== null) {
      this.refuseNext = null;
      throw new ApiProblem(refusal);
    }
    const invalid = (reason: string) =>
      new ApiProblem({
        status: 422,
        code: 'LEDGER_STARTING_MONEY_INVALID',
        details: { reason },
      });
    if (request.capital.length === 0 && request.costs.length === 0)
      throw invalid('nothing');
    const today = this.options.today;
    if (today !== undefined && request.date > today)
      throw invalid('date_in_future');
    for (const list of [request.capital, request.costs]) {
      const seen = new Set(list.map((l) => `${l.accountId}|${l.branchId}`));
      if (seen.size !== list.length) throw invalid('line_repeated');
    }

    const current = this.held.get(place.businessId);
    if (current !== undefined) {
      if (figuresOf(current.request) === figuresOf(request)) {
        return this.answer(idempotencyKey, current, null, true);
      }
      if (request.replaces !== current.journal.id)
        throw new ApiProblem({
          status: 409,
          code: 'LEDGER_STARTING_MONEY_EXISTS',
          details: { journalId: current.journal.id },
        });
      if (current.replacements > 0)
        throw new ApiProblem({
          status: 409,
          code: 'LEDGER_STARTING_MONEY_NOT_REPLACEABLE',
        });
    }
    const replaced: Held = {
      journal: this.journalOf(request),
      replacements: current === undefined ? 0 : current.replacements + 1,
      request,
    };
    this.held.set(place.businessId, replaced);
    this.posted.push(request);
    const reversal =
      current === undefined
        ? null
        : {
            ...current.journal,
            id: ID(0x7e00 + this.next++),
            reversalOf: current.journal.id,
          };
    return this.answer(idempotencyKey, replaced, reversal, false);
  }

  async openingBalances(place: Place): Promise<OpeningBalancesView> {
    this.calls.push('openingBalances');
    const held = this.openings.get(place.businessId);
    return {
      opening:
        held === undefined
          ? null
          : {
              journal: held.journal,
              replacements: held.replacements,
              mayReplace: held.replacements === 0,
            },
    };
  }

  async putOpeningBalances(
    place: Place,
    request: PostOpeningBalancesRequest,
    idempotencyKey: string,
  ): Promise<OpeningBalancesPosted> {
    this.calls.push('putOpeningBalances');
    const again = this.openingByKey.get(idempotencyKey);
    if (again !== undefined) return again;
    const refusal = this.refuseNext;
    if (refusal !== null) {
      this.refuseNext = null;
      throw new ApiProblem(refusal);
    }
    const invalid = (reason: string, details: Record<string, string> = {}) =>
      new ApiProblem({
        status: 422,
        code: 'LEDGER_OPENING_INVALID',
        details: { reason, ...details },
      });
    if (request.lines.length === 0) throw invalid('no_lines');
    const keys = new Set(
      request.lines.map(
        (l) => `${l.accountId}|${l.branchId}|${l.contactId ?? ''}`,
      ),
    );
    if (keys.size !== request.lines.length) throw invalid('line_repeated');
    for (const line of request.lines) {
      const debit = Decimal.from(line.debit);
      const credit = Decimal.from(line.credit);
      if (debit.isPositive() === credit.isPositive())
        throw invalid('one_side_only');
    }
    const result = new Set(this.options.resultAccountIds ?? []);
    if (
      (this.options.yearStarts ?? []).includes(request.asOf) &&
      request.lines.some((l) => result.has(l.accountId))
    )
      throw invalid('result_account_at_year_start');
    let gap = Decimal.from('0');
    for (const line of request.lines)
      gap = gap.plus(line.debit).minus(line.credit);
    const difference = gap.isZero()
      ? null
      : {
          amount: gap.abs().toString(),
          side: gap.isPositive() ? ('credit' as const) : ('debit' as const),
        };
    if (difference !== null && request.difference === null)
      throw invalid('unbalanced', {
        difference: difference.amount,
        side: difference.side,
      });

    const current = this.openings.get(place.businessId);
    const answer = (
      held: HeldOpening,
      reversal: JournalView | null,
      replayed: boolean,
    ): OpeningBalancesPosted => {
      const posted = {
        journal: held.journal,
        replacements: held.replacements,
        mayReplace: held.replacements === 0,
        difference,
        reversal,
        replayed,
      };
      this.openingByKey.set(idempotencyKey, posted);
      return posted;
    };
    if (current !== undefined) {
      if (balancesOf(current.request) === balancesOf(request))
        return answer(current, null, true);
      if (request.replaces !== current.journal.id)
        throw new ApiProblem({
          status: 409,
          code: 'LEDGER_OPENING_BALANCES_EXIST',
          details: { journalId: current.journal.id },
        });
      if (current.replacements > 0)
        throw new ApiProblem({
          status: 409,
          code: 'LEDGER_OPENING_NOT_REPLACEABLE',
        });
    }
    const n = this.next++;
    const lines = request.lines.map((line) => ({
      accountId: line.accountId,
      branchId: line.branchId,
      debit: line.debit,
      credit: line.credit,
      amountTxn: Decimal.from(line.debit).isPositive()
        ? line.debit
        : line.credit,
      ...(line.contactId === undefined ? {} : { contactId: line.contactId }),
    }));
    if (difference !== null && request.difference !== null)
      lines.push({
        accountId: request.difference.accountId,
        branchId: request.difference.branchId,
        debit: difference.side === 'debit' ? difference.amount : '0',
        credit: difference.side === 'credit' ? difference.amount : '0',
        amountTxn: difference.amount,
      });
    const held: HeldOpening = {
      journal: {
        ...this.journalOf({
          date: request.asOf,
          capital: [],
          costs: [],
          replaces: null,
        }),
        id: ID(0x6000 + n),
        journalType: 'OPENING',
        source: {
          product: 'core',
          documentType: 'core.opening_balances',
          documentId: ID(0x6000 + n),
        },
        lines,
      },
      replacements: current === undefined ? 0 : current.replacements + 1,
      request,
    };
    this.openings.set(place.businessId, held);
    this.openingsPosted.push(request);
    const reversal =
      current === undefined
        ? null
        : {
            ...current.journal,
            id: ID(0x6e00 + n),
            reversalOf: current.journal.id,
          };
    return answer(held, reversal, false);
  }

  private answer(
    key: string,
    held: Held,
    reversal: JournalView | null,
    replayed: boolean,
  ): StartingMoneyPosted {
    const answer: StartingMoneyPosted = {
      journal: held.journal,
      replacements: held.replacements,
      mayReplace: held.replacements === 0,
      reversal,
      replayed,
    };
    this.byKey.set(key, answer);
    return answer;
  }

  private journalOf(request: PostStartingMoneyRequest): JournalView {
    const n = this.next++;
    const capitalId = this.options.capitalAccountId ?? ID(0xca01);
    const owedId = this.options.owedAccountId ?? ID(0xca02);
    const pair = (
      debitId: string,
      creditId: string,
      line: { branchId: string; amount: string; memo?: string },
    ) => [
      {
        accountId: debitId,
        branchId: line.branchId,
        debit: line.amount,
        credit: '0',
        amountTxn: line.amount,
        ...(line.memo === undefined ? {} : { memo: line.memo }),
      },
      {
        accountId: creditId,
        branchId: line.branchId,
        debit: '0',
        credit: line.amount,
        amountTxn: line.amount,
      },
    ];
    return {
      id: ID(0x7000 + n),
      number: `GENERAL-${String(n).padStart(6, '0')}`,
      status: 'POSTED',
      journalType: 'GENERAL',
      postingDate: request.date,
      documentDate: request.date,
      periodId: ID(0x9000),
      source: {
        product: 'core',
        documentType: 'core.starting_money',
        documentId: ID(0x7000 + n),
      },
      currency: this.options.currency ?? 'XAF',
      exchangeRate: '1',
      reversalOf: null,
      lines: [
        ...request.capital.flatMap((line) =>
          pair(line.accountId, capitalId, line),
        ),
        ...request.costs.flatMap((line) => pair(line.accountId, owedId, line)),
      ],
    };
  }
}
