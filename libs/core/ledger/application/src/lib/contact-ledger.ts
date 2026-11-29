import type { OpeningSide, PartyKind } from '@hk/core/ledger/domain';
import type { ChartReader, LedgerProfiles, LedgerRepository } from './ports';

/**
 * The ledger, as core/contacts needs it: to post a contact's opening
 * balance (ADR 0035). It has the shape of the contacts' `ContactLedger`
 * port, and is given to `createContacts` where the server is put together.
 *
 * Every call runs inside the unit of work the contacts' use case has open,
 * and opens none of its own. So the opening balance is posted with the
 * contact's change or not at all.
 *
 * This is a money-path change, so its failure-path tests were written,
 * reviewed and merged first. Each function has its final name, parameters
 * and result, and throws.
 */

const notImplemented = (): never => {
  throw new Error(
    'core/ledger contact opening balances are not implemented yet (ADR 0035).',
  );
};
export interface ContactLedgerOptions {
  ledger: LedgerRepository;
  chart: ChartReader;
  profiles: LedgerProfiles;
  /** Makes ids: a UUID v7 generator in production. */
  newId: () => string;
  /** Today's date where the business is: "2026-03-20". */
  today: () => string;
}

export interface ContactOpeningRequest {
  contactId: string;
  kind: PartyKind;
  /** The contact's own collective account, or null for its role's. */
  collectiveAccountId: string | null;
  /** In the functional currency. */
  amount: string;
  side: OpeningSide;
  offsetAccountId: string;
  branchId: string;
  /** The day the balance is recorded at; today when left out. */
  asOf?: string;
}

export interface ContactOpeningPosted {
  journalId: string;
  journalNumber: string;
  /** True when the same opening balance had been posted already. */
  replayed: boolean;
}

export interface ContactLedgerAdapter {
  /**
   * Posts a contact's opening balance as an OPENING journal. Once per
   * contact and kind: asked again with the same balance it posts nothing
   * and says so; with another, it is refused (LEDGER_OPENING_EXISTS).
   */
  postOpeningBalance(
    request: ContactOpeningRequest,
  ): Promise<ContactOpeningPosted>;
}

export const createContactLedger: (
  options: ContactLedgerOptions,
) => ContactLedgerAdapter = () => ({
  postOpeningBalance: () => notImplemented(),
});
