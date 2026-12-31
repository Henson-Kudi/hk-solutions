import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import type { SortDescriptor } from 'react-aria-components';
import { useSample } from '../../.storybook/sample';
import { Amount } from './amount';
import { Badge } from './badge';
import { Button } from './button';
import { Card } from './card';
import { DataTable, type TableColumn } from './data-table';
import { KpiGrid, KpiTile } from './kpi';
import { PageHeader } from './page-header';
import { SegmentedControl } from './segmented-control';
import { Select } from './select';
import { Tab, TabList, TabPanel, Tabs } from './tabs';

interface Invoice {
  readonly id: string;
  readonly number: string;
  readonly customer: string;
  readonly total: string;
  readonly paid: boolean;
}
// Invented customers and amounts, for the look only.
const INVOICES: Invoice[] = [
  {
    id: '1',
    number: 'INV-0042',
    customer: 'Boutique du Port',
    total: '125000',
    paid: true,
  },
  {
    id: '2',
    number: 'INV-0043',
    customer: 'Éloïse Mbarga',
    total: '18500',
    paid: false,
  },
  {
    id: '3',
    number: 'INV-0044',
    customer: 'تجارة الميناء',
    total: '2400750',
    paid: false,
  },
];

function InvoicesPage(props: { empty?: boolean }) {
  const t = useSample();
  const [sort, setSort] = useState<SortDescriptor>({
    column: 'number',
    direction: 'descending',
  });
  const [period, setPeriod] = useState('month');
  const columns: TableColumn<Invoice>[] = [
    {
      id: 'number',
      header: t({ en: 'Number', fr: 'Numéro', ar: 'الرقم' }),
      isRowHeader: true,
      allowsSorting: true,
      render: (i) => i.number,
    },
    {
      id: 'customer',
      header: t({ en: 'Customer', fr: 'Client', ar: 'العميل' }),
      render: (i) => i.customer,
    },
    {
      id: 'status',
      header: t({ en: 'Status', fr: 'Statut', ar: 'الحالة' }),
      render: (i) =>
        i.paid ? (
          <Badge tone="positive">
            {t({ en: 'Paid', fr: 'Payée', ar: 'مدفوعة' })}
          </Badge>
        ) : (
          <Badge tone="warning">
            {t({ en: 'Unpaid', fr: 'Impayée', ar: 'غير مدفوعة' })}
          </Badge>
        ),
    },
    {
      id: 'total',
      header: t({ en: 'Total', fr: 'Total', ar: 'الإجمالي' }),
      align: 'end',
      allowsSorting: true,
      render: (i) => <Amount amount={i.total} currency="XAF" />,
    },
  ];
  return (
    <div className="max-w-4xl">
      <PageHeader
        title={t({ en: 'Invoices', fr: 'Factures', ar: 'الفواتير' })}
        description={t({
          en: 'Everything you have billed, newest first.',
          fr: 'Tout ce que vous avez facturé, du plus récent au plus ancien.',
          ar: 'كل ما أصدرته من فواتير، الأحدث أولاً.',
        })}
        actions={
          <>
            <SegmentedControl
              label={t({ en: 'Period', fr: 'Période', ar: 'الفترة' })}
              options={[
                {
                  id: 'month',
                  label: t({ en: 'Month', fr: 'Mois', ar: 'شهر' }),
                },
                {
                  id: 'year',
                  label: t({ en: 'Year', fr: 'Année', ar: 'سنة' }),
                },
              ]}
              selectedId={period}
              onSelect={setPeriod}
            />
            <Button variant="primary">
              {t({
                en: 'New invoice',
                fr: 'Nouvelle facture',
                ar: 'فاتورة جديدة',
              })}
            </Button>
          </>
        }
      />
      <DataTable
        label={t({ en: 'Invoices', fr: 'Factures', ar: 'الفواتير' })}
        columns={columns}
        rows={props.empty ? [] : INVOICES}
        sort={sort}
        onSortChange={setSort}
        emptyState={t({
          en: 'No invoices yet. Create one to bill a customer.',
          fr: 'Aucune facture. Créez-en une pour facturer un client.',
          ar: 'لا توجد فواتير بعد. أنشئ فاتورة لمطالبة عميل.',
        })}
        footer={
          props.empty
            ? undefined
            : t({ en: '3 invoices', fr: '3 factures', ar: '3 فواتير' })
        }
      />
    </div>
  );
}

