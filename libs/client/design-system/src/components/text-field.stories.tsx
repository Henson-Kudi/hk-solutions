import type { Meta, StoryObj } from '@storybook/react-vite';
import { useSample } from '../../.storybook/sample';
import { TextField } from './text-field';

const meta = {
  title: 'Components/TextField',
  component: TextField,
} satisfies Meta<typeof TextField>;
export default meta;
type Story = StoryObj<typeof meta>;

function Fields() {
  const t = useSample();
  return (
    <div className="grid max-w-md gap-4">
      <TextField
        label={t({
          en: 'Business name',
          fr: 'Nom de l’entreprise',
          ar: 'اسم النشاط التجاري',
        })}
        defaultValue={t({
          en: 'Harbour Trading',
          fr: 'Boutique du Port',
          ar: 'تجارة الميناء',
        })}
        description={t({
          en: 'As it appears on your registration.',
          fr: 'Tel qu’il figure sur votre RCCM.',
          ar: 'كما يظهر في السجل التجاري.',
        })}
        isRequired
      />
      <TextField
        label={t({
          en: 'Phone number',
          fr: 'Numéro de téléphone',
          ar: 'رقم الهاتف',
        })}
        defaultValue="600000001"
        dir="ltr"
        error={t({
          en: 'Add the country code, as +237.',
          fr: 'Ajoutez l’indicatif du pays, comme +237.',
          ar: 'أضف رمز البلد، مثل ‎+971.',
        })}
      />
      <TextField
        label={t({ en: 'Amount', fr: 'Montant', ar: 'المبلغ' })}
        defaultValue="15000"
        align="end"
      />
      <TextField
        label={t({ en: 'Tax number', fr: 'NIU', ar: 'رقم التسجيل الضريبي' })}
        defaultValue="M012345678901A"
        isReadOnly
      />
      <TextField
        label={t({ en: 'Website', fr: 'Site web', ar: 'الموقع الإلكتروني' })}
        placeholder="www.example.com"
        isDisabled
      />
    </div>
  );
}

export const AllFields: Story = {
  args: { label: '' },
  render: () => <Fields />,
};
