import type { ChartPort } from '@hk/client/data-client';
import {
  Banner,
  Button,
  Dialog,
  ItemList,
  type MarkTone,
} from '@hk/client/design-system';
import {
  Form,
  FormProblem,
  FormSelect,
  FormTextField,
  SubmitButton,
  choice,
  problemOf,
  useZodForm,
} from '@hk/client/forms';
import { inLanguage } from '@hk/client/i18n';
import type { AccountView } from '@hk/contracts/core-api';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useIntl } from 'react-intl';
import { z } from 'zod';
import type { CountrySetup } from './country-setup';
import { OnboardingFrame } from './frame';
import {
  moneyAccounts,
  moneyHomes,
  planMoneyAccount,
  walletProviders,
  type MoneyKind,
} from './money-accounts';
import type { StartingPoint } from './start-step';

const TONE: Record<MoneyKind, MarkTone> = {
  bank: 'navy',
  mobile_money: 'sand',
  cash: 'mint',
};

const NAME_MAX = 300;

/** The first letters of the first two words: "City Bank" is "CB". */
function initialsOf(name: string): string {
  const letters = name
    .split(/\s+/u)
    .filter((word) => /\p{L}|\p{N}/u.test(word))
    .slice(0, 2)
    .map((word) => [...word].find((char) => /\p{L}|\p{N}/u.test(char)) ?? '');
  return letters.join('').toLocaleUpperCase() || '·';
}

export interface MoneyStepProps {
  readonly country: CountrySetup;
  readonly chart: ChartPort;
  readonly place: { readonly businessId: string };
  /** What comes next depends on it: starting money, or balances. */
  readonly startingPoint: StartingPoint;
  readonly onContinue: () => void;
  readonly onBack?: () => void;
  readonly topEnd?: ReactNode;
  /** Makes idempotency keys; crypto.randomUUID when left out. */
  readonly newKey?: () => string;
}

type Editing =
  | { readonly mode: 'add'; readonly kind: MoneyKind; readonly key: string }
  | {
      readonly mode: 'rename';
      readonly account: AccountView;
      readonly kind: MoneyKind;
      readonly key: string;
    };

/**
 * Step 4: the tills, banks and wallets the business uses, each an account
 * of its chart beneath the one that plays its role (ADR 0031). Nothing
 * here holds money yet: the next step gives the first balances.
 */
export function MoneyStep({
  country,
  chart,
  place,
  startingPoint,
  onContinue,
  onBack,
  topEnd,
  newKey = () => crypto.randomUUID(),
}: MoneyStepProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const homes = useMemo(() => moneyHomes(country), [country]);
  const [accounts, setAccounts] = useState<readonly AccountView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [full, setFull] = useState(false);

  const { businessId } = place;
  // By its id, not the object: a page may pass a new one each render.
  const load = useCallback(
    (signal?: AbortSignal) =>
      chart.accounts({ businessId }, signal).then(
        (list) => {
          if (!signal?.aborted) setAccounts(list.accounts);
        },
        () => {
          if (!signal?.aborted) setFailed(true);
        },
      ),
    [chart, businessId],
  );
  useEffect(() => {
    const stop = new AbortController();
    setFailed(false);
    void load(stop.signal);
    return () => stop.abort();
  }, [load, attempt]);

  const ours = accounts === null ? [] : moneyAccounts(homes, accounts);
  const nameOf = (account: AccountView) =>
    inLanguage(account.name, intl.locale);

  return (
    <OnboardingFrame
      step="money"
      startingPoint={startingPoint}
      title={t('onboarding.money.title')}
      description={t('onboarding.money.description')}
      topEnd={topEnd}
    >
      {failed ? (
        <Banner tone="danger" title={t('onboarding.money.failed')} announce>
          <div className="mt-3">
            <Button onPress={() => setAttempt((n) => n + 1)}>
              {t('onboarding.retry')}
            </Button>
          </div>
        </Banner>
      ) : (
        accounts !== null && (
          <div className="flex flex-col gap-4">
            <ItemList
              label={t('onboarding.money.list')}
              empty={t('onboarding.money.empty')}
              items={ours.map(({ kind, account }) => ({
                id: account.id,
                title: nameOf(account),
                meta: t(`onboarding.money.kind.${kind}`),
                mark: {
                  initials: initialsOf(nameOf(account)),
                  tone: TONE[kind],
                },
                aside: t(`onboarding.money.balance.${startingPoint}`),
                action: (
                  <Button
                    variant="ghost"
                    aria-label={t('onboarding.money.editNamed', {
                      name: nameOf(account),
                    })}
                    onPress={() =>
                      setEditing({
                        mode: 'rename',
                        account,
                        kind,
                        key: newKey(),
                      })
                    }
                  >
                    {t('onboarding.money.edit')}
                  </Button>
                ),
              }))}
            />
            <div className="flex flex-wrap gap-2">
              {homes.map(({ kind }) => (
                <Button
                  key={kind}
                  onPress={() => {
                    setFull(false);
                    if (
                      planMoneyAccount(country, accounts, kind, {
                        en: '·',
                        fr: '·',
                      }) === null
                    ) {
                      setFull(true);
                      return;
                    }
                    setEditing({ mode: 'add', kind, key: newKey() });
                  }}
                >
                  {t(`onboarding.money.add.${kind}`)}
                </Button>
              ))}
            </div>
            {full && (
              <Banner
                tone="warning"
                title={t('onboarding.money.full')}
                announce
              />
            )}
          </div>
        )
      )}
      <p className="m-0 text-ink-muted">
        {t(`onboarding.money.note.${startingPoint}`)}
      </p>
      <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
        {onBack === undefined ? (
          <span />
        ) : (
          <Button variant="ghost" size="lg" onPress={onBack}>
            {t('onboarding.back')}
          </Button>
        )}
        <Button
          variant="primary"
          size="lg"
          isDisabled={accounts === null}
          onPress={onContinue}
        >
          {t('onboarding.continue')}
        </Button>
      </div>
      {editing !== null && accounts !== null && (
        <MoneyDialog
          country={country}
          editing={editing}
          onClose={() => setEditing(null)}
          onSave={async (name) => {
            try {
              await save(editing, name);
            } catch (error) {
              // A lost answer keeps its key: trying again asks the same.
              if (problemOf(error) === undefined) throw error;
              // Refused: core's chart as it is now, and a new key, so
              // trying again is a new request about what is there.
              const fresh = await chart.accounts({ businessId }).then(
                (list) => list.accounts,
                () => null,
              );
              if (fresh !== null) setAccounts(fresh);
              setEditing((current) =>
                current === null
                  ? null
                  : current.mode === 'rename'
                    ? {
                        ...current,
                        key: newKey(),
                        account:
                          fresh?.find((one) => one.id === current.account.id) ??
                          current.account,
                      }
                    : { ...current, key: newKey() },
              );
              throw error;
            }
          }}
        />
      )}
    </OnboardingFrame>
  );

  async function save(
    editing: Editing,
    name: { en: string; fr: string },
  ): Promise<void> {
    if (accounts === null) return;
    if (editing.mode === 'add') {
      const request = planMoneyAccount(country, accounts, editing.kind, name);
      if (request === null) {
        setFull(true);
        setEditing(null);
        return;
      }
      await chart.addAccount({ businessId }, request, editing.key);
    } else {
      await chart.renameAccount(
        { businessId },
        editing.account.id,
        { name, version: editing.account.version },
        editing.key,
      );
    }
    setEditing(null);
    await load();
  }
}

