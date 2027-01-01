import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { useSample } from '../../.storybook/sample';
import { Badge } from './badge';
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
