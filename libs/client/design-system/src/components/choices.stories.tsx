import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { useSample } from '../../.storybook/sample';
import { Badge } from './badge';
import { CheckCards } from './check-cards';
import { Checkbox } from './checkbox';
import { ChoiceCards } from './choice-cards';
import { CopyButton } from './copy-button';
import { PhoneIcon, PasskeyIcon } from './icons';
import { QrCode } from './qr-code';

const meta = { title: 'Components/Choices and codes' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function Cards() {
  const t = useSample();
  const [chosen, setChosen] = useState('passkey');
  return (
    <div className="max-w-lg">
      <ChoiceCards
        label={t({
          en: 'How to secure your account',
          fr: 'Comment protéger votre compte',
          ar: 'كيف تحمي حسابك',
        })}
        labelVisible
        selectedId={chosen}
        onSelect={setChosen}
        options={[
          {
            id: 'passkey',
            icon: <PasskeyIcon />,
            title: t({ en: 'Passkey', fr: 'Clé d’accès', ar: 'مفتاح المرور' }),
            badge: (
              <Badge tone="positive">
                {t({ en: 'Recommended', fr: 'Conseillé', ar: 'موصى به' })}
              </Badge>
            ),
            description: t({
              en: 'Your fingerprint, face or screen lock. Nothing to type.',
              fr: 'Votre empreinte, votre visage ou le verrouillage de l’écran. Rien à taper.',
              ar: 'بصمتك أو وجهك أو قفل الشاشة. لا شيء لكتابته.',
            }),
          },
          {
            id: 'app',
            icon: <PhoneIcon />,
            title: t({
              en: 'Authenticator app',
              fr: 'Application d’authentification',
              ar: 'تطبيق المصادقة',
            }),
            description: t({
              en: 'A 6-digit code from an app on your phone.',
              fr: 'Un code à 6 chiffres d’une application sur votre téléphone.',
              ar: 'رمز من 6 أرقام من تطبيق على هاتفك.',
            }),
          },
          {
            id: 'off',
            title: t({
              en: 'Security key',
              fr: 'Clé de sécurité',
              ar: 'مفتاح الأمان',
            }),
            isDisabled: true,
          },
        ]}
      />
    </div>
  );
}

export const ChoiceCardsStory: Story = {
  name: 'Choice cards',
  render: () => <Cards />,
};

function Ticks() {
  const t = useSample();
  const [chosen, setChosen] = useState<string[]>(['sales', 'inventory']);
  return (
    <div className="max-w-2xl">
      <CheckCards
        label={t({
          en: 'Choose what you need',
          fr: 'Choisissez ce qu’il vous faut',
          ar: 'اختر ما تحتاجه',
        })}
        labelVisible
        selectedIds={chosen}
        onChange={setChosen}
        options={[
          {
            id: 'core',
            title: t({ en: 'Core', fr: 'Socle', ar: 'الأساس' }),
            description: t({
              en: 'Your books, contacts and documents.',
              fr: 'Vos comptes, contacts et documents.',
              ar: 'حساباتك وجهات الاتصال والمستندات.',
            }),
            badge: (
              <Badge>
                {t({
                  en: 'Always on',
                  fr: 'Toujours inclus',
                  ar: 'مفعّل دائمًا',
                })}
              </Badge>
            ),
            isLocked: true,
          },
          {
            id: 'sales',
            title: t({ en: 'Invoicing', fr: 'Facturation', ar: 'الفوترة' }),
            description: t({
              en: 'Quotes, invoices, payments and reminders.',
              fr: 'Devis, factures, paiements et relances.',
              ar: 'عروض الأسعار والفواتير والمدفوعات والتذكيرات.',
            }),
          },
          {
            id: 'inventory',
            title: t({ en: 'Inventory', fr: 'Stock', ar: 'المخزون' }),
            description: t({
              en: 'Stock in each branch and warehouse.',
              fr: 'Le stock de chaque agence et entrepôt.',
              ar: 'المخزون في كل فرع ومستودع.',
            }),
            note: t({
              en: 'Added for Point of sale',
              fr: 'Ajouté pour la caisse',
              ar: 'أضيف لنقطة البيع',
            }),
          },
          {
            id: 'pos',
            title: t({ en: 'Point of sale', fr: 'Caisse', ar: 'نقطة البيع' }),
            badge: (
              <Badge tone="warning">
                {t({ en: 'Beta', fr: 'Bêta', ar: 'تجريبي' })}
              </Badge>
            ),
            description: t({
              en: 'Tills that keep selling offline.',
              fr: 'Des caisses qui vendent même hors ligne.',
              ar: 'صناديق تواصل البيع دون اتصال.',
            }),
          },
        ]}
      />
    </div>
  );
}

/** Any number ticked: one locked, one with a note. */
export const CheckCardsStory: Story = {
  name: 'Check cards',
  render: () => <Ticks />,
};

function Codes() {
  const t = useSample();
  const [saved, setSaved] = useState(false);
  return (
    <div className="grid max-w-lg gap-5">
      <div className="flex items-center gap-5">
        <QrCode
          value="otpauth://totp/HK:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=HK"
          label={t({ en: 'QR code', fr: 'Code QR', ar: 'رمز QR' })}
          size={144}
        />
        <div className="grid gap-2">
          <code dir="ltr" className="font-mono text-h3 text-ink">
            JBSW Y3DP EHPK 3PXP
          </code>
          <CopyButton
            text="JBSWY3DPEHPK3PXP"
            label={t({
              en: 'Copy the key',
              fr: 'Copier la clé',
              ar: 'انسخ المفتاح',
            })}
          />
        </div>
      </div>
      <Checkbox isSelected={saved} onChange={setSaved}>
        {t({
          en: 'I have saved my backup codes',
          fr: 'J’ai enregistré mes codes de secours',
          ar: 'لقد حفظت رموز الاحتياط',
        })}
      </Checkbox>
    </div>
  );
}

/** A QR code with its key as text, and a checkbox. */
export const QrCodeAndCheckbox: Story = {
  name: 'QR code, copy and checkbox',
  render: () => <Codes />,
};
