import type { ChartPort, Place } from '@hk/client/data-client';
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  DataTable,
  PageHeader,
  SegmentedControl,
  TextField,
  useToast,
  type TableColumn,
} from '@hk/client/design-system';
import { inLanguage } from '@hk/client/i18n';
import type { AccountView } from '@hk/contracts/core-api';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  AccountDialog,
  type AccountEditing,
  type BranchChoice,
  type SavedKind,
} from './account-dialog';
import {
  CHART_VIEWS,
  chartRows,
  usedIn,
  type ChartRow,
  type ChartView,
} from './chart-tree';
import type { ChartRights } from './pages';

export interface ChartOfAccountsProps {
  readonly chart: ChartPort;
  readonly place: Place;
  /** What the person may do: core checks again on every request. */
  readonly rights: ChartRights;
  /** The business's branches, to say who uses an account. */
  readonly branches: readonly BranchChoice[];
  /** The country's accounting framework, as "SYSCOHADA", from its pack. */
  readonly frameworkName?: string;
  /** A new idempotency key; tests give their own. */
  readonly newKey?: () => string;
}

/**
 * The chart of accounts in settings (row 4.3d): the accounts as a tree,
 * found by code or name, and added beneath another, changed, archived or
 * restored, as far as the person may.
 */
export function ChartOfAccounts({
  chart,
  place,
  rights,
  branches,
  frameworkName,
  newKey = () => crypto.randomUUID(),
}: ChartOfAccountsProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id }, values);
  const toasts = useToast();
  const [accounts, setAccounts] = useState<readonly AccountView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<ChartView>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<AccountEditing | null>(null);
  const [attempt, setAttempt] = useState(0);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setFailed(false);
      try {
        // Archived ones too: a parent's archived children stay findable.
        const list = await chart.accounts(place, signal, {
          includeArchived: true,
        });
        if (!signal?.aborted) setAccounts(list.accounts);
      } catch {
        if (!signal?.aborted) setFailed(true);
      }
    },
    [chart, place],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, attempt]);

  const shown = useMemo(
    () =>
      (accounts ?? []).filter(
        (account) => showArchived || account.status === 'ACTIVE',
      ),
    [accounts, showArchived],
  );
  const rows = useMemo(
    () => chartRows(shown, { search, view, locale: intl.locale }),
    [shown, search, view, intl.locale],
  );

  const branchName = (id: string) =>
    branches.find((branch) => branch.id === id)?.name ??
    t('settings.chart.usedIn.unknown');
  const usedInText = (account: AccountView) => {
    const used = usedIn(account, accounts ?? []);
    switch (used.kind) {
      case 'all':
        return t('settings.chart.usedIn.all');
      case 'extendable':
        return t('settings.chart.usedIn.extendable');
      case 'hidden':
        return t('settings.chart.usedIn.hidden');
      case 'own':
        return t('settings.chart.usedIn.own', {
          branch: branchName(used.branchId),
        });
      case 'some':
        return new Intl.ListFormat(intl.locale, {
          style: 'short',
          type: 'conjunction',
        }).format(used.branchIds.map(branchName));
    }
  };

  const columns: TableColumn<ChartRow>[] = [
    {
      id: 'code',
      header: t('settings.chart.column.code'),
      render: (row) => (
        <span dir="ltr" className="font-medium tabular-nums">
          {row.account.code}
        </span>
      ),
    },
    {
      id: 'account',
      header: t('settings.chart.column.account'),
      isRowHeader: true,
      render: (row) => (
        <span
          className="flex flex-wrap items-center gap-2"
          style={{ paddingInlineStart: `${row.depth * 1.25}rem` }}
        >
          <span
            className={
              row.account.isPostable
                ? row.isMatch
                  ? 'text-ink'
                  : 'text-ink-muted'
                : 'font-semibold text-ink'
            }
          >
            {inLanguage(row.account.name, intl.locale)}
          </span>
          {row.account.systemRole !== null && (
            <Badge tone="brand">{t('settings.chart.system')}</Badge>
          )}
          {row.account.status === 'ARCHIVED' && (
            <Badge tone="neutral">{t('settings.chart.archived')}</Badge>
          )}
        </span>
      ),
    },
    {
      id: 'usedIn',
      header: t('settings.chart.column.usedIn'),
      render: (row) => (
        <span className="text-ink-muted">{usedInText(row.account)}</span>
      ),
    },
    ...(rights.change || rights.archive
      ? [
          {
            id: 'actions',
            header: t('settings.chart.column.actions'),
            align: 'end' as const,
            render: (row: ChartRow) => (
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('settings.chart.editAccount', {
                  account: `${row.account.code} ${inLanguage(row.account.name, intl.locale)}`,
                })}
                onPress={() =>
                  setEditing({ mode: 'edit', account: row.account })
                }
              >
                {t('settings.chart.edit')}
              </Button>
            ),
          },
        ]
      : []),
  ];

  const onSaved = (account: AccountView, what: SavedKind) => {
    setEditing(null);
    toasts.show({
      tone: 'positive',
      title: t(`settings.chart.saved.${what}`, {
        account: `${account.code} ${inLanguage(account.name, intl.locale)}`,
      }),
    });
    void load();
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t('settings.chart.title')}
        description={
          frameworkName === undefined
            ? t('settings.chart.description')
            : t('settings.chart.descriptionOf', { framework: frameworkName })
        }
        actions={
          rights.add && accounts !== null ? (
            <Button
              variant="primary"
              onPress={() => setEditing({ mode: 'add' })}
            >
              {t('settings.chart.add')}
            </Button>
          ) : undefined
        }
      />
      {failed ? (
        <Banner tone="danger" title={t('settings.chart.failed')} announce>
          <Button variant="secondary" onPress={() => setAttempt((n) => n + 1)}>
            {t('settings.chart.retry')}
          </Button>
        </Banner>
      ) : (
        <>
          <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div className="md:w-80">
              <TextField
                label={t('settings.chart.search')}
                type="search"
                value={search}
                onChange={setSearch}
                autoComplete="off"
              />
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <SegmentedControl
                label={t('settings.chart.view')}
                options={CHART_VIEWS.map((one) => ({
                  id: one,
                  label: t(`settings.chart.view.${one}`),
                }))}
                selectedId={view}
                onSelect={(id) => setView(id as ChartView)}
              />
              <Checkbox isSelected={showArchived} onChange={setShowArchived}>
                {t('settings.chart.showArchived')}
              </Checkbox>
            </div>
          </div>
          {accounts === null ? (
            <p className="m-0 text-body text-ink-muted" role="status">
              {t('settings.chart.loading')}
            </p>
          ) : (
            <DataTable
              label={t('settings.chart.title')}
              columns={columns}
              rows={rows}
              emptyState={
                search.trim() === ''
                  ? t('settings.chart.empty')
                  : t('settings.chart.noMatch', { search: search.trim() })
              }
            />
          )}
          <p className="m-0 text-caption text-ink-subtle">
            {t('settings.chart.taxNote')}
          </p>
        </>
      )}
      {editing !== null && accounts !== null && (
        <AccountDialog
          chart={chart}
          place={place}
          editing={editing}
          accounts={accounts}
          branches={branches}
          mayChange={rights.change}
          mayArchive={rights.archive}
          onClose={() => setEditing(null)}
          onSaved={onSaved}
          newKey={newKey}
        />
      )}
    </div>
  );
}
