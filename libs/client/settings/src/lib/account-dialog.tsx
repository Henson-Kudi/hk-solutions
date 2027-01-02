import type { ChartPort, Place } from '@hk/client/data-client';
import { Banner, Button, CheckCards, Dialog } from '@hk/client/design-system';
import {
  FORM_PROBLEM,
  Form,
  FormProblem,
  FormSearchSelect,
  FormSelect,
  FormTextField,
  SubmitButton,
  choice,
  problemOf,
  useZodForm,
} from '@hk/client/forms';
import { inLanguage } from '@hk/client/i18n';
import type { AccountView, ChangeAccountRequest } from '@hk/contracts/core-api';
import { useMemo, useState } from 'react';
import { useIntl, type IntlShape } from 'react-intl';
import { z } from 'zod';

const CODE_MAX = 100;
const NAME_MAX = 300;
const POLICIES = [
  'INHERIT',
  'BRANCH_EXTENDABLE',
  'BRANCH_RESTRICTED',
  'HIDDEN_IN_BRANCHES',
] as const;
type Policy = (typeof POLICIES)[number];

/** A branch of the business, to choose who may use an account. */
export interface BranchChoice {
  readonly id: string;
  readonly name: string;
}

/** Adding an account beneath another, or changing one. */
export type AccountEditing =
  | { readonly mode: 'add'; readonly parentId?: string }
  | { readonly mode: 'edit'; readonly account: AccountView };

export interface AccountDialogProps {
  readonly chart: ChartPort;
  readonly place: Place;
  readonly editing: AccountEditing;
  /** The chart as it was read, archived accounts too. */
  readonly accounts: readonly AccountView[];
  readonly branches: readonly BranchChoice[];
  readonly mayChange: boolean;
  readonly mayArchive: boolean;
  readonly onClose: () => void;
  /** After a change core took: the account as it is now. */
  readonly onSaved: (account: AccountView, what: SavedKind) => void;
  readonly newKey: () => string;
}

export type SavedKind = 'added' | 'changed' | 'archived' | 'restored';

/**
 * Core's refusal in the settings' own words, under
 * "settings.chart.problem.<code>", when it has them; else null.
 */
export function refusalText(intl: IntlShape, thrown: unknown): string | null {
  const code = problemOf(thrown)?.code;
  if (code === undefined) return null;
  const id = `settings.chart.problem.${code}`;
  return id in intl.messages ? intl.formatMessage({ id }) : null;
}

const labelOf = (account: AccountView, locale: string) =>
  `${account.code} ${inLanguage(account.name, locale)}`;

/** The dialog that adds an account or changes one. */
export function AccountDialog(props: AccountDialogProps) {
  return props.editing.mode === 'add' ? (
    <AddAccount {...props} parentId={props.editing.parentId} />
  ) : (
    <EditAccount {...props} account={props.editing.account} />
  );
}

/** A request's key: kept after a lost answer, new after a refusal. */
function useKey(newKey: () => string) {
  const [key, setKey] = useState(newKey);
  return {
    key,
    afterFailure: (thrown: unknown) => {
      if (problemOf(thrown) !== undefined) setKey(newKey());
    },
  };
}

