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
  problemOf,
  useZodForm,
} from '@hk/client/forms';
import { formatAmount, inLanguage } from '@hk/client/i18n';
import type { AccountView, StartingMoneyView } from '@hk/contracts/core-api';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useFieldArray, useWatch } from 'react-hook-form';
import { useIntl } from 'react-intl';
import { z } from 'zod';
import type { CountrySetup } from './country-setup';
import { OnboardingFrame } from './frame';
import {
  OTHER_COST,
  capitalAccounts,
  costAccountOf,
  costAccounts,
  costKinds,
  repeatedRows,
  startingMoneyRequest,
  totalOf,
  valuesOfJournal,
  type CostKind,
  type StartingMoneyValues,
} from './starting-money';

type Recorded = NonNullable<StartingMoneyView['startingMoney']>;

export interface StartingMoneyStepProps {
  readonly country: CountrySetup;
  readonly chart: ChartPort;
  readonly ledger: LedgerPort;
  readonly place: { readonly businessId: string };
  /** The business's currency: amounts are kept to its decimals. */
  readonly currency: string;
  /** The business's main branch: the money came to it. */
  readonly branchId: string;
  /** Today, "2027-01-02": the money cannot have come in later. */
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
  readonly accounts: readonly AccountView[];
  readonly recorded: Recorded | null;
}

/**
 * Step 5 for a new business: the capital its owners brought in, where it
 * went, and the costs they paid themselves before it opened (ADR 0142,
 * ADR 0143). Core posts it as one journal; the screen keeps to core's
 * rules so a refusal is rare: no account twice, nothing after today.
 * Once recorded it opens with the figures, to change them once.
 */
