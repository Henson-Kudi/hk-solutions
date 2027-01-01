# ADR 0134: The password rule lives in the contracts

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01: one copy of the rule, in `@hk/contracts/core-api`, over a
  copy in the client.
- **Decides:** where the password rule is written, so core and the clients share it.
- **Relates to:** ADR 0016 (accounts and passwords), ADR 0001 (layers and scopes), row 4.1
  (`client/auth`).

## Context

Core checks a new password in its identity domain (`findPasswordProblems`, `checkPassword`): 8 to
128 characters, an upper-case letter, a lower-case letter, a digit, not one of the passwords
everybody tries first, and not built from the person's own name, phone number or email. Its
refusal, `IDENTITY_PASSWORD_WEAK`, names the rules broken.

The reset and "add a password" screens show the rules as a checklist that ticks as the person
types. A client may not import `scope:core`, so it could not read the rule where it was. A copy in
the client would drift from core's the first time either changed.

## Decision

- **The rule moves to `@hk/contracts/core-api`:** `PASSWORD_RULES`, `PASSWORD_PROBLEMS`,
  `findPasswordProblems` and `PasswordContext`. Plain TypeScript, no Zod and nothing of core, so it
  runs on the API, the web, desktop and mobile alike.
- **Core's domain re-exports them** and keeps `checkPassword`, which turns the problems into its
  `DomainError`. Core's code and tests import from the domain as before.
- **Core stays the authority.** A client's checklist is a help while typing; the server's refusal
  decides, and its `problems` detail names the same rules.

## Consequences

- One copy: a change to the rule reaches the checklist with the next client build.
- The contracts carry a little logic, not only shapes. It is kept to pure functions of their
  input, as the rest of the contracts are.
