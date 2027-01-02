import type { Meta, StoryObj } from '@storybook/react-vite';
import { useSample } from '../../.storybook/sample';
import { Button } from './button';
import { ItemList } from './item-list';

const meta = { title: 'Components/Item list' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

// Invented accounts, for the look only.
function MoneyPlaces() {
  const t = useSample();
  const edit = (
    <Button variant="ghost">
      {t({ en: 'Edit', fr: 'Modifier', ar: 'تعديل' })}
    </Button>
  );
  const later = t({
    en: 'Set in the next step',
    fr: 'Fixé à l’étape suivante',
    ar: 'يُحدَّد في الخطوة التالية',
  });
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <ItemList
        label={t({ en: 'Accounts', fr: 'Comptes', ar: 'الحسابات' })}
        items={[
          {
            id: 'bank',
            title: 'City Bank, current account',
            meta: t({
              en: 'Bank account',
              fr: 'Compte bancaire',
              ar: 'حساب بنكي',
            }),
            mark: { initials: 'CB', tone: 'navy' },
            aside: later,
            action: edit,
          },
          {
            id: 'wallet',
            title: 'Sunrise Pay, Shop phone',
            meta: t({
              en: 'Mobile money',
              fr: 'Monnaie mobile',
              ar: 'محفظة جوال',
            }),
            mark: { initials: 'SP', tone: 'sand' },
            aside: later,
            action: edit,
          },
          {
            id: 'till',
            title: t({
              en: 'Till, market stall',
              fr: 'Caisse, étal du marché',
              ar: 'صندوق، كشك السوق',
            }),
            meta: t({ en: 'Cash till', fr: 'Caisse', ar: 'صندوق نقدي' }),
            mark: { initials: 'TM', tone: 'mint' },
            aside: later,
            action: edit,
          },
        ]}
      />
      <ItemList
        label={t({ en: 'Accounts', fr: 'Comptes', ar: 'الحسابات' })}
        items={[]}
        empty={t({
          en: 'Nothing added yet.',
          fr: 'Rien pour l’instant.',
          ar: 'لم تتم إضافة شيء بعد.',
        })}
      />
    </div>
  );
}

export const ItemListStory: Story = {
  name: 'Item list',
  render: () => <MoneyPlaces />,
};
