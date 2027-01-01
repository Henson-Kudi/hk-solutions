import type { Meta, StoryObj } from '@storybook/react-vite';
import { useSample } from '../../.storybook/sample';
import { Avatar } from './avatar';
import { Button } from './button';
import { OnboardingLayout } from './onboarding-layout';
import { TextField } from './text-field';

const meta = {
  title: 'Layouts/Onboarding',
  parameters: { bleed: true },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function Sample() {
  const t = useSample();
  return (
    <OnboardingLayout
      stepsLabel={t({
        en: 'Setting up your business',
        fr: 'Configuration de votre entreprise',
        ar: 'إعداد نشاطك التجاري',
      })}
      steps={[
        t({ en: 'Company', fr: 'Entreprise', ar: 'الشركة' }),
        t({ en: 'Your role', fr: 'Votre rôle', ar: 'دورك' }),
        t({ en: 'Starting point', fr: 'Point de départ', ar: 'نقطة البداية' }),
        t({
          en: 'Where your money is',
          fr: 'Où est votre argent',
          ar: 'أين أموالك',
        }),
        t({ en: 'Business setup', fr: 'Mise en place', ar: 'إعداد النشاط' }),
        t({ en: 'Products', fr: 'Produits', ar: 'المنتجات' }),
      ]}
      current={1}
      note={t({
        en: 'About two minutes. Everything you skip waits for you as a task on Home.',
        fr: 'Environ deux minutes. Ce que vous passez vous attend en tâche sur l’accueil.',
        ar: 'حوالي دقيقتين. كل ما تتخطاه ينتظرك كمهمة في الصفحة الرئيسية.',
      })}
      title={t({
        en: 'Tell us about your business',
        fr: 'Parlez-nous de votre entreprise',
        ar: 'أخبرنا عن نشاطك التجاري',
      })}
      topEnd={<Avatar />}
    >
      <TextField
        label={t({
          en: 'Business name',
          fr: 'Nom de l’entreprise',
          ar: 'اسم النشاط',
        })}
        defaultValue="Boutique Mballa"
      />
      <div className="flex justify-end">
        <Button variant="primary" size="lg">
          {t({ en: 'Continue', fr: 'Continuer', ar: 'متابعة' })}
        </Button>
      </div>
    </OnboardingLayout>
  );
}

export const Wide: Story = { tags: ['wide'], render: () => <Sample /> };

/** A phone: a bar of the steps in place of the rail. */
export const Narrow: Story = { render: () => <Sample /> };
