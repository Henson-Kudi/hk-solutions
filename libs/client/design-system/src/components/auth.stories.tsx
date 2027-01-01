import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { useSample } from '../../.storybook/sample';
import { AuthLayout } from './auth-layout';
import { Button } from './button';
import { CodeField } from './code-field';
import { Checklist } from './checklist';
import { Divider } from './divider';
import { Steps } from './steps';
import { BackIcon, PasskeyIcon } from './icons';
import { TextField } from './text-field';
import { Destination, TextLink } from './text-link';

const meta = { title: 'Components/Signing in' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function Codes() {
  const t = useSample();
  const [empty, setEmpty] = useState('');
  const [partial, setPartial] = useState('2468');
  const [wrong, setWrong] = useState('135791');
  const label = t({ en: 'Code', fr: 'Code', ar: 'الرمز' });
  return (
    <div className="grid max-w-md gap-6">
      <CodeField label={label} value={empty} onChange={setEmpty} />
      <CodeField
        label={label}
        value={partial}
        onChange={setPartial}
        description={t({
          en: 'It works for 10 minutes.',
          fr: 'Il est valable 10 minutes.',
          ar: 'يعمل لمدة 10 دقائق.',
        })}
      />
      <CodeField
        label={label}
        value={wrong}
        onChange={setWrong}
        error={t({
          en: 'That code isn’t right. 3 tries left.',
          fr: 'Ce code n’est pas le bon. Encore 3 essais.',
          ar: 'هذا الرمز غير صحيح. بقيت 3 محاولات.',
        })}
      />
    </div>
  );
}

export const CodeFields: Story = { render: () => <Codes /> };

function AllPieces() {
  const t = useSample();
  return (
    <div className="grid max-w-md gap-5 text-body text-ink">
      <p className="m-0 text-ink-muted">
        {t({
          en: 'We sent it by SMS to ',
          fr: 'Nous l’avons envoyé par SMS au ',
          ar: 'أرسلناه برسالة نصية إلى ',
        })}
        <Destination>+237•••••001</Destination>
      </p>
      <Divider>{t({ en: 'or', fr: 'ou', ar: 'أو' })}</Divider>
      <Divider />
      <p className="m-0 text-ink-muted">
        {t({
          en: 'New to HK Solutions? ',
          fr: 'Nouveau sur HK Solutions ? ',
          ar: 'جديد في HK Solutions؟ ',
        })}
        <TextLink href="#">
          {t({
            en: 'Create an account',
            fr: 'Créer un compte',
            ar: 'أنشئ حسابًا',
          })}
        </TextLink>
      </p>
      <Steps
        label={t({ en: 'Signing up', fr: 'Inscription', ar: 'التسجيل' })}
        current={1}
        steps={[
          t({ en: 'Your details', fr: 'Vos informations', ar: 'بياناتك' }),
          t({ en: 'Verify', fr: 'Vérification', ar: 'التحقق' }),
          t({ en: 'Secure', fr: 'Sécurité', ar: 'الأمان' }),
        ]}
      />
      <Checklist
        label={t({
          en: 'Password rules',
          fr: 'Règles du mot de passe',
          ar: 'قواعد كلمة المرور',
        })}
        items={[
          {
            id: 'length',
            label: t({
              en: '8 characters or more',
              fr: '8 caractères ou plus',
              ar: '8 أحرف أو أكثر',
            }),
            met: true,
          },
          {
            id: 'upper',
            label: t({
              en: 'A capital letter',
              fr: 'Une majuscule',
              ar: 'حرف كبير',
            }),
            met: true,
          },
          {
            id: 'lower',
            label: t({
              en: 'A small letter',
              fr: 'Une minuscule',
              ar: 'حرف صغير',
            }),
            met: false,
          },
          {
            id: 'digit',
            label: t({ en: 'A number', fr: 'Un chiffre', ar: 'رقم' }),
            met: false,
          },
        ]}
      />
      <div>
        <Button variant="ghost" size="sm">
          <BackIcon />
          {t({ en: 'Change number', fr: 'Changer de numéro', ar: 'غيّر الرقم' })}
        </Button>
      </div>
    </div>
  );
}

export const Pieces: Story = { render: () => <AllPieces /> };

function Page() {
  const t = useSample();
  return (
    <AuthLayout
      panelTitle={t({
        en: 'Welcome back.',
        fr: 'Bon retour.',
        ar: 'مرحبًا بعودتك.',
      })}
      panelText={t({
        en: 'One sign-in for every business you work in.',
        fr: 'Une seule connexion pour toutes vos entreprises.',
        ar: 'تسجيل دخول واحد لكل نشاط تعمل فيه.',
      })}
      panelFoot={t({
        en: 'Signing in needs a connection.',
        fr: 'La connexion demande un accès à Internet.',
        ar: 'يتطلب تسجيل الدخول اتصالًا بالإنترنت.',
      })}
      title={t({ en: 'Sign in', fr: 'Connexion', ar: 'تسجيل الدخول' })}
    >
      <Button variant="primary" size="lg" block>
        <PasskeyIcon />
        {t({
          en: 'Sign in with a passkey',
          fr: 'Se connecter avec une clé d’accès',
          ar: 'سجّل الدخول بمفتاح المرور',
        })}
      </Button>
      <Divider>{t({ en: 'or', fr: 'ou', ar: 'أو' })}</Divider>
      <TextField
        label={t({
          en: 'Phone number or email',
          fr: 'Téléphone ou e-mail',
          ar: 'رقم الهاتف أو البريد الإلكتروني',
        })}
        defaultValue="+237600000001"
        dir="ltr"
        autoComplete="username webauthn"
      />
      <Button size="lg" block>
        {t({
          en: 'Send me a code',
          fr: 'Recevoir un code',
          ar: 'أرسل لي رمزًا',
        })}
      </Button>
    </AuthLayout>
  );
}

export const Layout: Story = {
  tags: ['wide'],
  parameters: { bleed: true },
  render: () => <Page />,
};

/** The same page on a narrow screen: the form under the brand, no panel. */
export const LayoutNarrow: Story = {
  parameters: { bleed: true },
  render: () => <Page />,
};
