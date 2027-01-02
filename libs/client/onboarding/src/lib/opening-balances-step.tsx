import type { ChartPort, LedgerPort } from '@hk/client/data-client';
import { Banner, Button, ItemList } from '@hk/client/design-system';
import {
  Form,
  FormDateField,
  FormDecimalField,
  FormProblem,
  FormSearchSelect,
  FormSelect,
  SubmitButton,
  amount,
  choice,
  day,
  optionalAmount,
  problemOf,
  useZodForm,
} from '@hk/client/forms';
import { formatAmount, inLanguage } from '@hk/client/i18n';
import type { AccountView, OpeningBalancesView } from '@hk/contracts/core-api';
import { Decimal } from '@hk/platform/universal';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useFieldArray, useWatch, type Control } from 'react-hook-form';
import { useIntl } from 'react-intl';
import { z } from 'zod';
import type { CountrySetup } from './country-setup';
import { OnboardingFrame } from './frame';
import {
  OPENING_PARTS,
  dayAfter,
  endOfLastMonth,
  isYearStart,
  openingAccounts,
  openingRequest,
  openingTotals,
  repeatedIn,
  valuesOfOpening,
  type OpeningAccounts,
  type OpeningPart,
  type OpeningValues,
} from './opening-balances';
import { Footer, Row, Section } from './step-parts';

type Recorded = NonNullable<OpeningBalancesView['opening']>;

export interface OpeningBalancesStepProps {
  readonly country: CountrySetup;
  readonly chart: ChartPort;
  readonly ledger: LedgerPort;
  readonly place: { readonly businessId: string };
  /** The business's currency: amounts are kept to its decimals. */
  readonly currency: string;
  /** Its legal form's key: which account takes the owners' capital. */
  readonly legalForm: string;
  /** The month its fiscal year starts, 1 to 12. */
  readonly fiscalYearStartMonth: number;
  /** The business's main branch: the balances are kept in it. */
  readonly branchId: string;
  /** Today where the business is, "2027-01-02". */
  readonly today: string;
  readonly onContinue: () => void;
  /** Leaves the step for now; it waits as a task on Home. */
  readonly onSkip: () => void;
  readonly onBack?: () => void;
  readonly topEnd?: ReactNode;
  /** Makes idempotency keys; crypto.randomUUID when left out. */
  readonly newKey?: () => string;
}

interface Loaded {
  readonly chart: readonly AccountView[];
  readonly recorded: Recorded | null;
}

/**
 * Step 5 for a business moving from earlier records: the closing balances
 * of those records, copied in by part (money, stock, equipment, loans,
 * other), the owners' capital, and mid-year the year's sales and costs so
 * far (ADR 0058). What is left to balance goes to profit kept from
 * earlier years, shown as it is typed. Once recorded the screen opens
 * with the figures, to change them once.
 */