function AddAccount({
  chart,
  place,
  accounts,
  parentId,
  onClose,
  onSaved,
  newKey,
}: AccountDialogProps & { readonly parentId: string | undefined }) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const { key, afterFailure } = useKey(newKey);
  // Core asked for the new account to take over its parent's balance.
  const [heirAsked, setHeirAsked] = useState<string | null>(null);
  const schema = useMemo(
    () =>
      z.object({
        parentId: choice(),
        code: z.string().trim().min(1).max(CODE_MAX),
        en: z.string().trim().min(1).max(NAME_MAX),
        fr: z.string().trim().min(1).max(NAME_MAX),
      }),
    [],
  );
  const form = useZodForm(schema, {
    defaultValues: { parentId: parentId ?? null, code: '', en: '', fr: '' },
  });
  const parents = accounts
    .filter((account) => account.status === 'ACTIVE')
    .map((account) => ({
      id: account.id,
      label: labelOf(account, intl.locale),
    }));
  const chosen = accounts.find(
    (account) => account.id === form.watch('parentId'),
  );
  // A parent that plays a role hands it to its first sub-account.
  const takesOver =
    chosen !== undefined &&
    (heirAsked === chosen.id ||
      (chosen.systemRole !== null &&
        !accounts.some(
          (one) => one.parentId === chosen.id && one.status === 'ACTIVE',
        )));
  const title = t('settings.chart.add.title');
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
          try {
            const added = await chart.addAccount(
              place,
              {
                code: values.code,
                name: { en: values.en, fr: values.fr },
                parentId: values.parentId,
                ...(takesOver ? { takesOverParent: true } : {}),
              },
              key,
            );
            onSaved(added.account, 'added');
          } catch (thrown) {
            afterFailure(thrown);
            if (problemOf(thrown)?.code === 'ACCOUNTS_PARENT_NEEDS_HEIR') {
              // Asked before it is sent again: the person reads the note.
              setHeirAsked(values.parentId);
              return;
            }
            const text = refusalText(intl, thrown);
            if (text === null) throw thrown;
            form.setError(FORM_PROBLEM, { type: 'server', message: text });
          }
        }}
      >
        <div className="flex flex-col gap-4 pt-2">
          <FormSearchSelect
            control={form.control}
            name="parentId"
            label={t('settings.chart.add.parent')}
            description={t('settings.chart.add.parentHint')}
            items={parents}
            isRequired
            emptyMessage={t('settings.chart.add.noParent')}
          />
          {takesOver && chosen !== undefined && (
            <Banner
              tone="info"
              title={t('settings.chart.add.takesOver', {
                parent: labelOf(chosen, intl.locale),
              })}
            >
              {t('settings.chart.add.takesOverText', {
                parent: labelOf(chosen, intl.locale),
              })}
            </Banner>
          )}
          <FormTextField
            control={form.control}
            name="code"
            label={t('settings.chart.field.code')}
            description={
              chosen === undefined
                ? undefined
                : t('settings.chart.add.codeHint', { code: chosen.code })
            }
            isRequired
            maxLength={CODE_MAX}
            autoComplete="off"
            dir="ltr"
          />
          <FormTextField
            control={form.control}
            name="en"
            label={t('settings.chart.field.nameEn')}
            isRequired
            maxLength={NAME_MAX}
            autoComplete="off"
          />
          <FormTextField
            control={form.control}
            name="fr"
            label={t('settings.chart.field.nameFr')}
            isRequired
            maxLength={NAME_MAX}
            autoComplete="off"
          />
          <FormProblem control={form.control} />
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button variant="ghost" onPress={onClose}>
              {t('settings.chart.cancel')}
            </Button>
            <SubmitButton control={form.control}>
              {takesOver
                ? t('settings.chart.add.saveTakingOver')
                : t('settings.chart.add.save')}
            </SubmitButton>
          </div>
        </div>
      </Form>
    </Dialog>
  );
}