export function StartingMoneyStep({
  country,
  chart,
  ledger,
  place,
  currency,
  branchId,
  today,
  onContinue,
  onSkip,
  onBack,
  topEnd,
  newKey = () => crypto.randomUUID(),
}: StartingMoneyStepProps) {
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
      const [list, money] = await Promise.all([
        chart.accounts({ businessId }, signal),
        ledger.startingMoney({ businessId }, signal),
      ]);
      return { accounts: list.accounts, recorded: money.startingMoney };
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

  const dateOf = (isoDay: string) =>
    new Intl.DateTimeFormat(intl.locale, {
      dateStyle: 'long',
      timeZone: 'UTC',
    }).format(new Date(`${isoDay}T12:00:00Z`));

  return (
    <OnboardingFrame
      step="starting"
      title={t('onboarding.starting.title')}
      description={t('onboarding.starting.description')}
      topEnd={topEnd}
    >
      {failed ? (
        <Banner tone="danger" title={t('onboarding.starting.failed')} announce>
          <div className="mt-3">
            <Button onPress={() => setAttempt((n) => n + 1)}>
              {t('onboarding.retry')}
            </Button>
          </div>
        </Banner>
      ) : loaded === null ? null : loaded.recorded !== null &&
        !loaded.recorded.mayReplace ? (
        <Final
          loaded={loaded}
          recorded={loaded.recorded}
          country={country}
          currency={currency}
          dateOf={dateOf}
          onBack={onBack}
          onContinue={onContinue}
        />
      ) : (
        <StartingMoneyForm
          // A new form when what is recorded changes: its figures are the start.
          key={loaded.recorded?.journal.id ?? 'none'}
          loaded={loaded}
          country={country}
          currency={currency}
          branchId={branchId}
          today={today}
          dateOf={dateOf}
          newKey={newKey}
          onBack={onBack}
          onSkip={onSkip}
          onPost={async (request, key) => {
            try {
              await ledger.postStartingMoney({ businessId }, request, key);
            } catch (error) {
              const problem = problemOf(error);
              if (
                problem?.code === 'LEDGER_STARTING_MONEY_EXISTS' ||
                problem?.code === 'LEDGER_STARTING_MONEY_NOT_REPLACEABLE'
              ) {
                // Recorded meanwhile: show it as it is now.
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

/** Recorded and changed once already: what it says, and the way on. */
function Final({
  loaded,
  recorded,
  country,
  currency,
  dateOf,
  onBack,
  onContinue,
}: {
  readonly loaded: Loaded;
  readonly recorded: Recorded;
  readonly country: CountrySetup;
  readonly currency: string;
  readonly dateOf: (isoDay: string) => string;
  readonly onBack: (() => void) | undefined;
  readonly onContinue: () => void;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const kinds = costKinds(country, loaded.accounts);
  const values = valuesOfJournal(recorded.journal, loaded.accounts, kinds);
  return (
    <>
      <Banner
        tone="info"
        title={t('onboarding.starting.final', {
          date: dateOf(recorded.journal.postingDate),
        })}
      >
        {t('onboarding.starting.finalBody')}
      </Banner>
      <Preview
        values={values}
        accounts={loaded.accounts}
        kinds={kinds}
        currency={currency}
      />
      <Footer onBack={onBack}>
        <Button variant="primary" size="lg" onPress={onContinue}>
          {t('onboarding.continue')}
        </Button>
      </Footer>
    </>
  );
}

interface FormProps {
  readonly loaded: Loaded;
  readonly country: CountrySetup;
  readonly currency: string;
  readonly branchId: string;
  readonly today: string;
  readonly dateOf: (isoDay: string) => string;
  readonly newKey: () => string;
  readonly onBack: (() => void) | undefined;
  readonly onSkip: () => void;
  readonly onPost: (
    request: ReturnType<typeof startingMoneyRequest>,
    key: string,
  ) => Promise<void>;
}

const EMPTY_CAPITAL = { accountId: null, amount: '' };
const EMPTY_COST = { what: null, accountId: null, amount: '' };

function StartingMoneyForm({
  loaded,
  country,
  currency,
  branchId,
  today,
  dateOf,
  newKey,
  onBack,
  onSkip,
  onPost,
}: FormProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const { accounts, recorded } = loaded;
  const money = useMemo(() => capitalAccounts(accounts), [accounts]);
  const others = useMemo(() => costAccounts(accounts), [accounts]);
  const kinds = useMemo(
    () => costKinds(country, accounts),
    [country, accounts],
  );
  const [key, setKey] = useState(newKey);
  const [nothing, setNothing] = useState(false);
  const nameOf = (account: AccountView) =>
    inLanguage(account.name, intl.locale);

  const schema = useMemo(() => {
    const figure = amount(currency, { moreThan: '0' });
    return z
      .object({
        date: day({ max: today }),
        capital: z.array(z.object({ accountId: choice(), amount: figure })),
        costs: z.array(
          z.object({
            what: choice(),
            accountId: z.string().nullable(),
            amount: figure,
          }),
        ),
      })
      .superRefine((values, context) => {
        for (const index of repeatedRows(
          values.capital.map((row) => row.accountId),
        ))
          context.addIssue({
            code: 'custom',
            path: ['capital', index, 'accountId'],
            message: 'onboarding.starting.sameAccount',
          });
        values.costs.forEach((row, index) => {
          if (row.what === OTHER_COST && row.accountId === null)
            context.addIssue({
              code: 'custom',
              path: ['costs', index, 'accountId'],
              message: 'forms.error.required',
            });
        });
        for (const index of repeatedRows(
          values.costs.map((row) => costAccountOf(row, kinds)),
        ))
          context.addIssue({
            code: 'custom',
            path: [
              'costs',
              index,
              values.costs[index]?.what === OTHER_COST ? 'accountId' : 'what',
            ],
            message: 'onboarding.starting.sameAccount',
          });
      });
  }, [currency, today, kinds]);

  const start: StartingMoneyValues =
    recorded === null
      ? {
          date: today,
          capital: money.length === 0 ? [] : [EMPTY_CAPITAL],
          costs: [],
        }
      : valuesOfJournal(recorded.journal, accounts, kinds);
  const form = useZodForm(schema, {
    defaultValues: {
      date: start.date,
      capital: start.capital.map((row) => ({ ...row })),
      costs: start.costs.map((row) => ({ ...row })),
    },
  });
  const capitalRows = useFieldArray({ control: form.control, name: 'capital' });
  const costRows = useFieldArray({ control: form.control, name: 'costs' });
  const watched = useWatch({ control: form.control });

  const whatOptions = [
    ...kinds.map((kind) => ({
      id: kind.key,
      label: inLanguage(kind.name, intl.locale),
    })),
    { id: OTHER_COST, label: t('onboarding.starting.other') },
  ];

  return (
    <Form
      form={form}
      aria-label={t('onboarding.starting.title')}
      onSubmit={async (values) => {
        setNothing(false);
        if (values.capital.length === 0 && values.costs.length === 0) {
          setNothing(true);
          return;
        }
        const request = startingMoneyRequest(
          values,
          kinds,
          branchId,
          recorded?.journal.id ?? null,
          (kind: CostKind) => inLanguage(kind.name, intl.locale),
        );
        try {
          await onPost(request, key);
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
            title={t('onboarding.starting.recorded', {
              date: dateOf(recorded.journal.postingDate),
            })}
          >
            {t('onboarding.starting.recordedBody')}
          </Banner>
        )}
        <div className="max-w-56">
          <FormDateField
            control={form.control}
            name="date"
            label={t('onboarding.starting.date')}
            description={t('onboarding.starting.dateHint')}
            max={today}
            isRequired
          />
        </div>

        <Section
          title={t('onboarding.starting.capital')}
          hint={t('onboarding.starting.capitalHint')}
        >
          {money.length === 0 ? (
            <Banner
              tone="warning"
              title={t('onboarding.starting.noMoneyAccounts')}
            />
          ) : (
            <>
              {capitalRows.fields.map((row, index) => (
                <Row
                  key={row.id}
                  removeLabel={t('onboarding.starting.removeCapital', {
                    n: String(index + 1),
                  })}
                  onRemove={() => capitalRows.remove(index)}
                >
                  <FormSelect
                    control={form.control}
                    name={`capital.${index}.accountId`}
                    label={t('onboarding.starting.paidInto')}
                    isRequired
                    options={money.map((account) => ({
                      id: account.id,
                      label: nameOf(account),
                    }))}
                  />
                  <FormDecimalField
                    control={form.control}
                    name={`capital.${index}.amount`}
                    label={t('onboarding.starting.amount')}
                    isRequired
                  />
                </Row>
              ))}
              <div>
                <Button
                  onPress={() => capitalRows.append({ ...EMPTY_CAPITAL })}
                >
                  {t('onboarding.starting.addCapital')}
                </Button>
              </div>
            </>
          )}
        </Section>

        <Section
          title={t('onboarding.starting.costs')}
          hint={t('onboarding.starting.costsHint')}
        >
          {costRows.fields.map((row, index) => {
            const what = watched.costs?.[index]?.what ?? null;
            const kind = kinds.find((one) => one.key === what);
            return (
              <Row
                key={row.id}
                removeLabel={t('onboarding.starting.removeCost', {
                  n: String(index + 1),
                })}
                onRemove={() => costRows.remove(index)}
              >
                <FormSelect
                  control={form.control}
                  name={`costs.${index}.what`}
                  label={t('onboarding.starting.what')}
                  description={
                    kind === undefined
                      ? undefined
                      : inLanguage(kind.hint, intl.locale)
                  }
                  isRequired
                  options={whatOptions}
                />
                <FormDecimalField
                  control={form.control}
                  name={`costs.${index}.amount`}
                  label={t('onboarding.starting.amount')}
                  isRequired
                />
                {what === OTHER_COST && (
                  <div className="sm:col-span-2">
                    <FormSearchSelect
                      control={form.control}
                      name={`costs.${index}.accountId`}
                      label={t('onboarding.starting.account')}
                      isRequired
                      items={others.map((account) => ({
                        id: account.id,
                        label: `${account.code} ${nameOf(account)}`,
                      }))}
                    />
                  </div>
                )}
              </Row>
            );
          })}
          <div>
            <Button onPress={() => costRows.append({ ...EMPTY_COST })}>
              {t('onboarding.starting.addCost')}
            </Button>
          </div>
        </Section>

        <Preview
          values={{
            date: watched.date ?? null,
            capital: (watched.capital ?? []).map((row) => ({
              accountId: row?.accountId ?? null,
              amount: row?.amount ?? '',
            })),
            costs: (watched.costs ?? []).map((row) => ({
              what: row?.what ?? null,
              accountId: row?.accountId ?? null,
              amount: row?.amount ?? '',
            })),
          }}
          accounts={accounts}
          kinds={kinds}
          currency={currency}
        />
        {nothing && (
          <Banner
            tone="warning"
            title={t('onboarding.starting.nothing')}
            announce
          />
        )}
        <FormProblem control={form.control} />
        <Footer onBack={onBack}>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="lg" onPress={onSkip}>
              {t('onboarding.starting.skip')}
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

/** A part of the form: its title, what it is for, and its rows. */
function Section({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="m-0 text-h2 text-ink">{title}</h2>
        <p className="m-0 mt-1 text-ink-muted">{hint}</p>
      </div>
      {children}
    </section>
  );
}

/** One line of a list: its fields side by side on a wide screen, and Remove. */
function Row({
  removeLabel,
  onRemove,
  children,
}: {
  readonly removeLabel: string;
  readonly onRemove: () => void;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <div className="flex items-start gap-2 rounded-md border border-border p-3">
      <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {children}
      </div>
      <div className="pt-6">
        <Button variant="ghost" aria-label={removeLabel} onPress={onRemove}>
          {intl.formatMessage({ id: 'onboarding.starting.remove' })}
        </Button>
      </div>
    </div>
  );
}

/** What core will post, in words: each line, then the two it balances with. */
function Preview({
  values,
  accounts,
  kinds,
  currency,
}: {
  readonly values: StartingMoneyValues;
  readonly accounts: readonly AccountView[];
  readonly kinds: readonly CostKind[];
  readonly currency: string;
}) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const byId = new Map(accounts.map((one) => [one.id, one]));
  const shown = (figure: string) => {
    const total = totalOf([figure]);
    return formatAmount(intl.locale, total, currency);
  };
  const nameOf = (id: string | null) => {
    const account = id === null ? undefined : byId.get(id);
    return account === undefined ? '…' : inLanguage(account.name, intl.locale);
  };
  const capital = values.capital.filter((row) => row.accountId !== null);
  const costs = values.costs.filter(
    (row) => costAccountOf(row, kinds) !== null,
  );
  const capitalTotal = totalOf(capital.map((row) => row.amount));
  const costTotal = totalOf(costs.map((row) => row.amount));
  const items = [
    ...capital.map((row, index) => ({
      id: `capital-${index}`,
      title: nameOf(row.accountId),
      meta: t('onboarding.starting.moneyIn'),
      aside: shown(row.amount),
    })),
    ...costs.map((row, index) => {
      const kind = kinds.find((one) => one.key === row.what);
      return {
        id: `cost-${index}`,
        title:
          kind === undefined
            ? nameOf(costAccountOf(row, kinds))
            : inLanguage(kind.name, intl.locale),
        meta: t('onboarding.starting.cost'),
        aside: shown(row.amount),
      };
    }),
    ...(capital.length === 0
      ? []
      : [
          {
            id: 'capital-total',
            title: t('onboarding.starting.ownersCapital'),
            aside: shown(capitalTotal),
          },
        ]),
    ...(costs.length === 0
      ? []
      : [
          {
            id: 'owed-total',
            title: t('onboarding.starting.owed'),
            aside: shown(costTotal),
          },
        ]),
  ];
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="m-0 text-h2 text-ink">
        {t('onboarding.starting.records')}
      </h2>
      <ItemList label={t('onboarding.starting.records')} items={items} />
    </section>
  );
}

/** Back on one side, the way on on the other. */
function Footer({
  onBack,
  children,
}: {
  readonly onBack: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
      {onBack === undefined ? (
        <span />
      ) : (
        <Button variant="ghost" size="lg" onPress={onBack}>
          {intl.formatMessage({ id: 'onboarding.back' })}
        </Button>
      )}
      {children}
    </div>
  );
}
