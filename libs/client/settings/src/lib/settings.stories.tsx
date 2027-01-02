import { FakeChart } from '@hk/client/data-client';
import { AppShell, Avatar } from '@hk/client/design-system';
import { FORMS_MESSAGES } from '@hk/client/forms';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { AccountDialog } from './account-dialog';
import { ChartOfAccounts } from './chart-page';
import { SETTINGS_MESSAGES } from './messages';
import type { ChartRights } from './pages';
import { SettingsNav } from './settings-nav';
import { SAMPLE_BRANCHES, SAMPLE_BUSINESS, sampleChart } from './samples';

/** The settings pages on the fakes. Every value is made up. */
const ALL: ChartRights = { add: true, change: true, archive: true };

function useChart(archived = false) {
  const [chart] = useState(() => {
    const made = new FakeChart();
    made.set(
      SAMPLE_BUSINESS,
      sampleChart().map((one) =>
        one.code === '601' && archived
          ? { ...one, status: 'ARCHIVED' as const }
          : one.code === '6222'
            ? {
                ...one,
                branchPolicy: 'BRANCH_RESTRICTED' as const,
                allowedBranchIds: [SAMPLE_BRANCHES[0]?.id ?? ''],
              }
            : one,
      ),
    );
    return made;
  });
  return chart;
}

function Settings({ rights = ALL }: { readonly rights?: ChartRights }) {
  const chart = useChart();
  return (
    <AppShell
      navigation={
        <SettingsNav
          business={{ name: 'Boutique Example', initials: 'BE' }}
          pages={['accounts']}
          current="accounts"
          hrefOf={(page) => `#${page}`}
          backHref="#home"
        />
      }
      topBarEnd={<Avatar initials="AM" />}
    >
      <div className="mx-auto max-w-5xl p-4 lg:p-8">
        <ChartOfAccounts
          chart={chart}
          place={{ businessId: SAMPLE_BUSINESS }}
          rights={rights}
          branches={SAMPLE_BRANCHES}
          frameworkName="XA"
        />
      </div>
    </AppShell>
  );
}

function Editing({ mode }: { readonly mode: 'add' | 'edit' | 'archived' }) {
  const chart = useChart(mode === 'archived');
  const accounts = chart.chartOf(SAMPLE_BUSINESS);
  const account = accounts.find(
    (one) => one.code === (mode === 'archived' ? '601' : '6222'),
  );
  const cash = accounts.find((one) => one.code === '571');
  return (
    <AccountDialog
      chart={chart}
      place={{ businessId: SAMPLE_BUSINESS }}
      editing={
        mode === 'add' || account === undefined
          ? {
              mode: 'add',
              ...(cash === undefined ? {} : { parentId: cash.id }),
            }
          : { mode: 'edit', account }
      }
      accounts={accounts}
      branches={SAMPLE_BRANCHES}
      mayChange
      mayArchive
      onClose={() => undefined}
      onSaved={() => undefined}
      newKey={() => 'story'}
    />
  );
}

const meta = {
  title: 'Screens/Settings',
  parameters: {
    bleed: true,
    catalogs: [FORMS_MESSAGES, SETTINGS_MESSAGES],
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ChartOfAccountsStory: Story = {
  name: 'Chart of accounts',
  tags: ['wide'],
  render: () => <Settings />,
};

export const ChartOfAccountsNarrow: Story = {
  name: 'Chart of accounts, on a phone',
  render: () => <Settings />,
};

/** Someone who may look but not change: no buttons. */
export const ChartOfAccountsViewer: Story = {
  name: 'Chart of accounts, to look at only',
  tags: ['wide'],
  render: () => (
    <Settings rights={{ add: false, change: false, archive: false }} />
  ),
};

/** Beneath an account in use: the note about taking it over. */
export const AddAccount: Story = {
  name: 'Adding an account beneath one in use',
  render: () => <Editing mode="add" />,
};

export const EditAccount: Story = {
  name: 'Changing an account, used by one branch',
  render: () => <Editing mode="edit" />,
};

export const EditArchived: Story = {
  name: 'An archived account',
  render: () => <Editing mode="archived" />,
};
