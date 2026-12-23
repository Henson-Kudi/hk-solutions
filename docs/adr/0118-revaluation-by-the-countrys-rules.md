# ADR 0118: Revaluing foreign money by the country's rules, and reversing what is owed

- **Status:** Accepted
- **Date:** 2026-12-23
- **Decided by:** Henson, 2026-12-23 (reverse the next day; any period end; Cameroon's borrowings
  left out for now; the provision reversed with the conversion difference; cash, bank and wallets
  never reversed), after the research below
- **Relates to:** ADR 0029 and ADR 0030 (the ledger), ADR 0034 (third-party accounts), ADR 0053
  (fiscal years opened by postings), ADR 0105 (no revaluation route until the packs say which
  accounts are revalued)
- **Supersedes in part:** ADR 0031: "Revaluing foreign money" ("Cumulative. Nothing is reversed
  the next day", and every difference going to the gain and loss accounts)

## Context

ADR 0031 built revaluation the IFRS way: every difference on money and on amounts owed goes to an
exchange gain or loss, and revaluations add up, never reversed. ADR 0105 kept it off the HTTP
routes until each pack says which accounts are revalued. Before writing that, the two countries'
rules were read in their own texts.

**Cameroon: SYSCOHADA, the OHADA Uniform Act on accounting law (AUDCIF, 2017).**

- **Art. 54.** Receivables and payables in foreign money that are still open at the closing are
  restated at the last rate. The difference goes "directement au bilan": a lower receivable or
  a higher payable to 478 _écarts de conversion – actif_ (a probable loss), the opposite to 479
  _écarts de conversion – passif_ (a latent gain). "Les gains latents n'interviennent pas dans la
  formation du résultat. Les pertes probables entraînent la constitution d'une provision pour
  pertes de change."
- **Art. 55.** At settlement, the gain or loss is measured against the historical cost.
- **Art. 58.** Cash in foreign money is restated at the closing rate, and the difference goes
  straight to income or expense, as 676 or 776.
- **The application guide.** Ch. 22 §2.3 charges the provision on a trade item as Dr 6591 /
  Cr 4991. Application 84 posts a receivable's loss as Dr 4781 / Cr 411 with that provision, and
  a gain as Dr 411 / Cr 4791. Both are reversed on 1 January ("contrepassation de l'écart de
  conversion"). Application 86 posts cash to 676 and does not reverse it. Ch. 22 §1.2: no
  conversion difference on advances paid.
- **Art. 56.** A loan of more than a year spreads its difference over the remaining term, which
  needs the repayment schedule.
- **Ch. 24.** Monthly or quarterly results follow the same rules as the annual accounts.

**The UAE: IFRS, IAS 21.** Monetary items are restated at the closing rate (paragraph 23), and the
differences on them go to profit or loss, gains as well as losses (paragraph 28). Advances are not
monetary and stay at the historical rate.

So ADR 0031 is right for the UAE and for cash in Cameroon. It is wrong for Cameroon's receivables
and payables, and its "never reversed" leaves them away from the historical cost Art. 55 measures
the settlement against.

## Decision

### 1. What each pack says

A pack's chart says how its revaluation works, with a source note:

- **`trade`:** the subtypes of customer and supplier balances.
- **`financial`:** the subtypes of cash, bank and wallets.
- **`loans`:** the subtypes of loans owed or lent.
- **`owed`:** where the differences on trade and loans go:
  - `profit_or_loss` (the default): to the gain and loss accounts;
  - `conversion_difference`: to the conversion difference accounts, with a provision for a loss.
- **`notRevalued`:** subtypes that are held in foreign money and deliberately not revalued, each
  with a reason. The answer lists them, so they are never passed over in silence.

|               | Cameroon (SYSCOHADA)           | The UAE (IFRS)           |
| ------------- | ------------------------------ | ------------------------ |
| `trade`       | AR, AP                         | AR, AP                   |
| `financial`   | BANK, CASH, MOBILE_MONEY       | BANK, CASH, MOBILE_MONEY |
| `loans`       | none                           | BORROWINGS               |
| `owed`        | `conversion_difference`        | `profit_or_loss`         |
| `notRevalued` | BORROWINGS, `spread_over_term` | none                     |

Advances are in no list, so they are not revalued in either country.

### 2. Money is realised; what is owed is reversed

- **Cash, bank and wallets.** The difference goes to `fx.gain.financial` or `fx.loss.financial`.
  It is realised: never reversed.
- **What is owed** (`trade` and `loans`). It is revalued at the last day of the period. A second
  journal, dated the next day, reverses it line for line, so through the rest of the year the
  account holds its historical cost again. A payment then measures its gain or loss against that
  cost (Art. 55; the payment's own rule is phase 5). Revaluing the next period starts again from
  the historical cost.
- **Separate counter lines.** A gain on cash and a gain on a loan can both go to
  `fx.gain.financial`. They are kept on separate lines, so that only the loan's is reversed.

### 3. Conversion differences (Cameroon's `owed`)

For each account, branch, contact and currency:

| Difference                         | Lines                                                                                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| A receivable falls (probable loss) | Cr the receivable; Dr `fx.unrealised.loss.receivables` (4781); Dr `fx.loss.provision.charge` (6591) / Cr `fx.loss.provision` (4991) |
| A payable rises (probable loss)    | Cr the payable; Dr `fx.unrealised.loss.payables` (4783); the same provision                                                         |
| A receivable rises (latent gain)   | Dr the receivable; Cr `fx.unrealised.gain.receivables` (4791)                                                                       |
| A payable falls (latent gain)      | Dr the payable; Cr `fx.unrealised.gain.payables` (4793)                                                                             |

- **Which side.** An account is a receivable or a payable by its type: an asset or a liability.
- **No effect on the result.** A latent gain never reaches an income account. A probable loss
  reaches the result only through the provision, as Art. 54 requires.
- **No netting.** Gains are not set against losses. The "position globale de change" (Art. 57) is
  not used.
- **Reversal.** The provision is reversed with the conversion difference the next day, so a
  monthly revaluation does not pile provisions up. The year's result is the same as the guide's
  release at the following closing.
- **New roles.** The six roles are added to the kernel, and Cameroon's chart holds them.

### 4. Any period end, and the day after it

- **When.** A revaluation may be as of the last day of any period, as before.
- **The reversal's date.** It is posted on the next day, under the same rules as any posting.
  A closed or locked next day, or one being closed for someone who may not post there, refuses
  the whole revaluation.
- **The year end.** A revaluation at the last day of the last fiscal year opens the next fiscal
  year for its reversal, as any posting into the year after the last does (ADR 0053).
- **Each currency.** It has one journal at the period end and, when it holds something owed, one
  reversal. The reversal's event id is the journal's with `:reversal`. A request id posts each
  once, and asking again replays both.

### 5. What `revalue` answers

`revalue` answers:

- `journals`: the period-end journals;
- `reversals`: the reversals;
- `notRevalued`: each account, currency and reason left out;
- `replayed`.

The audit trail records each journal as before. A reversal's details also say `reversal: true`.
Never an amount or a rate.

## Consequences

- **Fixed by this ADR.** The failure-path tests, marked `it.failing`, come first. Some tests
  written for ADR 0031 encode "cumulative, never reversed". They change here, each named in the
  PR:
  - the Postgres month-to-month test;
  - the Postgres test of requests arriving together;
  - four revaluation tests in the application tests.
- **Cameroon's chart.** It gains 4781, 4783, 4791, 4793, 4991 and 6591. Its `core` roles require
  them, so a business without them cannot revalue.
- **The revaluation route.** It can follow (ADR 0105's condition is met).
- **Reports.** A Cameroon balance sheet shows 478 and 479. The statutory "retraitement" of
  conversion differences (Titre IX) is a report question for later.
- **Before go-live.** A Cameroonian accountant should confirm the accounts. The guide names no
  account for releasing the provision, because it releases it at the next closing; we reverse it
  instead.

## Open

- **Loans over a year in Cameroon** (Art. 56): spreading needs the loan's schedule.
- **The "position globale de change"** (Art. 57), **hedges** (Arts. 58-1 to 58-4), and
  **doubtful receivables** (Ch. 22 §2.2.2).
- **A source of exchange rates.** Still given with the request.