function Dashboard() {
  const t = useSample();
  return (
    <div className="max-w-4xl">
      <KpiGrid>
        <KpiTile
          label={t({
            en: 'Sales this month',
            fr: 'Ventes du mois',
            ar: 'مبيعات هذا الشهر',
          })}
          value={<Amount amount="2544250" currency="XAF" />}
          trend={{ direction: 'up', text: '+12%', isGood: true }}
          meta={t({
            en: 'on last month',
            fr: 'sur le mois dernier',
            ar: 'عن الشهر الماضي',
          })}
        />
        <KpiTile
          label={t({ en: 'Expenses', fr: 'Dépenses', ar: 'المصروفات' })}
          value={<Amount amount="903000" currency="XAF" />}
          trend={{ direction: 'up', text: '+8%', isGood: false }}
          meta={t({
            en: 'on last month',
            fr: 'sur le mois dernier',
            ar: 'عن الشهر الماضي',
          })}
        />
        <KpiTile
          label={t({
            en: 'Unpaid invoices',
            fr: 'Factures impayées',
            ar: 'فواتير غير مدفوعة',
          })}
          value="7"
          meta={t({
            en: '2 are overdue',
            fr: 'dont 2 en retard',
            ar: '2 منها متأخرة',
          })}
        />
      </KpiGrid>
    </div>
  );
}

function InvoiceViews() {
  const t = useSample();
  const [method, setMethod] = useState<string | null>('momo');
  return (
    <div className="max-w-2xl">
      <Tabs defaultSelectedId="payments">
        <TabList
          label={t({
            en: 'Invoice INV-0043',
            fr: 'Facture INV-0043',
            ar: 'الفاتورة INV-0043',
          })}
        >
          <Tab id="details">
            {t({ en: 'Details', fr: 'Détails', ar: 'التفاصيل' })}
          </Tab>
          <Tab id="payments">
            {t({ en: 'Payments', fr: 'Paiements', ar: 'الدفعات' })}
          </Tab>
          <Tab id="history">
            {t({ en: 'History', fr: 'Historique', ar: 'السجل' })}
          </Tab>
        </TabList>
        <TabPanel id="details">—</TabPanel>
        <TabPanel id="payments">
          <Card
            title={t({
              en: 'Record a payment',
              fr: 'Enregistrer un paiement',
              ar: 'تسجيل دفعة',
            })}
            description={t({
              en: 'Money received for this invoice.',
              fr: 'L’argent reçu pour cette facture.',
              ar: 'المبلغ المستلم لهذه الفاتورة.',
            })}
          >
            <div className="max-w-xs">
              <Select
                label={t({
                  en: 'Payment method',
                  fr: 'Mode de paiement',
                  ar: 'طريقة الدفع',
                })}
                options={[
                  {
                    id: 'cash',
                    label: t({ en: 'Cash', fr: 'Espèces', ar: 'نقداً' }),
                  },
                  { id: 'momo', label: 'Mobile money' },
                  {
                    id: 'bank',
                    label: t({
                      en: 'Bank transfer',
                      fr: 'Virement',
                      ar: 'تحويل بنكي',
                    }),
                  },
                ]}
                selectedId={method}
                onSelect={setMethod}
                isRequired
              />
            </div>
          </Card>
        </TabPanel>
        <TabPanel id="history">—</TabPanel>
      </Tabs>
    </div>
  );
}

const meta = {
  title: 'Layout/Pages',
  component: InvoicesPage,
} satisfies Meta<typeof InvoicesPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const InvoiceList: Story = {};
export const InvoiceListEmpty: Story = { args: { empty: true } };
export const DashboardTiles: Story = { render: () => <Dashboard /> };
export const TabsCardAndSelect: Story = { render: () => <InvoiceViews /> };
