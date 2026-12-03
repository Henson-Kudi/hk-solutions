import type { JournalEntry, OpeningBalanceLine } from '@hk/core/ledger/domain';
import { DomainError } from '@hk/platform/universal';
import type {
  Actor,
  BusinessGate,
  BusinessScope,
  ChartReader,
  LedgerAudit,
  LedgerProfiles,
  LedgerRepository,
  LedgerUnitOfWork,
} from './ports';

/**
 * A business's opening balances (ADR 0035, ADR 0058): what its accounts
 * held on the first day it kept its books on HK, posted as one OPENING
 * journal. The rules are core/ledger/domain's (`planOpeningBalances`).
 *
 * THIS IS THE CONTRACT ONLY: the use cases are not built yet. Their tests
 * are merged first and they are built in the next PR.
 */

export const OPENING_BALANCES_USE_CASES = {
  getOpeningBalances: {
    name: 'core.ledger.get_opening_balances',
    offline: false,
  },
  postOpeningBalances: {
    name: 'core.ledger.post_opening_balances',
    offline: false,
  },
} as const;

/**
 * The permission to post opening balances (@hk/contracts/permissions). It
 * belongs to core, so a business without the Accounting product can still
 * be given its opening. The owner needs none.
 */
export const OPENING_BALANCES_PERMISSION = 'accounts:opening_balances';

export interface OpeningBalancesOptions {
  ledger: LedgerRepository;
  chart: ChartReader;
  profiles: LedgerProfiles;
  gate: BusinessGate;
  unitOfWork: LedgerUnitOfWork;
  /** Makes ids: a UUID v7 generator in production. */
  newId: () => string;
  /** Optional: where what people do is recorded. */
  audit?: LedgerAudit;
  /**
   * Optional: the business's own date today, as for the ledger's other
   * postings (ADR 0053, `LedgerOptions.today`).
   */
  today?: () => string;
}

interface InBusiness {
  scope: BusinessScope;
  actor: Actor;
}

/** The opening balances a business has now. */
export interface OpeningBalancesState {
  /** The OPENING journal that stands. */
  journal: JournalEntry;
  /** How many times they have been replaced: 0 after the first posting. */
  replacements: number;
  /**
   * Whether they may still be replaced: HK's limit is not reached
   * (`OPENING_RULES.replacements`) and the journal's period is open.
   */
  mayReplace: boolean;
}

export interface PostOpeningBalancesInput extends InBusiness {
  /** The first day the business records on HK. */
  asOf: unknown;
  lines: readonly OpeningBalanceLine[];
  /** The equity account that takes a difference; null to refuse one. */
  difference: { accountId: string; branchId: string } | null;
  /**
   * The id of the opening journal this one replaces, as the person saw
   * it; null for a business that has none.
   */
  replaces: string | null;
}

export interface PostedOpeningBalances extends OpeningBalancesState {
  /** What was added to make the lines balance; null when they did. */
  difference: { amount: string; side: 'debit' | 'credit' } | null;
  /** The journal that undid the opening this one replaced; null for a first posting. */
  reversal: JournalEntry | null;
  /** True when these same balances were already the ones that stand. */
  replayed: boolean;
}

export interface OpeningBalancesService {
  /** The opening balances that stand, or null. Needs `accounts:view`. */
  getOpeningBalances(input: InBusiness): Promise<OpeningBalancesState | null>;

  /**
   * Posts the business's opening balances, or replaces them.
   *
   * - **Who:** the owner, or someone holding `accounts:opening_balances`,
   *   acting for the whole business: a person limited to some branches is
   *   refused (LEDGER_ACCESS_DENIED).
   * - **First time** (`replaces` null): one OPENING journal is posted.
   * - **The same balances again:** nothing is posted, and `replayed` is
   *   true. This holds whatever `replaces` says, so a request sent twice
   *   is safe.
   * - **Other balances, with `replaces` null or naming another journal
   *   than the one that stands:** refused (LEDGER_OPENING_BALANCES_EXIST),
   *   with the id of the one that stands.
   * - **`replaces` given for a business that has no opening:** refused
   *   (LEDGER_JOURNAL_NOT_FOUND).
   * - **Replacing** (`replaces` names the journal that stands): the journal
   *   is reversed on its own date and the new one posted, in one unit of
   *   work. Refused once HK's limit is reached
   *   (LEDGER_OPENING_NOT_REPLACEABLE), and when the old journal's period
   *   is no longer open (the ledger's own refusals for a closed date).
   * - **Before the day given the accounts must hold nothing**, apart from
   *   an opening that is being replaced (`held_before`).
   * - A refusal leaves nothing: no journal, no reversal, no audit record.
   * - The audit trail records which journals, never an amount.
   */
  postOpeningBalances(
    input: PostOpeningBalancesInput,
  ): Promise<PostedOpeningBalances>;
}

export const createOpeningBalances = (
  options: OpeningBalancesOptions,
): OpeningBalancesService => {
  void options;
  const notBuilt = async (): Promise<never> => {
    throw new DomainError('LEDGER_NOT_IMPLEMENTED', 'Not built yet.', {
      kind: 'invariant',
    });
  };
  return { getOpeningBalances: notBuilt, postOpeningBalances: notBuilt };
};
