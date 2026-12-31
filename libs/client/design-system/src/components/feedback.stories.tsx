import type { Meta, StoryObj } from '@storybook/react-vite';
import { useSample } from '../../.storybook/sample';
import { Amount } from './amount';
import { Badge } from './badge';
import { Banner } from './banner';

const meta = { title: 'Components/Feedback and money' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function Banners() {
  const t = useSample();
  return (
    <div className="grid max-w-xl gap-3">
      <Banner
        title={t({
          en: 'Your trial ends on 14 January',
          fr: 'Votre essai se termine le 14 janvier',
          ar: 'تنتهي فترتك التجريبية في 14 يناير',
        })}
      >
        {t({
          en: 'Choose your products before then to keep selling.',
          fr: 'Choisissez vos produits d’ici là pour continuer à vendre.',
          ar: 'اختر منتجاتك قبل ذلك لمواصلة البيع.',
        })}
      </Banner>
      <Banner
        tone="positive"
        title={t({
          en: 'Payment received',
          fr: 'Paiement reçu',
          ar: 'تم استلام الدفعة',
        })}
      >
        {t({
          en: 'The invoice is paid in full.',
          fr: 'La facture est entièrement payée.',
          ar: 'تم دفع الفاتورة بالكامل.',
        })}
      </Banner>
      <Banner
        tone="warning"
        title={t({
          en: '3 sales are waiting to sync',
          fr: '3 ventes attendent la synchronisation',
          ar: '3 مبيعات بانتظار المزامنة',
        })}
      >
        {t({
          en: 'They will send when this device is back online.',
          fr: 'Elles partiront dès que l’appareil sera en ligne.',
          ar: 'سيتم إرسالها عند عودة الجهاز إلى الإنترنت.',
        })}
      </Banner>
      <Banner
        tone="danger"
        title={t({
          en: 'Password sign-in is paused for 52 minutes',
          fr: 'La connexion par mot de passe est suspendue 52 minutes',
          ar: 'تم إيقاف تسجيل الدخول بكلمة المرور لمدة 52 دقيقة',
        })}
      >
        {t({
          en: 'There were 10 wrong passwords in a row. Sign in with a code or a passkey instead.',
          fr: '10 mots de passe erronés de suite. Connectez-vous avec un code ou une clé d’accès.',
          ar: 'أُدخلت كلمة مرور خاطئة 10 مرات متتالية. سجّل الدخول برمز أو بمفتاح مرور بدلاً من ذلك.',
        })}
      </Banner>
    </div>
  );
}

function Badges() {
  const t = useSample();
  return (
    <div className="flex flex-wrap gap-2">
      <Badge>{t({ en: 'Draft', fr: 'Brouillon', ar: 'مسودة' })}</Badge>
      <Badge tone="brand">
        {t({ en: 'Issued', fr: 'Émise', ar: 'صادرة' })}
      </Badge>
      <Badge tone="positive">
        {t({ en: 'Paid', fr: 'Payée', ar: 'مدفوعة' })}
      </Badge>
      <Badge tone="warning">
        {t({ en: 'Due soon', fr: 'Bientôt due', ar: 'مستحقة قريباً' })}
      </Badge>
      <Badge tone="danger">
        {t({ en: 'Overdue', fr: 'En retard', ar: 'متأخرة' })}
      </Badge>
      <Badge tone="brand" dot={false}>
        {t({ en: 'Owner', fr: 'Propriétaire', ar: 'المالك' })}
      </Badge>
    </div>
  );
}

function Amounts() {
  const t = useSample();
  const row = 'flex items-baseline justify-between gap-6';
  return (
    <div className="grid max-w-xs gap-2">
      <div className={row}>
        <span>
          {t({ en: 'Subtotal', fr: 'Sous-total', ar: 'المجموع الفرعي' })}
        </span>
        <Amount amount="15000" currency="XAF" />
      </div>
      <div className={row}>
        <span>{t({ en: 'Payment', fr: 'Paiement', ar: 'دفعة' })}</span>
        <Amount amount="4000" currency="XAF" tone="in" />
      </div>
      <div className={row}>
        <span>{t({ en: 'Refund', fr: 'Remboursement', ar: 'استرداد' })}</span>
        <Amount amount="-1250.50" currency="AED" tone="auto" />
      </div>
      <div className={`${row} border-t border-border-strong pt-2`}>
        <span className="font-semibold">
          {t({ en: 'Total', fr: 'Total', ar: 'الإجمالي' })}
        </span>
        <Amount amount="17888" currency="XAF" size="xl" />
      </div>
    </div>
  );
}

export const AllBanners: Story = { render: () => <Banners /> };
export const AllBadges: Story = { render: () => <Badges /> };
export const AllAmounts: Story = { render: () => <Amounts /> };
