import { Button, Card } from '@hk/client/design-system';
import { defineCatalogs, languageOf } from '@hk/client/i18n';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef } from 'react';
import { useIntl } from 'react-intl';
import { z } from 'zod';
import { FORM_PROBLEM, Form, FormProblem, SubmitButton } from './form';
import {
  FormDecimalField,
  FormSearchSelect,
  FormSelect,
  FormTextField,
} from './fields';
import { FORMS_MESSAGES } from './messages';
import { problemMessage } from './problem';
import { amount, choice } from './schemas';
import { useZodForm } from './use-zod-form';

// What a feature brings: the words for a problem code of its own.
const PAYMENTS = defineCatalogs({
  en: {
    'problem.PAYMENT_OVER_BALANCE':
      'The amount is more than this customer owes. Check it, or record the rest as an advance.',
  },
  fr: {
    'problem.PAYMENT_OVER_BALANCE':
      'Le montant dépasse ce que doit ce client. Vérifiez-le, ou enregistrez le reste comme une avance.',
  },
  ar: {},
});

/** Sample words in each language; product copy lives in the catalogs. */
function useSample() {
  const { locale } = useIntl();
  const language = languageOf(locale) ?? 'en';
  return (sample: { en: string; fr: string; ar: string }) => sample[language];
}

const schema = z.object({
  customer: choice(),
  amount: amount('XAF', { moreThan: '0' }),
  method: choice(),
  reference: z.string().trim().max(40),
});

type Look = 'empty' | 'filled' | 'errors' | 'refused';

function PaymentForm({ look }: { readonly look: Look }) {
  const t = useSample();
  const intl = useIntl();
  const form = useZodForm(schema, {
    defaultValues:
      look === 'empty' || look === 'errors'
        ? { customer: null, amount: '', method: null, reference: '' }
        : {
            customer: 'c-1',
            amount: '150000',
            method: 'mobile',
            reference: 'MP240117.1432.A07',
          },
  });
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    if (look === 'errors') void form.trigger();
    if (look === 'refused') {
      form.setError('amount', {
        type: 'server',
        message: intl.formatMessage({ id: 'forms.error.invalid' }),
      });
      form.setError(FORM_PROBLEM, {
        type: 'server',
        message: problemMessage(intl, {
          status: 422,
          code: 'PAYMENT_OVER_BALANCE',
        }),
      });
    }
  }, [look, form, intl]);

  return (
    <div className="max-w-xl">
      <Card
        title={t({
          en: 'Record a payment',
          fr: 'Enregistrer un paiement',
          ar: 'تسجيل دفعة',
        })}
      >
        <Form
          form={form}
          onSubmit={() => undefined}
          aria-label={t({ en: 'Payment', fr: 'Paiement', ar: 'الدفعة' })}
        >
          <FormProblem control={form.control} />
          <FormSearchSelect
            control={form.control}
            name="customer"
            label={t({ en: 'Customer', fr: 'Client', ar: 'العميل' })}
            isRequired
            items={[
              {
                id: 'c-1',
                label: 'Éloïse Mbarga',
                description: t({
                  en: '2 unpaid invoices',
                  fr: '2 factures impayées',
                  ar: 'فاتورتان غير مدفوعتين',
                }),
              },
              { id: 'c-2', label: 'Ngozi Tabe' },
              { id: 'c-3', label: 'Boutique Le Palmier' },
            ]}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <FormDecimalField
              control={form.control}
              name="amount"
              label={t({
                en: 'Amount (FCFA)',
                fr: 'Montant (FCFA)',
                ar: 'المبلغ (فرنك)',
              })}
              isRequired
            />
            <FormSelect
              control={form.control}
              name="method"
              label={t({
                en: 'Payment method',
                fr: 'Moyen de paiement',
                ar: 'طريقة الدفع',
              })}
              isRequired
              options={[
                {
                  id: 'cash',
                  label: t({ en: 'Cash', fr: 'Espèces', ar: 'نقدًا' }),
                },
                {
                  id: 'mobile',
                  label: t({
                    en: 'Mobile money',
                    fr: 'Mobile money',
                    ar: 'الدفع عبر الهاتف',
                  }),
                },
                {
                  id: 'bank',
                  label: t({
                    en: 'Bank transfer',
                    fr: 'Virement bancaire',
                    ar: 'تحويل بنكي',
                  }),
                },
              ]}
            />
          </div>
          <FormTextField
            control={form.control}
            name="reference"
            label={t({ en: 'Reference', fr: 'Référence', ar: 'المرجع' })}
            description={t({
              en: 'The mobile money transaction id, if there is one.',
              fr: 'L’identifiant de la transaction mobile money, s’il y en a un.',
              ar: 'رقم معاملة الدفع عبر الهاتف، إن وُجد.',
            })}
          />
          <div className="flex flex-wrap gap-2 pt-1">
            <SubmitButton control={form.control}>
              {t({
                en: 'Record payment',
                fr: 'Enregistrer le paiement',
                ar: 'تسجيل الدفعة',
              })}
            </SubmitButton>
            <Button variant="ghost">
              {intl.formatMessage({ id: 'common.cancel' })}
            </Button>
          </div>
        </Form>
      </Card>
    </div>
  );
}

const meta = {
  title: 'Forms/Payment form',
  component: PaymentForm,
  parameters: { catalogs: [FORMS_MESSAGES, PAYMENTS] },
} satisfies Meta<typeof PaymentForm>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = { args: { look: 'empty' } };
export const Filled: Story = { args: { look: 'filled' } };
/** Sent with nothing filled in: each field says what it needs. */
export const Errors: Story = { args: { look: 'errors' } };
/** The API refused it: the field it named, and why, above the form. */
export const Refused: Story = { args: { look: 'refused' } };
