# ADR 0137: The web app's shell

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01: React Router 8 (first chosen as 7, changed once it was found
  that 8.0 shipped on 17 June 2026 and 7 gets only security fixes); TanStack Query for the cache, as
  the plan says; row 4.2 in three PRs, this the second.
- **Decides:** `apps/web`: its router, its addresses, how it gates by session, business, branch,
  permission and plan, and how it reaches the gateway in development.
- **Relates to:** ADR 0094 (a strong factor first), ADR 0129 (the design system), ADR 0131 (the
  refresh cookie), ADR 0132 (the client's session), ADR 0135 (a person's access), ADR 0136 (the data
  client), plan section 6.4.

## Context

The auth screens, the session store and the data client exist. The web app puts them together: a
person signs in, picks a business, works in a branch, and sees a menu that matches what the
business pays for and what their role allows. The products' own screens come in their rows.

## Decision

- **React Router 8, in data mode** (`createBrowserRouter`; a memory router in the tests). It is the
  most used router for React, and its route objects let the tests run the whole app on fakes. The
  design system's links (SideNav, BusinessList) move through it by React Aria's `RouterProvider`.
- **TanStack Query** holds what core answered, keyed under the business's id. It tries again only
  when no answer came (twice), never after a refusal. When the signed-in person changes, or nobody
  is signed in, the whole cache is dropped.
- **Addresses.** Signed out: `/sign-in`, `/sign-up`, `/reset-password`. Signed in: `/` opens the
  business last opened on this device, or the only one; `/businesses` lists them; a business is
  `/b/:businessId`, and each menu section `/b/:businessId/:section`. A page asked for while signed
  out is opened after signing in. A session that must first set up a strong factor (ADR 0094) goes
  no further than a page that says so, until those screens come.
- **The menu follows access and plan.** The owner sees every section; anyone else sees those they
  hold a permission in (from `GET /business/access`). A product the business lacks, or has
  archived, is shown locked, which in practice only the owner sees: core already drops the
  permissions of a product the business lacks. READ_ONLY is shown, with a banner. The menu only
  guides: every service still checks every request.
- **Branches.** The top bar's branch switcher offers "All branches" when the role is not held to
  some, else the person's own branches; with one choice it is hidden. The choice, and the business
  last opened, are kept on the device: ids only.
- **Countries come from the packs.** The phone field's list is the packs' countries, starting at the
  browser's region when HK serves it. No country code is written in the app.
- **One origin in development.** Vite's dev server sends `/v1` to the gateway (the Compose stack's,
  `HK_GATEWAY_URL` to change it), so the gateway's SameSite=Strict cookie works as it will in
  production, where the page and the API share a site.
- **New pieces of the design system**, each with its screenshots: BranchSwitcher, BusinessList,
  PlainLayout (a signed-in page outside a business), the navigation icons of the designs, and an
  Avatar that shows an outline until a name is known.

## Consequences

- Each product adds its pages under `/b/:businessId/<section>` and its section's rules here.
- The first download is about 350 KB compressed. Splitting the signed-in part from the sign-in pages
  is a follow-up if it matters.
