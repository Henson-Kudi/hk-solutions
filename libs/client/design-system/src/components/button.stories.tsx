import type { Meta, StoryObj } from '@storybook/react-vite';
import { useSample } from '../../.storybook/sample';
import { Button } from './button';

const meta = { title: 'Components/Button', component: Button } satisfies Meta<
  typeof Button
>;
export default meta;
type Story = StoryObj<typeof meta>;

const ISSUE = {
  en: 'Issue invoice',
  fr: 'Émettre la facture',
  ar: 'إصدار الفاتورة',
};
const DRAFT = {
  en: 'Save as draft',
  fr: 'Enregistrer le brouillon',
  ar: 'حفظ كمسودة',
};
const PREVIEW = { en: 'Preview', fr: 'Aperçu', ar: 'معاينة' };
const DELETE = {
  en: 'Delete draft',
  fr: 'Supprimer le brouillon',
  ar: 'حذف المسودة',
};
const SAVE = { en: 'Save changes', fr: 'Enregistrer', ar: 'حفظ التغييرات' };
const PASSKEY = {
  en: 'Sign in with a passkey',
  fr: 'Se connecter avec une clé d’accès',
  ar: 'تسجيل الدخول بمفتاح المرور',
};

function Variants() {
  const t = useSample();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="primary">{t(ISSUE)}</Button>
      <Button variant="secondary">{t(DRAFT)}</Button>
      <Button variant="ghost">{t(PREVIEW)}</Button>
      <Button variant="danger">{t(DELETE)}</Button>
    </div>
  );
}

function Sizes() {
  const t = useSample();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button size="sm">{t(SAVE)}</Button>
      <Button size="md">{t(SAVE)}</Button>
      <Button size="lg" variant="primary">
        {t(SAVE)}
      </Button>
    </div>
  );
}

function States() {
  const t = useSample();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="primary" isPending>
        {t(ISSUE)}
      </Button>
      <Button variant="primary" isDisabled>
        {t(ISSUE)}
      </Button>
      <Button variant="secondary" isDisabled>
        {t(DRAFT)}
      </Button>
    </div>
  );
}

function Block() {
  const t = useSample();
  return (
    <div className="max-w-sm">
      <Button variant="primary" size="lg" block>
        {t(PASSKEY)}
      </Button>
    </div>
  );
}

export const AllVariants: Story = {
  args: { children: '' },
  render: () => <Variants />,
};
export const AllSizes: Story = {
  args: { children: '' },
  render: () => <Sizes />,
};
export const AllStates: Story = {
  args: { children: '' },
  render: () => <States />,
};
export const FullWidth: Story = {
  args: { children: '' },
  render: () => <Block />,
};