interface MoneyDialogProps {
  readonly country: CountrySetup;
  readonly editing: Editing;
  readonly onClose: () => void;
  /** The account's name in each language; a rejection shows on the form. */
  readonly onSave: (name: { en: string; fr: string }) => Promise<void>;
}

/** Adding a till, a bank or a wallet, or giving one a new name. */
function MoneyDialog({ country, editing, onClose, onSave }: MoneyDialogProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const providers = walletProviders(country);
  // A new wallet is named from its service; every other name is typed.
  const byService = editing.mode === 'add' && editing.kind === 'mobile_money';
  const schema = useMemo(
    () =>
      byService
        ? z.object({
            service: choice(),
            label: z.string().trim().max(100),
            name: z.string(),
          })
        : z.object({
            service: z.string().nullable(),
            label: z.string(),
            name: z.string().trim().min(1).max(NAME_MAX),
          }),
    [byService],
  );
  const form = useZodForm(schema, {
    defaultValues: {
      service: null,
      label: '',
      name:
        editing.mode === 'rename'
          ? inLanguage(editing.account.name, intl.locale)
          : '',
    },
  });
  const title =
    editing.mode === 'add'
      ? t(`onboarding.money.add.${editing.kind}`)
      : t('onboarding.money.rename', {
          name: inLanguage(editing.account.name, intl.locale),
        });
  const nameLabel =
    editing.mode === 'rename' || editing.kind === 'mobile_money'
      ? t('onboarding.money.name')
      : t(`onboarding.money.name.${editing.kind}`);
  const nameHint =
    editing.mode === 'add' && editing.kind !== 'mobile_money'
      ? t(`onboarding.money.name.${editing.kind}Hint`)
      : undefined;
  return (
    <Dialog
      title={title}
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Form
        form={form}
        aria-label={title}
        onSubmit={async (values) => {
          if (!byService) {
            await onSave({ en: values.name, fr: values.name });
            return;
          }
          const provider = providers.find((one) => one.key === values.service);
          if (provider === undefined) return;
          const label = values.label.trim();
          const named = (service: string) =>
            label === '' ? service : `${service}, ${label}`;
          await onSave({
            en: named(provider.name.en),
            fr: named(provider.name.fr),
          });
        }}
      >
        <div className="flex flex-col gap-4 pt-2">
          {byService ? (
            <>
              <FormSelect
                control={form.control}
                name="service"
                label={t('onboarding.money.service')}
                isRequired
                options={providers.map((provider) => ({
                  id: provider.key,
                  label: inLanguage(provider.name, intl.locale),
                }))}
              />
              <FormTextField
                control={form.control}
                name="label"
                label={t('onboarding.money.label')}
                description={t('onboarding.money.labelHint')}
                maxLength={100}
              />
            </>
          ) : (
            <FormTextField
              control={form.control}
              name="name"
              label={nameLabel}
              {...(nameHint === undefined ? {} : { description: nameHint })}
              isRequired
              maxLength={NAME_MAX}
              autoComplete="off"
            />
          )}
          <FormProblem control={form.control} />
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button variant="ghost" onPress={onClose}>
              {t('onboarding.money.cancel')}
            </Button>
            <SubmitButton control={form.control}>
              {t('onboarding.money.save')}
            </SubmitButton>
          </div>
        </div>
      </Form>
    </Dialog>
  );
}
