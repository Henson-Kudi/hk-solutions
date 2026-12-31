# ADR 0129: The client UI stack, and how the clients speak each language

- **Status:** Accepted
- **Date:** 2026-12-31
- **Decided by:** Henson, 2026-12-31: Tailwind CSS v4 over design tokens; React Aria for the
  base components; FormatJS (react-intl) for messages; Storybook stories screenshotted by
  Playwright in CI for visual tests; the screens and tokens of HK's design canvas are the starting
  point, improved where it helps; reusable components first.
- **Builds on:** ADR 0001 D5 (English and French from day one, Arabic with the UAE work, RTL-safe),
  D11 (React 19 with Vite on the web, the same renderer in Electron, Expo on mobile, Next.js for
  marketing), D27 (Vitest 5 and Vite 8 in the toolchain).

## Context

Phase 4 starts the clients: the design system, i18n, forms and auth (row 4.1), then the web shell
and the screens. Nothing of the client exists yet. Four choices shape every screen after them, and
are hard to change once screens exist: how styles are written, what the base components are built
on, which library carries the messages, and how a visual change is caught.

HK's design canvas already holds the screens of sign-up, onboarding, settings, contacts and
invoices, with a design system of its own: colour, type, spacing and radius tokens for light and
dark themes, contrast noted for each pair of text and ground, IBM Plex Sans with Plex Sans Arabic,
and the component styles the screens share, written with logical properties so that they mirror
right to left.

## Decision

### The stack

1. **Styles: Tailwind CSS v4 over the canvas's tokens.** The tokens become CSS variables in
   `libs/client/design-system`, and Tailwind's theme points at them, so a class such as `bg-surface`
   means the token, in either theme. Light and dark switch by swapping the variables
   (`data-theme`), not by doubling classes. Layout uses logical utilities (`ms-*`, `me-*`,
   `ps-*`, `start-*`), never `ml-*`/`left-*`, so a screen mirrors in Arabic without its own rules.
2. **Base components: React Aria.** Buttons, fields, dialogs, menus, comboboxes, date and number
   fields come from React Aria Components, which handle keyboard, focus, screen readers and right
   to left, and format dates and numbers for the locale. They are unstyled; the design system styles
   them with the tokens.
3. **Reusable components first.** Each component of the canvas (button, field, table, amount,
   badge, banner, card, page head, sidebar, and the rest) is one React component in
   `libs/client/design-system`, with a Storybook story, used by every screen. A screen composes
   them; it does not restyle them or copy their markup. A need the components do not meet becomes a
   new variant or component in the design system, reviewed there.
4. **Messages: FormatJS (react-intl)**, with ICU messages: plurals, selects, numbers and dates by
   the locale's rules, which translators' tools read.
5. **Visual tests: Playwright screenshots of the Storybook stories** in CI, each in light, dark and
   right to left, compared with reference images kept in the repo. An intended change updates its
   images in the same PR, so the reviewer sees the before and after.
6. **Client libs are ES modules, tested with Vitest.** FormatJS, React Aria and the Vite tooling
   ship as ES modules; Vitest runs them as they are, as the apps' bundlers do. A client lib has no
   build of its own: the apps compile its source, and `typecheck` compiles all of it. Server libs
   stay on Jest.

### Languages (`libs/client/i18n`)

7. **A language picks the messages and the direction; the whole locale tag formats.** "fr-CM"
   shows French messages and writes numbers, dates and money as Cameroon does; "ar-AE" shows
   Arabic, right to left. A locale the clients do not speak shows English. `applyLocale` sets `lang`
   and `dir` on the document root, so the browser, screen readers and logical properties follow.
8. **Each lib owns its messages**, under its own prefix (`common.`, `sales.`, `onboarding.`), in
   one catalog per language; an app merges them, and an id given twice is refused. English is the
   source. French is complete: the catalog's type makes leaving an id out a compile error. Arabic
   is a scaffold until the UAE work and a translator: what it lacks shows in English.
9. **The catalogs are checked**: an id a complete language lacks, an id the source does not have, a
   message that is not ICU, or a translation whose arguments or tags differ from the source's. A
   translation that drops `{amount}` would show a sentence without its number. Each lib's spec runs
   the check on its catalogs.
10. **Money is formatted from the decimal string the API sends**, never through a JS number (Intl
    formats a decimal string exactly). The currency's own minor units decide the decimals, and an
    amount with more than those is refused rather than rounded: half a franc shown as a whole one
    would hide a mistake upstream. Arabic in the UAE writes Western digits, as the Intl data does
    for `ar-AE`.

## Consequences

- Row 4.1 lands in parts: this ADR with `libs/client/i18n` first; then the design system (tokens,
  Tailwind theme, fonts, the components and their stories, the Playwright screenshots); then
  `client/forms` and `client/auth`.
- The fonts ship with the apps rather than from a font service: the desktop app works offline, and
  the canvas's own font link leaves out Plex Sans Arabic.
- Every new screen string needs its French in the same PR; Arabic can follow.
- Tailwind, React Aria and Playwright are new dependencies, added in the PRs that first use them.
