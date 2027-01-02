import {
  ClientProvider,
  DESIGN_SYSTEM_MESSAGES,
} from '@hk/client/design-system';
import {
  checkCatalogs,
  COMMON_MESSAGES,
  defineCatalogs,
  mergeCatalogs,
} from '@hk/client/i18n';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import type { FieldValues } from 'react-hook-form';
import { z } from 'zod';
import {
  Form,
  FormDecimalField,
  FormCodeField,
  FormDateField,
  FormPhoneField,
  FormProblem,
  FormSearchSelect,
  FormSelect,
  FormTextField,
  SubmitButton,
  useZodForm,
  type ZodForm,
  type ZodFormSchema,
} from '../index';
import { FORMS_MESSAGES } from './messages';
import { amount, choice, code, day, phone } from './schemas';

// A feature's own words: a rule of its schema, and a problem code.
const FEATURE = defineCatalogs({
  en: {
    'test.codeTaken': 'This code is already used.',
    'problem.CURRENCY_MISMATCH': 'Pay in {expected}, not {actual}.',
  },
  fr: {
    'test.codeTaken': 'Ce code est déjà utilisé.',
    'problem.CURRENCY_MISMATCH': 'Payez en {expected}, pas en {actual}.',
  },
  ar: {},
});
const CATALOGS = mergeCatalogs(
  COMMON_MESSAGES,
  DESIGN_SYSTEM_MESSAGES,
  FORMS_MESSAGES,
  FEATURE,
);

// Typed over any schema: field names are checked in the lib's users, not
// in this harness.
type AnyForm = ZodForm<ZodFormSchema>;

function TestForm({
  schema,
  defaultValues,
  onSubmit,
  onError,
  children,
}: {
  readonly schema: ZodFormSchema;
  readonly defaultValues: FieldValues;
  readonly onSubmit: (values: FieldValues) => Promise<void> | void;
  readonly onError?: (error: unknown) => void;
  readonly children: (form: AnyForm) => ReactNode;
}) {
  const form = useZodForm(schema, { defaultValues });
  return (
    <Form form={form} onSubmit={onSubmit} onError={onError} aria-label="Essai">
      <FormProblem control={form.control} />
      {children(form)}
      <SubmitButton control={form.control}>Enregistrer</SubmitButton>
    </Form>
  );
}

const renderFr = (node: ReactNode) =>
  render(
    <ClientProvider locale="fr-CM" catalogs={CATALOGS}>
      {node}
    </ClientProvider>,
  );

const contactSchema = z.object({
  name: z.string().trim().min(1),
  email: z.email(),
});

function ContactForm(props: {
  readonly onSubmit: (values: FieldValues) => Promise<void> | void;
  readonly onError?: (error: unknown) => void;
}) {
  return (
    <TestForm
      schema={contactSchema}
      defaultValues={{ name: '', email: '' }}
      {...props}
    >
      {(form) => (
        <>
          <FormTextField
            control={form.control}
            name="name"
            label="Nom"
            isRequired
          />
          <FormTextField control={form.control} name="email" label="E-mail" />
        </>
      )}
    </TestForm>
  );
}

