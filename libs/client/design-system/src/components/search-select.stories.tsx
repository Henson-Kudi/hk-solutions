import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { useSample } from '../../.storybook/sample';
import { SearchSelect, type SearchSelectItem } from './search-select';

const CUSTOMERS: SearchSelectItem[] = [
  { id: 'c1', label: 'Éloïse Mbarga', description: '+237 6 00 00 00 01' },
  { id: 'c2', label: 'Boutique du Port', description: 'Douala' },
  { id: 'c3', label: 'Ada Example', description: 'Yaoundé' },
  { id: 'c4', label: 'تجارة الميناء', description: 'دبي' },
];

function Customer(props: { invalid?: boolean; preselected?: string }) {
  const t = useSample();
  const [selected, setSelected] = useState<string | null>(
    props.preselected ?? null,
  );
  return (
    <div className="max-w-md">
      <SearchSelect
        label={t({ en: 'Customer', fr: 'Client', ar: 'العميل' })}
        items={CUSTOMERS}
        selectedId={selected}
        onSelect={setSelected}
        placeholder={t({
          en: 'Type a name or a phone number',
          fr: 'Tapez un nom ou un numéro',
          ar: 'اكتب اسماً أو رقم هاتف',
        })}
        description={t({
          en: 'A credit sale needs a named customer.',
          fr: 'Une vente à crédit demande un client nommé.',
          ar: 'البيع الآجل يتطلب عميلاً محدداً.',
        })}
        error={
          props.invalid
            ? t({
                en: 'Choose a customer for a credit sale.',
                fr: 'Choisissez un client pour la vente à crédit.',
                ar: 'اختر عميلاً للبيع الآجل.',
              })
            : undefined
        }
        isRequired
      />
    </div>
  );
}

const meta = {
  title: 'Components/SearchSelect',
  component: Customer,
} satisfies Meta<typeof Customer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Chosen: Story = { args: { preselected: 'c2' } };
export const Invalid: Story = { args: { invalid: true } };
