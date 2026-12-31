# ADR 0130: Client forms with React Hook Form and Zod

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01: React Hook Form with Zod for `client/forms`, over TanStack
  Form and over React Aria's own validation with no library.
- **Builds on:** ADR 0129 (the client UI stack: React Aria, FormatJS, the design system), ADR 0009
  (the Zod schemas of `@hk/contracts`), ADR 0003 (Zod validation and RFC 9457 problem bodies at the
  API).

## Context

Row 4.1 goes on with `client/forms`: how every screen collects input, from sign-in to an invoice.
ADR 0129 chose the components and the messages but left the forms library open. The API already
checks each request with a Zod schema from `@hk/contracts`, and answers a refused one with a
problem body (RFC 9457) that names the fields at fault.

## Decision

1. **React Hook Form with Zod, through `@hookform/resolvers`.** A form can use the very schema
   the API checks the request with, so the two cannot drift. React Hook Form keeps inputs
   uncontrolled where it can, which keeps an invoice with many lines quick on a cheap phone, and it
   is the most used and best documented of the options. TanStack Form is younger, with fewer
   users. React Aria's validation alone would leave form state, server errors and focus handling
   to us.
2. **The design system's fields stay free of the library.** `@hk/client/forms` binds them
   (`FormTextField`, `FormDecimalField`, `FormSearchSelect`, `FormSelect`) with `useController`,
   so a component works with or without a form. The design system gives each field a ref to its
   input, so a failed submit moves focus to the first wrong field.
3. **Messages are translated where they are made.** The Zod issues a schema does not word itself
   (required, too short, not an email…) are written in the person's language with the values that
   say how to fix them. A schema's own message is a catalog id ("sales.invoice.dueAfterIssue") and
   is looked up. Any other schema message is English meant for developers, from a schema the API
   shares, and shows as "Check this value."
4. **A field is checked when the person leaves it, then on each change.** Nobody is told off for
   an email address they are still typing.
5. **Numbers stay decimal strings.** `FormDecimalField` reads what people type, the locale's way
   ("1 500,50" in French, Arabic-Indic digits too), and keeps "1500.50" in the form. `decimal()`
   and `amount(currency)` check it with `Decimal`, the currency's minor units deciding the decimals.
   No JS number on the way.
6. **The API's refusal lands on the form.** A submit handler that throws a problem body (or an
   error carrying it as `problem`) gets its fields marked and focus on the first. The whole problem
   shows above the form, worded by the feature's "problem.<code>" message, or else by status.
7. **One Storybook for the client libs.** The design system's Storybook also loads the forms
   stories, so the screenshot tests cover them; a story brings its catalogs as a parameter rather
   than the design system importing forms. The design system's stylesheet names every client lib
   as a Tailwind source, since Tailwind on its own scans only the folder the build starts from.

## Consequences

- React Hook Form and `@hookform/resolvers` are new dependencies.
- A feature adds the words for its own rules and problem codes to its catalog, in English and
  French, in the same PR.
- The few English refine messages in `@hk/contracts` show as "Check this value." on the client; a
  schema that wants a precise message there gives a catalog id instead.
- `client/auth` builds its sign-in and sign-up screens on these forms.
