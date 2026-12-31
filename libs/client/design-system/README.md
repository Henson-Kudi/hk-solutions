# @hk/client/design-system

HK's reusable components and design tokens (ADR 0129), from the design canvas.

- Import the lib once at an app's root: it brings the stylesheet (tokens, Tailwind theme, the
  bundled IBM Plex fonts with Plex Sans Arabic).
- Wrap the app in `ClientProvider` with the merged catalogs (`DESIGN_SYSTEM_MESSAGES` among them).
- Components: `Button`, `TextField`, `Select` (a short known list), `SearchSelect` (a list to
  search), `SegmentedControl`, `Banner`, `Badge`, `Amount`, `PageHeader`, `Card`, `KpiGrid` with
  `KpiTile`, `Tabs`, and `DataTable`. A screen
  composes them; a need they do not meet becomes a variant here, reviewed here.
- Classes can only name tokens: Tailwind's own palette and sizes are removed. Use logical
  utilities (`ms-*`, `pe-*`, `start-*`) so screens mirror in Arabic.
- `nx storybook client-design-system` shows every component, with locale and theme switches.
- `pnpm visual` checks every story's screenshots; `pnpm visual:update` writes new ones, to commit
  with the change that alters them.
