import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import type { SortDescriptor } from 'react-aria-components';
import { renderIn } from '../testing';
import { Card } from './card';
import { DataTable, type TableColumn } from './data-table';
import { KpiGrid, KpiTile } from './kpi';
import { PageHeader } from './page-header';
import { SegmentedControl } from './segmented-control';
import { Select } from './select';
import { Tab, TabList, TabPanel, Tabs } from './tabs';

afterEach(cleanup);

interface Invoice {
  readonly id: string;
  readonly number: string;
  readonly total: string;
}
const COLUMNS: TableColumn<Invoice>[] = [
  {
    id: 'number',
    header: 'Number',
    isRowHeader: true,
    allowsSorting: true,
    render: (i) => i.number,
  },
  { id: 'total', header: 'Total', align: 'end', render: (i) => i.total },
];
const INVOICES: Invoice[] = [
  { id: 'a', number: 'INV-001', total: '1 000' },
  { id: 'b', number: 'INV-002', total: '2 500' },
];

describe('DataTable', () => {
  it('is a named grid whose rows are named by their row-header cell', () => {
    renderIn(
      'en',
      <DataTable
        label="Invoices"
        columns={COLUMNS}
        rows={INVOICES}
        emptyState="None"
      />,
    );
    const grid = screen.getByRole('grid', { name: 'Invoices' });
    expect(
      within(grid).getByRole('rowheader', { name: 'INV-002' }),
    ).toBeTruthy();
    expect(within(grid).getAllByRole('row')).toHaveLength(3);
  });

  it('shows the empty state when there are no rows', () => {
    renderIn(
      'en',
      <DataTable
        label="Invoices"
        columns={COLUMNS}
        rows={[]}
        emptyState="Create your first invoice."
      />,
    );
    expect(screen.getByText('Create your first invoice.')).toBeTruthy();
  });

  it('asks the caller to sort, and names the sorted column', async () => {
    const changes: SortDescriptor[] = [];
    function Sorted() {
      const [sort, setSort] = useState<SortDescriptor>({
        column: 'number',
        direction: 'ascending',
      });
      return (
        <DataTable
          label="Invoices"
          columns={COLUMNS}
          rows={INVOICES}
          sort={sort}
          onSortChange={(next) => {
            changes.push(next);
            setSort(next);
          }}
          emptyState="None"
        />
      );
    }
    renderIn('en', <Sorted />);
    const header = screen.getByRole('columnheader', { name: /Number/ });
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    await userEvent.click(header);
    expect(changes).toEqual([{ column: 'number', direction: 'descending' }]);
    expect(header.getAttribute('aria-sort')).toBe('descending');
  });

  it('opens a row by keyboard', async () => {
    const opened = vi.fn();
    renderIn(
      'en',
      <DataTable
        label="Invoices"
        columns={COLUMNS}
        rows={INVOICES}
        onRowAction={opened}
        emptyState="None"
      />,
    );
    await userEvent.tab();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(opened).toHaveBeenCalledWith('b');
  });
});

describe('Select', () => {
  it('chooses from its list and shows the choice', async () => {
    function Method() {
      const [id, setId] = useState<string | null>(null);
      return (
        <Select
          label="Mode de paiement"
          placeholder="Choisir"
          options={[
            { id: 'cash', label: 'Espèces' },
            { id: 'momo', label: 'Mobile money' },
          ]}
          selectedId={id}
          onSelect={setId}
        />
      );
    }
    renderIn('fr-CM', <Method />);
    const trigger = screen.getByRole('button', { name: /Mode de paiement/ });
    expect(trigger.textContent).toContain('Choisir');
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole('option', { name: 'Mobile money' }));
    expect(trigger.textContent).toContain('Mobile money');
  });

  it('reads its error with the field', () => {
    renderIn(
      'en',
      <Select
        label="Country"
        options={[]}
        selectedId={null}
        onSelect={() => undefined}
        error="Choose a country."
      />,
    );
    expect(screen.getByText('Choose a country.')).toBeTruthy();
  });
});

describe('SegmentedControl', () => {
  it('always keeps one choice', async () => {
    const chosen = vi.fn();
    renderIn(
      'en',
      <SegmentedControl
        label="Period"
        options={[
          { id: 'month', label: 'Month' },
          { id: 'year', label: 'Year' },
        ]}
        selectedId="month"
        onSelect={chosen}
      />,
    );
    expect(screen.getByRole('radiogroup', { name: 'Period' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Month' }));
    expect(chosen).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('radio', { name: 'Year' }));
    expect(chosen).toHaveBeenCalledWith('year');
  });
});

describe('Tabs', () => {
  const views = (
    <Tabs>
      <TabList label="Invoice">
        <Tab id="details">Details</Tab>
        <Tab id="payments">Payments</Tab>
      </TabList>
      <TabPanel id="details">The lines</TabPanel>
      <TabPanel id="payments">The payments</TabPanel>
    </Tabs>
  );

  it('shows the chosen tab’s panel', async () => {
    renderIn('en', views);
    expect(screen.getByRole('tabpanel').textContent).toBe('The lines');
    await userEvent.click(screen.getByRole('tab', { name: 'Payments' }));
    expect(screen.getByRole('tabpanel').textContent).toBe('The payments');
  });

  it('moves with the arrow that points forward in right to left', async () => {
    renderIn('ar-AE', views);
    await userEvent.tab();
    await userEvent.keyboard('{ArrowLeft}');
    expect(
      screen
        .getByRole('tab', { name: 'Payments' })
        .getAttribute('aria-selected'),
    ).toBe('true');
  });
});

describe('KpiTile', () => {
  it('colours a change by whether it is good news, not by its direction', () => {
    renderIn(
      'en',
      <KpiGrid>
        <KpiTile
          label="Expenses"
          value="900"
          trend={{ direction: 'up', text: '+8%', isGood: false }}
        />
        <KpiTile
          label="Overdue"
          value="3"
          trend={{ direction: 'down', text: '-2', isGood: true }}
        />
      </KpiGrid>,
    );
    expect(screen.getByText('+8%').className).toContain('text-danger');
    expect(screen.getByText('-2').className).toContain('text-positive');
    expect(screen.getAllByRole('term').map((t) => t.textContent)).toEqual([
      'Expenses',
      'Overdue',
    ]);
  });
});

describe('Card and PageHeader', () => {
  it('give the page one h1 and name each card’s region', () => {
    renderIn(
      'en',
      <>
        <PageHeader
          title="Invoices"
          description="Everything you have billed."
        />
        <Card title="Unpaid">rows</Card>
      </>,
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Invoices' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('region', { name: 'Unpaid' }).textContent,
    ).toContain('rows');
  });
});