export function OpeningBalancesStep({
  country,
  chart,
  ledger,
  place,
  onContinue,
  onBack,
  topEnd,
  newKey = () => crypto.randomUUID(),
  ...rest
}: OpeningBalancesStepProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const { businessId } = place;
  // By its id, not the object: a page may pass a new one each render.
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const [list, opening] = await Promise.all([
        chart.accounts({ businessId }, signal),
        ledger.openingBalances({ businessId }, signal),
      ]);
      return { chart: list.accounts, recorded: opening.opening };
    },
    [chart, ledger, businessId],
  );
  useEffect(() => {
    const stop = new AbortController();
    setFailed(false);
    load(stop.signal).then(
      (next) => {
        if (!stop.signal.aborted) setLoaded(next);
      },
      () => {
        if (!stop.signal.aborted) setFailed(true);
      },
    );
    return () => stop.abort();
  }, [load, attempt]);

  const accounts = useMemo(
    () =>
      loaded === null
        ? null
        : openingAccounts(country, rest.legalForm, loaded.chart),
    [country, rest.legalForm, loaded],
  );
  const dateOf = (isoDay: string) =>
    new Intl.DateTimeFormat(intl.locale, {
      dateStyle: 'long',
      timeZone: 'UTC',
    }).format(new Date(`${isoDay}T12:00:00Z`));

  return (
    <OnboardingFrame
      step="starting"
      startingPoint="existing"
      title={t('onboarding.opening.title')}
      description={t('onboarding.opening.description')}
      topEnd={topEnd}
    >
      {failed ? (
        <Banner tone="danger" title={t('onboarding.opening.failed')} announce>
          <div className="mt-3">
            <Button onPress={() => setAttempt((n) => n + 1)}>
              {t('onboarding.retry')}
            </Button>
          </div>
        </Banner>
      ) : loaded === null || accounts === null ? null : loaded.recorded !==
          null && !loaded.recorded.mayReplace ? (
        <>
          <Banner
            tone="info"
            title={t('onboarding.opening.final', {
              date: dateOf(loaded.recorded.journal.postingDate),
            })}
          >
            {t('onboarding.opening.finalBody')}
          </Banner>
          <Summary
            values={valuesOfOpening(loaded.recorded.journal, accounts)}
            accounts={accounts}
            chart={loaded.chart}
            midYear={
              !isYearStart(
                loaded.recorded.journal.postingDate,
                rest.fiscalYearStartMonth,
              )
            }
            currency={rest.currency}
          />
          <Footer onBack={onBack}>
            <Button variant="primary" size="lg" onPress={onContinue}>
              {t('onboarding.continue')}
            </Button>
          </Footer>
        </>
      ) : (
        <OpeningForm
          // A new form when what is recorded changes: its figures are the start.
          key={loaded.recorded?.journal.id ?? 'none'}
          {...rest}
          loaded={loaded}
          accounts={accounts}
          dateOf={dateOf}
          newKey={newKey}
          onBack={onBack}
          onPut={async (request, key) => {
            try {
              await ledger.putOpeningBalances({ businessId }, request, key);
            } catch (error) {
              const problem = problemOf(error);
              if (
                problem?.code === 'LEDGER_OPENING_BALANCES_EXIST' ||
                problem?.code === 'LEDGER_OPENING_NOT_REPLACEABLE'
              ) {
                // Recorded meanwhile: show them as they are now.
                const next = await load().catch(() => null);
                if (next !== null) setLoaded(next);
              }
              throw error;
            }
            onContinue();
          }}
        />
      )}
    </OnboardingFrame>
  );
}

interface FormProps {
  readonly loaded: Loaded;
  readonly accounts: OpeningAccounts;
  readonly currency: string;
  readonly fiscalYearStartMonth: number;
  readonly branchId: string;
  readonly today: string;
  readonly dateOf: (isoDay: string) => string;
  readonly newKey: () => string;
  readonly onBack: (() => void) | undefined;
  readonly onSkip: () => void;
  readonly onPut: (
    request: ReturnType<typeof openingRequest>,
    key: string,
  ) => Promise<void>;
}

const LISTED: readonly Exclude<OpeningPart, 'money'>[] = [
  'stock',
  'equipment',
  'loans',
  'other',
];

