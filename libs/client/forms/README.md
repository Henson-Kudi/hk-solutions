# @hk/client/forms

Forms for the client apps: React Hook Form checked by a Zod schema, on the design system's fields
(ADR 0130).

```tsx
const schema = z.object({
  customer: choice(),
  amount: amount('XAF', { moreThan: '0' }),
  reference: z.string().trim().max(40),
});

function RecordPayment() {
  const form = useZodForm(schema, {
    defaultValues: { customer: null, amount: '', reference: '' },
  });
  return (
    <Form form={form} onSubmit={(payment) => api.recordPayment(payment)}>
      <FormProblem control={form.control} />
      <FormSearchSelect control={form.control} name="customer" label={…} items={customers} />
      <FormDecimalField control={form.control} name="amount" label={…} />
      <FormTextField control={form.control} name="reference" label={…} />
      <SubmitButton control={form.control}>{…}</SubmitButton>
    </Form>
  );
}
```

- Add `FORMS_MESSAGES` to the app's catalogs.
- `useZodForm` takes the schema, often the one the API checks the request with. A field is checked
  when the person leaves it, then on every change; a failed submit puts focus on the first wrong
  field. The submit handler gets the schema's output.
- `name` only accepts a field whose value fits the component: text for `FormTextField`,
  `FormDecimalField` and `FormPhoneField`, an id or null for `FormSearchSelect` and `FormSelect`.
- Money and quantities are decimal strings: `FormDecimalField` reads "1 500,50" in French and keeps
  "1500.50"; check it with `decimal()` or `amount(currency)`. Never a JS number.
- A phone number is E.164 in the form: `FormPhoneField` with `phone()`, which says what is wrong
  (no country, too short, too long, not a number of that country) in the person's language.
- `choice()` is a required pick (null until chosen), `optionalChoice()` one that may stay empty.
- Messages: the lib words Zod's own checks. For a rule of your own, give a catalog id from your lib
  as the message, `refine(check, { error: 'sales.invoice.dueAfterIssue' })`, with its English and
  French. Any other message is taken for developer English and shows as "Check this value."
- When the API refuses: throw its problem body, or an error carrying it as `problem`, from
  `onSubmit`. The fields it names are marked, and `FormProblem` shows the whole problem, worded by
  your catalog's `problem.<CODE>` (with the problem's `details` as values) or else by its status.
  Anything else thrown shows a general message and goes to `onError`.
- Stories live beside the code and appear in the design system's Storybook, with screenshots in
  light, dark and right to left. A story passes its catalogs as `parameters.catalogs`.
