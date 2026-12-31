import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef } from 'react';
import { useSample } from '../../.storybook/sample';
import { Button } from './button';
import { useToast } from './toast';

/** Shows one toast of each kind on load, and a button for more. */
function Toasts() {
  const t = useSample();
  const toasts = useToast();
  const shown = useRef(false);
  const saved = {
    title: t({
      en: 'Invoice INV-0043 issued',
      fr: 'Facture INV-0043 émise',
      ar: 'تم إصدار الفاتورة INV-0043',
    }),
    description: t({
      en: 'It was sent to the customer.',
      fr: 'Elle a été envoyée au client.',
      ar: 'أُرسلت إلى العميل.',
    }),
    tone: 'positive' as const,
  };
  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    toasts.show(saved);
    toasts.show({
      title: t({ en: 'Stock is low', fr: 'Stock bas', ar: 'المخزون منخفض' }),
      description: t({
        en: '3 bags of rice left.',
        fr: 'Il reste 3 sacs de riz.',
        ar: 'تبقّى 3 أكياس من الأرز.',
      }),
      tone: 'warning',
    });
    toasts.show({
      title: t({
        en: 'The payment was not recorded',
        fr: 'Le paiement n’a pas été enregistré',
        ar: 'لم يُسجَّل الدفع',
      }),
      description: t({
        en: 'Check the amount, then try again.',
        fr: 'Vérifiez le montant, puis réessayez.',
        ar: 'تحقق من المبلغ ثم أعد المحاولة.',
      }),
      tone: 'danger',
    });
  });
  return (
    <Button onPress={() => toasts.show(saved)}>
      {t({ en: 'Show a toast', fr: 'Afficher un message', ar: 'عرض رسالة' })}
    </Button>
  );
}

const meta = { title: 'Frame/Toast', component: Toasts } satisfies Meta<
  typeof Toasts
>;
export default meta;
type Story = StoryObj<typeof meta>;

export const EachTone: Story = {};