function OpeningForm({
  loaded,
  accounts,
  currency,
  fiscalYearStartMonth,
  branchId,
  today,
  dateOf,
  newKey,
  onBack,
  onSkip,
  onPut,
}: FormProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const { chart, recorded } = loaded;
  const [key, setKey] = useState(newKey);
  const [nothing, setNothing] = useState(false);
  const nameOf = (account: AccountView) =>
    inLanguage(account.name, intl.locale);

  const schema = useMemo(() => {
    const figure = amount(currency, { moreThan: '0' });
    const maybe = optionalAmount(currency, { min: '0' });
    const listed = z.array(z.object({ accountId: choice(), amount: figure }));
    return z
      .object({
        lastDay: day({ max: today }),
        money: z.array(
          z.object({ accountId: z.string().nullable(), amount: maybe }),
        ),
        stock: listed,
        equipment: listed,
        loans: listed,
        other: listed,
        capital: maybe,
        sales: maybe,
        costs: maybe,
      })
      .superRefine((values, context) => {
        const repeated = repeatedIn(values);
        for (const part of OPENING_PARTS)
          for (const index of repeated[part])
            context.addIssue({
              code: 'custom',
              path: [part, index, 'accountId'],
              message: 'onboarding.opening.sameAccount',
            });
      });
  }, [currency, today]);

  const start: OpeningValues =
    recorded === null
      ? {
          lastDay: endOfLastMonth(today),
          money: accounts.parts.money.map((one) => ({
            accountId: one.id,
            amount: '',
          })),
          stock: [],
          equipment: [],
          loans: [],
          other: [],
          capital: '',
          sales: '',
          costs: '',
        }
      : valuesOfOpening(recorded.journal, accounts);
  const form = useZodForm(schema, {
    defaultValues: {
      ...start,
      money: start.money.map((row) => ({ ...row })),
      stock: start.stock.map((row) => ({ ...row })),
      equipment: start.equipment.map((row) => ({ ...row })),
      loans: start.loans.map((row) => ({ ...row })),
      other: start.other.map((row) => ({ ...row })),
    },
  });
  const watched = useWatch({ control: form.control });
  const lastDay = watched.lastDay ?? null;
  const first = lastDay === null ? null : dayAfter(lastDay);
  const midYear =
    first !== null &&
    !isYearStart(first, fiscalYearStartMonth) &&
    (accounts.sales !== null || accounts.costs !== null);
  const moneyNames = new Map(
    accounts.parts.money.map((one) => [one.id, nameOf(one)]),
  );

  return (
    <Form
      form={form}
      aria-label={t('onboarding.opening.title')}
      onSubmit={async (values) => {
        setNothing(false);
        const request = openingRequest(
          values,
          accounts,
          chart,
          fiscalYearStartMonth,
          branchId,
          recorded?.journal.id ?? null,
        );
        if (request.lines.length === 0) {
          setNothing(true);
          return;
        }
        try {
          await onPut(request, key);
        } catch (error) {
          // Refused: trying again is a new request. A lost answer keeps its key.
          if (problemOf(error) !== undefined) setKey(newKey());
          throw error;
        }
      }}
    >
      <div className="flex flex-col gap-6">
        {recorded !== null && (
          <Banner
            tone="info"
            title={t('onboarding.opening.recorded', {
              date: dateOf(recorded.journal.postingDate),
            })}
          >
            {t('onboarding.opening.recordedBody')}
          </Banner>
        )}
        <div className="max-w-64">
          <FormDateField
            control={form.control}
            name="lastDay"
            label={t('onboarding.opening.lastDay')}
            description={
              first === null
                ? undefined
                : t('onboarding.opening.lastDayHint', { first: dateOf(first) })
            }
            max={today}
            isRequired
          />
        </div>

        <Section
          title={t('onboarding.opening.money')}
          hint={t('onboarding.opening.moneyHint')}
        >
          {accounts.parts.money.length === 0 ? (
            <Banner
              tone="warning"
              title={t('onboarding.opening.noMoneyAccounts')}
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {start.money.map((row, index) => (
                <FormDecimalField
                  key={row.accountId ?? index}
                  control={form.control}
                  name={`money.${index}.amount`}
                  label={moneyNames.get(row.accountId ?? '') ?? '…'}
                />
              ))}
            </div>
          )}
        </Section>

        {LISTED.map((part) =>
          accounts.parts[part].length === 0 ? null : (
            <Listed
              key={part}
              part={part}
              control={form.control}
              options={accounts.parts[part]}
            />
          ),
        )}

        {accounts.capital !== null && (
          <Section
            title={t('onboarding.opening.capital')}
            hint={t('onboarding.opening.capitalHint')}
          >
            <div className="max-w-64">
              <FormDecimalField
                control={form.control}
                name="capital"
                label={t('onboarding.opening.amount')}
                description={t('onboarding.opening.recordedOn', {
                  account: `${accounts.capital.code} ${nameOf(accounts.capital)}`,
                })}
              />
            </div>
          </Section>
        )}

        {midYear && first !== null && (
          <Section
            title={t('onboarding.opening.yearSoFar')}
            hint={t('onboarding.opening.yearSoFarHint', {
              first: dateOf(first),
            })}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              {accounts.sales !== null && (
                <FormDecimalField
                  control={form.control}
                  name="sales"
                  label={t('onboarding.opening.sales')}
                  description={t('onboarding.opening.recordedOn', {
                    account: `${accounts.sales.code} ${nameOf(accounts.sales)}`,
                  })}
                />
              )}
              {accounts.costs !== null && (
                <FormDecimalField
                  control={form.control}
                  name="costs"
                  label={t('onboarding.opening.costs')}
                  description={t('onboarding.opening.recordedOn', {
                    account: `${accounts.costs.code} ${nameOf(accounts.costs)}`,
                  })}
                />
              )}
            </div>
          </Section>
        )}

        <Summary
          values={{
            lastDay,
            money: (watched.money ?? []).map((row) => ({
              accountId: row?.accountId ?? null,
              amount: row?.amount ?? '',
            })),
            stock: rowsOf(watched.stock),
            equipment: rowsOf(watched.equipment),
            loans: rowsOf(watched.loans),
            other: rowsOf(watched.other),
            capital: watched.capital ?? '',
            sales: watched.sales ?? '',
            costs: watched.costs ?? '',
          }}
          accounts={accounts}
          chart={chart}
          midYear={midYear}
          currency={currency}
        />
        {nothing && (
          <Banner
            tone="warning"
            title={t('onboarding.opening.nothing')}
            announce
          />
        )}
        <FormProblem control={form.control} />
        <Footer onBack={onBack}>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="lg" onPress={onSkip}>
              {t('onboarding.opening.skip')}
            </Button>
            <SubmitButton control={form.control} size="lg">
              {t('onboarding.continue')}
            </SubmitButton>
          </div>
        </Footer>
      </div>
    </Form>
  );
}