describe('forms', () => {
  it('has every message in French, with the English arguments', () => {
    expect(checkCatalogs(FORMS_MESSAGES)).toEqual([]);
  });

  it('says nothing while the person types, and what to fix once they leave', async () => {
    const user = userEvent.setup();
    renderFr(<ContactForm onSubmit={vi.fn()} />);
    const email = screen.getByRole('textbox', { name: 'E-mail' });
    await user.type(email, 'ana@');
    expect(screen.queryByText(/adresse e-mail/)).toBeNull();
    await user.tab();
    expect(
      await screen.findByText(
        'Saisissez une adresse e-mail, comme nom@exemple.com.',
      ),
    ).toBeTruthy();
    // Then every change checks again: fixed, the message goes.
    await user.type(email, 'exemple.cm');
    await waitFor(() =>
      expect(screen.queryByText(/adresse e-mail/)).toBeNull(),
    );
  });

  it('on submit, keeps the values back and puts focus on the first wrong field', async () => {
    const user = userEvent.setup();
    const submitted = vi.fn();
    renderFr(<ContactForm onSubmit={submitted} />);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Ce champ est obligatoire.')).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Nom' }),
    );
    expect(submitted).not.toHaveBeenCalled();
  });

  it('gives the schema output to the handler, by Enter too', async () => {
    const user = userEvent.setup();
    const submitted = vi.fn();
    renderFr(<ContactForm onSubmit={submitted} />);
    await user.type(screen.getByRole('textbox', { name: 'Nom' }), '  Awa  ');
    await user.type(
      screen.getByRole('textbox', { name: 'E-mail' }),
      'awa@exemple.cm{Enter}',
    );
    await waitFor(() =>
      expect(submitted).toHaveBeenCalledWith({
        name: 'Awa',
        email: 'awa@exemple.cm',
      }),
    );
  });

  it('names a feature rule by its catalog id, and hides English meant for developers', async () => {
    const user = userEvent.setup();
    const schema = z.object({
      code: z
        .string()
        .refine((value) => value !== 'A1', { error: 'test.codeTaken' }),
      note: z
        .string()
        .refine((value) => value !== 'x', 'Change at least one field.'),
    });
    renderFr(
      <TestForm
        schema={schema}
        defaultValues={{ code: 'A1', note: 'x' }}
        onSubmit={vi.fn()}
      >
        {(form) => (
          <>
            <FormTextField control={form.control} name="code" label="Code" />
            <FormTextField control={form.control} name="note" label="Note" />
          </>
        )}
      </TestForm>,
    );
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Ce code est déjà utilisé.')).toBeTruthy();
    expect(screen.getByText('Vérifiez cette valeur.')).toBeTruthy();
    expect(screen.queryByText('Change at least one field.')).toBeNull();
  });

  describe('a decimal field', () => {
    const schema = z.object({ total: amount('XAF', { moreThan: '0' }) });
    const renderTotal = (submitted = vi.fn(), total = '') => {
      let form: AnyForm | undefined;
      renderFr(
        <TestForm
          schema={schema}
          defaultValues={{ total }}
          onSubmit={submitted}
        >
          {(given) => {
            form = given;
            return (
              <FormDecimalField
                control={given.control}
                name="total"
                label="Total"
              />
            );
          }}
        </TestForm>,
      );
      return {
        box: screen.getByRole('textbox', { name: 'Total' }),
        form: () => form,
      };
    };

    it('takes the French way of writing and gives a decimal string', async () => {
      const user = userEvent.setup();
      const submitted = vi.fn();
      const { box } = renderTotal(submitted);
      await user.type(box, '1500000{Enter}');
      await waitFor(() =>
        expect(submitted).toHaveBeenCalledWith({ total: '1500000' }),
      );
      await user.clear(box);
      await user.type(box, '2 500');
      await user.tab();
      expect(
        (box as HTMLInputElement).value.replace(/[\u00a0\u202f]/g, ' '),
      ).toBe('2 500');
      await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
      await waitFor(() =>
        expect(submitted).toHaveBeenLastCalledWith({ total: '2500' }),
      );
    });

    it('says what is wrong in the words of the rule', async () => {
      const user = userEvent.setup();
      const { box } = renderTotal();
      await user.type(box, '1500,5');
      await user.tab();
      expect(
        await screen.findByText('Saisissez un nombre entier, sans décimales.'),
      ).toBeTruthy();
      await user.clear(box);
      await user.type(box, '0');
      expect(
        await screen.findByText('Saisissez un nombre supérieur à 0.'),
      ).toBeTruthy();
      await user.clear(box);
      await user.type(box, 'douze');
      expect(await screen.findByText('Saisissez un nombre.')).toBeTruthy();
    });

    it('shows a value the form was given from elsewhere', async () => {
      const { box, form } = renderTotal(vi.fn(), '1500');
      expect(
        (box as HTMLInputElement).value.replace(/[\u00a0\u202f]/g, ' '),
      ).toBe('1 500');
      act(() => form()?.reset({ total: '75000' }));
      await waitFor(() =>
        expect(
          (box as HTMLInputElement).value.replace(/[\u00a0\u202f]/g, ' '),
        ).toBe('75 000'),
      );
    });
  });

  describe('a code field', () => {
    it('holds the digits with the other fields, and says when some are missing', async () => {
      const user = userEvent.setup();
      const submitted = vi.fn();
      renderFr(
        <TestForm
          schema={z.object({ code: code() })}
          defaultValues={{ code: '' }}
          onSubmit={submitted}
        >
          {(given) => (
            <FormCodeField control={given.control} name="code" label="Code" />
          )}
        </TestForm>,
      );
      const box = screen.getByRole('textbox', { name: 'Code' });
      await user.type(box, '123{Enter}');
      expect(
        await screen.findByText('Saisissez tous les chiffres du code.'),
      ).toBeTruthy();
      await user.type(box, '456{Enter}');
      await waitFor(() =>
        expect(submitted).toHaveBeenCalledWith({ code: '123456' }),
      );
    });
  });

  describe('a phone field', () => {
    const schema = z.object({ phone: phone() });
    const renderPhone = (submitted = vi.fn(), start = '') => {
      let form: AnyForm | undefined;
      renderFr(
        <TestForm
          schema={schema}
          defaultValues={{ phone: start }}
          onSubmit={submitted}
        >
          {(given) => {
            form = given;
            return (
              <FormPhoneField
                control={given.control}
                name="phone"
                label="Téléphone"
                defaultCountry="CM"
              />
            );
          }}
        </TestForm>,
      );
      return {
        box: screen.getByRole('textbox', { name: 'Téléphone' }),
        form: () => form,
      };
    };

    // Made-up numbers, in ranges the countries use.
    it('gives the form E.164', async () => {
      const user = userEvent.setup();
      const submitted = vi.fn();
      const { box } = renderPhone(submitted);
      await user.type(box, '671234567{Enter}');
      await waitFor(() =>
        expect(submitted).toHaveBeenCalledWith({ phone: '+237671234567' }),
      );
    });

    it('says what is wrong with the number', async () => {
      const user = userEvent.setup();
      const { box } = renderPhone();
      await user.type(box, '6712');
      await user.tab();
      expect(
        await screen.findByText(
          'Ce numéro est trop court. Vérifiez qu’il a tous ses chiffres.',
        ),
      ).toBeTruthy();
      await user.clear(box);
      await user.type(box, '999999999');
      expect(
        await screen.findByText(
          'Ce n’est pas un numéro du pays choisi. Vérifiez le numéro et le pays.',
        ),
      ).toBeTruthy();
    });

    it('shows a number the form was given from elsewhere', async () => {
      const { box, form } = renderPhone(vi.fn(), '+237671234567');
      expect((box as HTMLInputElement).value).toBe('6 71 23 45 67');
      act(() => form()?.reset({ phone: '+971501234567' }));
      await waitFor(() =>
        expect((box as HTMLInputElement).value).toBe('050 123 4567'),
      );
    });
  });

  it('keeps a day as the API writes it, and names the last day allowed in French', async () => {
    const user = userEvent.setup();
    const submitted = vi.fn();
    const schema = z.object({ date: day({ max: '2027-01-02' }) });
    renderFr(
      <TestForm
        schema={schema}
        defaultValues={{ date: '2027-01-05' }}
        onSubmit={submitted}
      >
        {(form) => (
          <FormDateField control={form.control} name="date" label="Date" />
        )}
      </TestForm>,
    );
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(
      await screen.findByText(
        /Choisissez le 2 janv\. 2027 ou un jour précédent\./,
      ),
    ).toBeTruthy();
    expect(submitted).not.toHaveBeenCalled();

    const [dayPart] = screen.getAllByRole('spinbutton');
    if (dayPart === undefined) throw new Error('a day part');
    await user.click(dayPart);
    await user.keyboard('01');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(submitted).toHaveBeenCalledWith({ date: '2027-01-01' }),
    );
  });

  it('keeps the id of a pick, from a search select or a select', async () => {
    const user = userEvent.setup();
    const submitted = vi.fn();
    const schema = z.object({ customer: choice(), method: choice() });
    renderFr(
      <TestForm
        schema={schema}
        defaultValues={{ customer: null, method: null }}
        onSubmit={submitted}
      >
        {(form) => (
          <>
            <FormSearchSelect
              control={form.control}
              name="customer"
              label="Client"
              items={[
                { id: 'c-1', label: 'Éloïse Mbarga' },
                { id: 'c-2', label: 'Ngozi Tabe' },
              ]}
            />
            <FormSelect
              control={form.control}
              name="method"
              label="Moyen de paiement"
              options={[
                { id: 'cash', label: 'Espèces' },
                { id: 'mobile', label: 'Mobile money' },
              ]}
            />
          </>
        )}
      </TestForm>,
    );
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(screen.getAllByText('Ce champ est obligatoire.')).toHaveLength(2),
    );
    expect(document.activeElement).toBe(
      screen.getByRole('combobox', { name: 'Client' }),
    );

    await user.type(screen.getByRole('combobox', { name: 'Client' }), 'eloise');
    await user.click(
      await screen.findByRole('option', { name: 'Éloïse Mbarga' }),
    );
    await user.click(screen.getByRole('button', { name: /Moyen de paiement/ }));
    await user.click(
      await screen.findByRole('option', { name: 'Mobile money' }),
    );
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(submitted).toHaveBeenCalledWith({
        customer: 'c-1',
        method: 'mobile',
      }),
    );
  });

  describe('the API refusing it', () => {
    const fill = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.type(screen.getByRole('textbox', { name: 'Nom' }), 'Awa');
      await user.type(
        screen.getByRole('textbox', { name: 'E-mail' }),
        'awa@exemple.cm',
      );
      await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    };

    it('marks the fields it names, focuses the first, and says so above', async () => {
      const user = userEvent.setup();
      renderFr(
        <ContactForm
          onSubmit={() => {
            throw {
              status: 400,
              code: 'REQUEST_INVALID',
              errors: [{ path: 'email', code: 'invalid_format' }],
            };
          }}
        />,
      );
      await fill(user);
      expect(
        await screen.findByText(
          'Certains champs sont à corriger. Lisez le message sous chacun d’eux.',
        ),
      ).toBeTruthy();
      expect(screen.getByText('Vérifiez cette valeur.')).toBeTruthy();
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: 'E-mail' }),
      );
    });

    it('uses the words a feature gave its code, with the values of the problem', async () => {
      const user = userEvent.setup();
      renderFr(
        <ContactForm
          onSubmit={() =>
            Promise.reject({
              problem: {
                status: 422,
                code: 'CURRENCY_MISMATCH',
                details: { expected: 'XAF', actual: 'EUR' },
              },
            })
          }
        />,
      );
      await fill(user);
      expect(await screen.findByText('Payez en XAF, pas en EUR.')).toBeTruthy();
    });

    it('falls back on the status for a code it does not know', async () => {
      const user = userEvent.setup();
      let status = 409;
      renderFr(
        <ContactForm
          onSubmit={() => {
            throw { status, code: 'SOMETHING_NEW' };
          }}
        />,
      );
      await fill(user);
      expect(
        await screen.findByText(
          'Ce formulaire n’a pas été accepté. Vérifiez les informations et réessayez.',
        ),
      ).toBeTruthy();
      status = 503;
      await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
      expect(
        await screen.findByText(
          'Le serveur n’a pas pu terminer. Réessayez dans un instant.',
        ),
      ).toBeTruthy();
    });

    it('says something went wrong for anything else, and passes it on', async () => {
      const user = userEvent.setup();
      const failure = new TypeError('Failed to fetch');
      const heard = vi.fn();
      renderFr(
        <ContactForm
          onSubmit={() => Promise.reject(failure)}
          onError={heard}
        />,
      );
      await fill(user);
      expect(
        await screen.findByText(
          'Une erreur est survenue. Vérifiez votre connexion et réessayez.',
        ),
      ).toBeTruthy();
      expect(heard).toHaveBeenCalledWith(failure);
    });
  });

  it('keeps the submit button busy while it sends', async () => {
    const user = userEvent.setup();
    let finish = () => undefined as void;
    renderFr(
      <ContactForm
        onSubmit={() =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
        }
      />,
    );
    await user.type(screen.getByRole('textbox', { name: 'Nom' }), 'Awa');
    await user.type(
      screen.getByRole('textbox', { name: 'E-mail' }),
      'awa@exemple.cm',
    );
    const button = screen.getByRole('button', { name: 'Enregistrer' });
    await user.click(button);
    await waitFor(() =>
      expect(button.getAttribute('data-pending')).toBe('true'),
    );
    act(() => finish());
    await waitFor(() => expect(button.getAttribute('data-pending')).toBeNull());
  });
});
