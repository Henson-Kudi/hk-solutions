# @hk/client/design-system

HK's reusable components and design tokens (ADR 0129), from the design canvas.

- Import the lib once at an app's root: it brings the stylesheet (tokens, Tailwind theme, the
  bundled IBM Plex fonts with Plex Sans Arabic). The stylesheet has Tailwind read the classes of
  every lib under `libs/client/`; an app adds an `@source` for its own folder only if Tailwind does
  not find it on its own.
- Wrap the app in `ClientProvider` with the merged catalogs (`DESIGN_SYSTEM_MESSAGES` among them),
  the router's `navigate`, and the theme. It puts the language, direction and theme on `<html>`, so
  dialogs and menus, rendered at the end of the page, inherit them.
- Components: `Button`, `TextField`, `Select` (a short known list), `SearchSelect` (a list to
  search), `SegmentedControl`, `Banner`, `Badge`, `Amount`, `PageHeader`, `Card`, `KpiGrid` with
  `KpiTile`, `Tabs`, `DataTable`; the frame: `AppShell`, `SideNav`, `BusinessSwitcher`,
  `SyncStatus`, `Avatar`, `ActionMenu`, `Dialog` and `Sheet`; and toasts through `useToast()`
  (success and info close after 6 seconds, warnings and errors stay until closed). For signing
  up and in: `AuthLayout` (the navy panel beside the form, the form alone on a narrow screen),
  `CodeField` (one text box drawn as a box per digit, so paste and "fill from SMS" work),
  `Divider`, `TextLink`, `Destination` (where a code went, left to right) and `PasskeyIcon`. A
  screen composes them; a need they do not meet becomes a variant here, reviewed here.
- A phone number is a `PhoneField`: a country picker with flags and search (by name, letters or
  calling code) beside the number, formatted as its country writes it. The app passes
  `defaultCountry` and `preferredCountries` from its country packs; the component names none. It
  gives E.164 ("+237671234567"), and `phoneProblem()` checks it with libphonenumber-js and the
  small data set, as core does. The flags (58 KB) load after the page, in their own file.
- An email or a code takes `dir="ltr"` on its `TextField`: it reads left to right in every
  language. A story tagged `interactive` (it opens something in `play`) has no screenshot.
- Classes can only name tokens: Tailwind's own palette and sizes are removed. Use logical
  utilities (`ms-*`, `pe-*`, `start-*`) so screens mirror in Arabic.
- Fields take a ref to their input (`inputRef`, or `triggerRef` on `Select`) and an `onBlur`, so
  `@hk/client/forms` can bind them to a form without the design system knowing the library.
- `nx storybook client-design-system` shows every component, and the forms lib's stories, with
  locale and theme switches.
- `pnpm visual` checks every story's screenshots; `pnpm visual:update` writes new ones, to commit
  with the change that alters them.
