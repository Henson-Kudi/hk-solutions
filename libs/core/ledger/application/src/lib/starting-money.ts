import {
  LEDGER_ERRORS,
  type JournalEntry,
  type StartingCapital,
  type StartingCost,
} from '@hk/core/ledger/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  ChartReader,
  LedgerAudit,
  LedgerEvents,
  LedgerProfiles,
  LedgerRepository,
  LedgerUnitOfWork,
  Today,
} from './ports';

/**
 * A new business's starting money (ADR 0142): what its owners put in and
 * the first costs they paid themselves, posted by core as one journal, for
 * every business, with or without Accounting. The rules of the journal are
 * core/ledger/domain's (`planStartingMoney`).
 */

export const STARTING_MONEY_USE_CASES = {
  getStartingMoney: { name: 'core.ledger.get_starting_money', offline: false },
  postStartingMoney: {
    name: 'core.ledger.post_starting_money',
    offline: false,
  },
} as const;

export interface StartingMoneyOptions {
  ledger: LedgerRepository;
  chart: ChartReader;
  /** Gives the business's ownership (ADR 0142) and functional currency. */
  profiles: LedgerProfiles;
  gate: BusinessGate;
  unitOfWork: LedgerUnitOfWork;
  /** Makes ids: a UUID v7 generator in production. */
  newId: () => string;
  audit?: LedgerAudit;
  /** Where each journal posted is announced (ADR 0113). */
  events?: LedgerEvents;
  /** The business's own date today (ADR 0053). */
  today?: Today;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/** The starting money a business has now. */
export interface StartingMoneyState {
  /** The journal that stands. */
  journal: JournalEntry;
  /** How many times it has been replaced: 0 after the first posting. */
  replacements: number;
  /** Whether it may still be replaced: the limit is not reached and its period is open. */
  mayReplace: boolean;
}

export interface PostStartingMoneyInput extends InBusiness {
  /** The day the money came in. */
  date: unknown;
  capital: readonly StartingCapital[];
  costs: readonly StartingCost[];
  /** The id of the journal this one replaces, as the person saw it; null for none. */
  replaces: string | null;
}

export interface PostedStartingMoney extends StartingMoneyState {
  /** The journal that undid the one replaced; null for a first posting. */
  reversal: JournalEntry | null;
  /** True when these same figures were already the ones that stand. */
  replayed: boolean;
}

export interface StartingMoneyService {
  /** The starting money that stands, or null. Needs `accounts:view`. */
  getStartingMoney(input: InBusiness): Promise<StartingMoneyState | null>;

  /**
   * Posts the business's starting money, or replaces it, with the rules of
   * opening balances (ADR 0058, ADR 0142):
   *
   * - **Who:** the owner, or someone holding `accounts:opening_balances`,
   *   acting for the whole business (LEDGER_ACCESS_DENIED otherwise).
   * - **The same figures again:** nothing is posted; `replayed` is true.
   * - **Other figures** must name the journal that stands in `replaces`
   *   (LEDGER_STARTING_MONEY_EXISTS, with its id); `replaces` for a
   *   business that has none is LEDGER_JOURNAL_NOT_FOUND.
   * - **Replacing:** once, while its period is open; the journal is
   *   reversed on its own date and the new one posted, in one unit of work
   *   (LEDGER_STARTING_MONEY_NOT_REPLACEABLE after that).
   * - Missing fiscal years up to the date are opened.
   * - A refusal leaves nothing; the audit trail never records an amount.
   */
  postStartingMoney(
    input: PostStartingMoneyInput,
  ): Promise<PostedStartingMoney>;
}

/** STUB until the code of ADR 0142: it has nothing, and posts nothing. */
export const createStartingMoney = (
  options: StartingMoneyOptions,
): StartingMoneyService => {
  void options;
  return {
    getStartingMoney: async () => null,
    postStartingMoney: async () => {
      throw new DomainError(
        LEDGER_ERRORS.STARTING_MONEY_INVALID,
        'Starting money cannot be recorded yet.',
        { kind: 'validation', details: { reason: 'not_built' } },
      );
    },
  };
};