function EditAccount({
  chart,
  place,
  account,
  branches,
  mayChange,
  mayArchive,
  onClose,
  onSaved,
  newKey,
}: AccountDialogProps & { readonly account: AccountView }) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const { key, afterFailure } = useKey(newKey);
  const archive = useKey(newKey);
  const [busy, setBusy] = useState(false);
  const archived = account.status === 'ARCHIVED';
  // Seen, not changed: archived, or the person may only archive.
  const readOnly = archived || !mayChange;
  const schema = useMemo(
    () =>
      z
        .object({
          code: z.string().trim().min(1).max(CODE_MAX),
          en: z.string().trim().min(1).max(NAME_MAX),
          fr: z.string().trim().min(1).max(NAME_MAX),
          currency: z
            .string()
            .trim()
            .toUpperCase()
            .refine((value) => value === '' || /^[A-Z]{3}$/.test(value), {
              message: 'settings.chart.field.currencyInvalid',
            }),
          policy: z.enum(POLICIES),
          allowed: z.array(z.string()),
        })
        .refine(
          (value) =>
            value.policy !== 'BRANCH_RESTRICTED' || value.allowed.length > 0,
          { path: ['allowed'], message: 'settings.chart.field.branchesNeeded' },
        ),
    [],
  );
  const form = useZodForm(schema, {
    defaultValues: {
      code: account.code,
      en: account.name.en,
      fr: account.name.fr,
      currency: account.currency ?? '',
      policy: account.branchPolicy,
      allowed: [...(account.allowedBranchIds ?? [])],
    },
  });
  const policy = form.watch('policy');
  const allowed = form.watch('allowed');
  const allowedError = form.formState.errors.allowed?.message;
  const title = t('settings.chart.edit.title', {
    account: labelOf(account, intl.locale),
  });

  const refused = (thrown: unknown) => {
    const text = refusalText(intl, thrown);
    if (text === null) throw thrown;
    form.setError(FORM_PROBLEM, { type: 'server', message: text });
  };

  const archiveOrRestore = async () => {
    setBusy(true);
    form.clearErrors(FORM_PROBLEM);
    try {
      const saved = archived
        ? await chart.restoreAccount(place, account.id, archive.key)
        : await chart.archiveAccount(place, account.id, archive.key);
      onSaved(saved, archived ? 'restored' : 'archived');
    } catch (thrown) {
      archive.afterFailure(thrown);
      const text = refusalText(intl, thrown);
      form.setError(FORM_PROBLEM, {
        type: 'server',
        message: text ?? t('settings.chart.problem.other'),
      });
    } finally {
      setBusy(false);
    }
  };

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
          const change: Partial<Omit<ChangeAccountRequest, 'version'>> = {};
          const name = { en: values.en, fr: values.fr };
          if (name.en !== account.name.en || name.fr !== account.name.fr)
            Object.assign(change, { name });
          if (values.code !== account.code)
            Object.assign(change, { code: values.code });
          const currency = values.currency === '' ? null : values.currency;
          if (currency !== account.currency)
            Object.assign(change, { currency });
          const allowedIds =
            values.policy === 'BRANCH_RESTRICTED' ? values.allowed : null;
          if (
            values.policy !== account.branchPolicy ||
            JSON.stringify(allowedIds) !==
              JSON.stringify(account.allowedBranchIds)
          )
            Object.assign(change, {
              branchPolicy: values.policy,
              allowedBranchIds: allowedIds,
            });
          if (Object.keys(change).length === 0) {
            onClose();
            return;
          }
          try {
            const saved = await chart.changeAccount(
              place,
              account.id,
              { ...change, version: account.version },
              key,
            );
            onSaved(saved, 'changed');
          } catch (thrown) {
            afterFailure(thrown);
            refused(thrown);
          }
        }}
      >
        <div className="flex flex-col gap-4 pt-2">
          {archived && (
            <Banner tone="warning" title={t('settings.chart.edit.archived')} />
          )}
          <FormTextField
            control={form.control}
            name="code"
            label={t('settings.chart.field.code')}
            {...(account.locked
              ? { description: t('settings.chart.edit.codeLocked') }
              : {})}
            isRequired
            isDisabled={account.locked || readOnly}
            maxLength={CODE_MAX}
            autoComplete="off"
            dir="ltr"
          />
          <FormTextField
            control={form.control}
            name="en"
            label={t('settings.chart.field.nameEn')}
            isRequired
            isDisabled={readOnly}
            maxLength={NAME_MAX}
            autoComplete="off"
          />
          <FormTextField
            control={form.control}
            name="fr"
            label={t('settings.chart.field.nameFr')}
            isRequired
            isDisabled={readOnly}
            maxLength={NAME_MAX}
            autoComplete="off"
          />
          <FormTextField
            control={form.control}
            name="currency"
            label={t('settings.chart.field.currency')}
            description={t('settings.chart.field.currencyHint')}
            isDisabled={readOnly}
            maxLength={3}
            autoComplete="off"
            dir="ltr"
          />
          <FormSelect
            control={form.control}
            name="policy"
            label={t('settings.chart.field.policy')}
            isDisabled={readOnly}
            options={POLICIES.map((one) => ({
              id: one,
              label: t(`settings.chart.policy.${one}`),
            }))}
            description={t(`settings.chart.policy.${policy}.text`)}
          />
          {policy === 'BRANCH_RESTRICTED' && (
            <div className="flex flex-col gap-1.5">
              <CheckCards
                label={t('settings.chart.field.branches')}
                columns={1}
                options={branches.map((branch) => ({
                  id: branch.id,
                  title: branch.name,
                  isDisabled: readOnly,
                }))}
                selectedIds={allowed}
                onChange={(ids) =>
                  form.setValue('allowed', [...ids], {
                    shouldValidate: form.formState.isSubmitted,
                  })
                }
              />
              {allowedError !== undefined && (
                <p role="alert" className="m-0 text-caption text-danger">
                  {allowedError}
                </p>
              )}
            </div>
          )}
          <FormProblem control={form.control} />
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            {mayArchive && !account.locked && (
              <Button
                variant={archived ? 'secondary' : 'danger'}
                isDisabled={busy}
                onPress={() => void archiveOrRestore()}
              >
                {archived
                  ? t('settings.chart.edit.restore')
                  : t('settings.chart.edit.archive')}
              </Button>
            )}
            <span className="me-auto" />
            <Button variant="ghost" onPress={onClose}>
              {t('settings.chart.cancel')}
            </Button>
            {!readOnly && (
              <SubmitButton control={form.control}>
                {t('settings.chart.edit.save')}
              </SubmitButton>
            )}
          </div>
        </div>
      </Form>
    </Dialog>
  );
}

export type { Policy };