const rowsOf = (
  rows:
    | readonly ({ accountId?: string | null; amount?: string } | undefined)[]
    | undefined,
) =>
  (rows ?? []).map((row) => ({
    accountId: row?.accountId ?? null,
    amount: row?.amount ?? '',
  }));

type OpeningFields = {
  lastDay: string | null;
  money: { accountId: string | null; amount: string }[];
  stock: { accountId: string | null; amount: string }[];
  equipment: { accountId: string | null; amount: string }[];
  loans: { accountId: string | null; amount: string }[];
  other: { accountId: string | null; amount: string }[];
  capital: string;
  sales: string;
  costs: string;
};

/** A part whose lines each name an account: stock, equipment, loans, other. */
function Listed({
  part,
  control,
  options,
}: {
  readonly part: Exclude<OpeningPart, 'money'>;
  readonly control: Control<OpeningFields, unknown, OpeningFields>;
  readonly options: readonly AccountView[];
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const rows = useFieldArray({ control, name: part });
  const title = t(`onboarding.opening.${part}`);
  const items = options.map((account) => ({
    id: account.id,
    label: `${account.code} ${inLanguage(account.name, intl.locale)}`,
  }));
  return (
    <Section title={title} hint={t(`onboarding.opening.${part}Hint`)}>
      {rows.fields.map((row, index) => (
        <Row
          key={row.id}
          removeLabel={t('onboarding.opening.removeRow', {
            part: title,
            n: String(index + 1),
          })}
          removeText={t('onboarding.opening.remove')}
          onRemove={() => rows.remove(index)}
        >
          {part === 'other' ? (
            <FormSearchSelect
              control={control}
              name={`${part}.${index}.accountId`}
              label={t('onboarding.opening.account')}
              isRequired
              items={items}
            />
          ) : (
            <FormSelect
              control={control}
              name={`${part}.${index}.accountId`}
              label={t('onboarding.opening.account')}
              isRequired
              options={items}
            />
          )}
          <FormDecimalField
            control={control}
            name={`${part}.${index}.amount`}
            label={t('onboarding.opening.amount')}
            isRequired
          />
        </Row>
      ))}
      <div>
        <Button
          onPress={() =>
            rows.append({
              accountId: options.length === 1 ? (options[0]?.id ?? null) : null,
              amount: '',
            })
          }
        >
          {t(`onboarding.opening.add.${part}`)}
        </Button>
      </div>
    </Section>
  );
}

/** How it balances: what the business owns, owes, and what is left. */
function Summary({
  values,
  accounts,
  chart,
  midYear,
  currency,
}: {
  readonly values: OpeningValues;
  readonly accounts: OpeningAccounts;
  readonly chart: readonly AccountView[];
  readonly midYear: boolean;
  readonly currency: string;
}) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const totals = openingTotals(values, accounts, chart, midYear);
  const shown = (figure: string) => formatAmount(intl.locale, figure, currency);
  const items = [
    { id: 'own', title: t('onboarding.opening.own'), aside: shown(totals.own) },
    { id: 'owe', title: t('onboarding.opening.owe'), aside: shown(totals.owe) },
    ...(midYear && !Decimal.from(totals.result).isZero()
      ? [
          {
            id: 'result',
            title: t('onboarding.opening.result'),
            aside: shown(totals.result),
          },
        ]
      : []),
    {
      id: 'kept',
      title: t('onboarding.opening.kept'),
      meta: t('onboarding.opening.keptHint'),
      aside: shown(totals.kept),
    },
  ];
  return (
    <section className="flex flex-col gap-2">
      <h2 className="m-0 text-h2 text-ink">
        {t('onboarding.opening.summary')}
      </h2>
      <ItemList label={t('onboarding.opening.summary')} items={items} />
    </section>
  );
}
