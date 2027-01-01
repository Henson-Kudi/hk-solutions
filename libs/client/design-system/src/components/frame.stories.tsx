import type { Meta, StoryObj } from '@storybook/react-vite';
import { useSample, type Sample } from '../../.storybook/sample';
import { ActionMenu } from './action-menu';
import { AppShell } from './app-shell';
import { Avatar } from './avatar';
import { BusinessList } from './business-list';
import { BranchSwitcher, BusinessSwitcher } from './business-switcher';
import { Button } from './button';
import { Card } from './card';
import { Dialog } from './dialog';
import {
  BankIcon,
  BookIcon,
  ChartIcon,
  DocumentIcon,
  HomeIcon,
  PeopleIcon,
  SellIcon,
  WalletIcon,
} from './icons';
import { PageHeader } from './page-header';
import { PlainLayout } from './plain-layout';
import { Sheet } from './sheet';
import { SideNav, type NavGroup } from './side-nav';
import { SyncStatus } from './sync-status';

// Invented businesses, for the look only.
function useNavigation(t: (s: Sample) => string): NavGroup[] {
  return [
    {
      id: 'start',
      items: [
        {
          id: 'home',
          icon: <HomeIcon />,
          label: t({ en: 'Home', fr: 'Accueil', ar: 'الرئيسية' }),
          href: '#',
        },
        {
          id: 'sell',
          icon: <SellIcon />,
          label: t({ en: 'Sell', fr: 'Vendre', ar: 'البيع' }),
          href: '#',
        },
      ],
    },
    {
      id: 'money',
      label: t({ en: 'Money', fr: 'Argent', ar: 'المال' }),
      items: [
        {
          id: 'sales',
          icon: <DocumentIcon />,
          label: t({ en: 'Sales', fr: 'Ventes', ar: 'المبيعات' }),
          href: '#',
          isCurrent: true,
        },
        {
          id: 'purchases',
          icon: <WalletIcon />,
          label: t({ en: 'Purchases', fr: 'Achats', ar: 'المشتريات' }),
          href: '#',
        },
        {
          id: 'banking',
          icon: <BankIcon />,
          label: t({ en: 'Banking', fr: 'Banque', ar: 'البنوك' }),
          href: '#',
          isLocked: true,
        },
        {
          id: 'contacts',
          icon: <PeopleIcon />,
          label: t({ en: 'Contacts', fr: 'Contacts', ar: 'جهات الاتصال' }),
          href: '#',
        },
      ],
    },
    {
      id: 'books',
      label: t({ en: 'Books', fr: 'Comptabilité', ar: 'الدفاتر' }),
      items: [
        {
          id: 'accounting',
          icon: <BookIcon />,
          label: t({ en: 'Accounting', fr: 'Écritures', ar: 'المحاسبة' }),
          href: '#',
        },
        {
          id: 'reports',
          icon: <ChartIcon />,
          label: t({ en: 'Reports', fr: 'Rapports', ar: 'التقارير' }),
          href: '#',
        },
        {
          id: 'settings',
          label: t({ en: 'Settings', fr: 'Paramètres', ar: 'الإعدادات' }),
          href: '#',
        },
      ],
    },
  ];
}

function Frame(props: { menuOpen?: boolean }) {
  const t = useSample();
  return (
    <AppShell
      defaultNavigationOpen={props.menuOpen}
      navigation={
        <SideNav
          business={{ name: 'Boutique du Port', initials: 'BP' }}
          groups={useNavigation(t)}
        />
      }
      topBarStart={
        <BusinessSwitcher
          businesses={[
            {
              id: 'b1',
              name: 'Boutique du Port',
              initials: 'BP',
            },
            {
              id: 'b2',
              name: 'Atelier Example',
              initials: 'AX',
              meta: 'Yaoundé',
            },
          ]}
          currentId="b1"
          onSwitch={() => undefined}
          onAdd={() => undefined}
        />
      }
      topBarMiddle={
        <BranchSwitcher
          branches={[
            { id: 'r1', name: 'Douala' },
            { id: 'r2', name: 'Yaoundé' },
          ]}
          currentId={null}
          allowAll
          onSwitch={() => undefined}
        />
      }
      topBarEnd={
        <>
          <SyncStatus state={{ kind: 'pending', count: 2 }} />
          <ActionMenu
            label={t({ en: 'Your account', fr: 'Votre compte', ar: 'حسابك' })}
            trigger={<Avatar initials="ZB" />}
            items={[
              {
                id: 'out',
                label: t({
                  en: 'Sign out',
                  fr: 'Se déconnecter',
                  ar: 'تسجيل الخروج',
                }),
              },
            ]}
            onAction={() => undefined}
          />
        </>
      }
    >
      <PageHeader
        title={t({ en: 'Sales', fr: 'Ventes', ar: 'المبيعات' })}
        description={t({
          en: 'Invoices, receipts and credit notes.',
          fr: 'Factures, reçus et avoirs.',
          ar: 'الفواتير والإيصالات والإشعارات الدائنة.',
        })}
        actions={
          <Button variant="primary">
            {t({
              en: 'New invoice',
              fr: 'Nouvelle facture',
              ar: 'فاتورة جديدة',
            })}
          </Button>
        }
      />
      <Card
        title={t({ en: 'This week', fr: 'Cette semaine', ar: 'هذا الأسبوع' })}
      >
        <p className="m-0 text-ink-muted">—</p>
      </Card>
    </AppShell>
  );
}

function SyncStates() {
  return (
    <div className="flex flex-wrap gap-3">
      <SyncStatus state={{ kind: 'synced' }} />
      <SyncStatus state={{ kind: 'pending', count: 1 }} />
      <SyncStatus state={{ kind: 'offline' }} />
      <SyncStatus state={{ kind: 'error' }} />
    </div>
  );
}

function VoidDialog() {
  const t = useSample();
  return (
    <Dialog
      isOpen
      role="alertdialog"
      title={t({
        en: 'Void invoice INV-0043?',
        fr: 'Annuler la facture INV-0043 ?',
        ar: 'إلغاء الفاتورة INV-0043؟',
      })}
      actions={
        <>
          <Button slot="close">
            {t({ en: 'Keep it', fr: 'La garder', ar: 'الإبقاء عليها' })}
          </Button>
          <Button variant="danger">
            {t({
              en: 'Void invoice',
              fr: 'Annuler la facture',
              ar: 'إلغاء الفاتورة',
            })}
          </Button>
        </>
      }
    >
      {t({
        en: 'A credit note will reverse it in the books. The customer keeps their copy.',
        fr: 'Un avoir l’annulera en comptabilité. Le client garde son exemplaire.',
        ar: 'سيعكسها إشعار دائن في الدفاتر. يحتفظ العميل بنسخته.',
      })}
    </Dialog>
  );
}

function DetailsSheet() {
  const t = useSample();
  return (
    <Sheet
      isOpen
      title={t({
        en: 'Boutique du Port',
        fr: 'Boutique du Port',
        ar: 'Boutique du Port',
      })}
    >
      <p className="m-0 text-ink-muted">
        {t({
          en: 'Customer since March. Pays by mobile money.',
          fr: 'Client depuis mars. Paie par mobile money.',
          ar: 'عميل منذ مارس. يدفع عبر الهاتف المحمول.',
        })}
      </p>
    </Sheet>
  );
}

function ChooseBusiness() {
  const t = useSample();
  return (
    <PlainLayout
      title={t({
        en: 'Choose a business',
        fr: 'Choisissez une entreprise',
        ar: 'اختر نشاطًا تجاريًا',
      })}
      description={t({
        en: 'You work in 2 businesses. You can switch at any time from the top bar.',
        fr: 'Vous travaillez dans 2 entreprises. Vous pouvez en changer à tout moment depuis la barre du haut.',
        ar: 'تعمل في نشاطين تجاريين. يمكنك التبديل في أي وقت من الشريط العلوي.',
      })}
      topBarEnd={<Avatar initials="ZB" />}
    >
      <BusinessList
        businesses={[
          {
            id: 'b1',
            name: 'Boutique du Port',
            initials: 'BP',
            meta: t({ en: 'Cameroon', fr: 'Cameroun', ar: 'الكاميرون' }),
            badge: {
              label: t({ en: 'Owner', fr: 'Propriétaire', ar: 'المالك' }),
              tone: 'brand',
            },
            href: '#',
          },
          {
            id: 'b2',
            name: 'Atelier Example',
            initials: 'AX',
            meta: t({
              en: 'United Arab Emirates',
              fr: 'Émirats arabes unis',
              ar: 'الإمارات العربية المتحدة',
            }),
            badge: {
              label: t({ en: 'Accountant', fr: 'Comptable', ar: 'محاسب' }),
            },
            href: '#',
          },
        ]}
      />
    </PlainLayout>
  );
}

const meta = {
  title: 'Frame/App',
  component: Frame,
  parameters: { bleed: true },
} satisfies Meta<typeof Frame>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Desktop: Story = { tags: ['wide'] };
export const PhoneMenuOpen: Story = { args: { menuOpen: true } };
export const SyncChips: Story = {
  parameters: { bleed: false },
  render: () => <SyncStates />,
};
export const ConfirmDialog: Story = { render: () => <VoidDialog /> };
export const SideSheet: Story = { render: () => <DetailsSheet /> };
export const BusinessChoice: Story = {
  parameters: { bleed: true },
  render: () => <ChooseBusiness />,
};
