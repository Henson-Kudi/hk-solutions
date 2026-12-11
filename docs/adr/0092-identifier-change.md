# ADR 0092: Adding or changing a phone number or email

- **Status:** Accepted. Built in two parts: the rules, the use cases, the table and its cleanup
  first; then the routes with their step-up, the notices with their cancel links, and the
  wiring in core.
- **Date:** 2026-12-12
- **Decided by:** Henson (2026-12-12: change and add, removing later; the old one held for seven
  days; a cancel ends every session; two parts). The points marked _proposed_ below are defaults
  put forward in the first PR, for Henson to confirm or change at review.
- **Relates to:** ADR 0087 (the recovery tiers, which set the seven days; this ADR adds to it and
  changes none of it), ADR 0086 (step-up), ADR 0090 and ADR 0091 (tier 2 recovery), ADR 0016
  (codes), ADR 0073 (cleanup).

## Context

ADR 0087 makes changing the phone number or email a step-up action. It tells the old one, which
can cancel the change for seven days, and for those seven days the new one cannot start a
recovery. A SIM swap's usual first move is to change where the codes go. Until now a person
could not change either, nor add the one they lack: someone who signed up by phone had no way
to add an email.

## Decision

- **Add and change, under the same rules.** Adding one the person lacks is a change from
  nothing. An attacker with a session could add their own email as easily as change one, so
  both get the seven days. Removing one comes later, with its own rules.
- **Prove the new one first, then change with a step-up.** A code goes to the new phone number or
  email (a code purpose of its own, `identifier_change`); the change takes that code and, in the
  second part, a step-up token for `core.identifier.change`. The `otp_challenges_purpose` check
  is dropped and added again, wider, under the contract-migration label, as in ADR 0090.
- **Who is told.** The one it replaced and the person's other verified one, with a link that
  cancels the change (`hkx_` token, kept only as a hash). Never the new one, which may be the
  attacker's. A phone number or email never verified is not "the old one": it is not told, and a
  cancel does not give it back.
- **For seven days after a change:**
  - **the one it replaced is held for its person.** Nobody else can sign up with it or change to
    it; they are told it is taken. So a cancel can always give it back.
  - **the new one cannot start a recovery** (`IDENTITY_RECOVERY_IDENTIFIER_NEW`, 409, with
    `usableFrom`), answered only once the recovery code is right. The other one still can.
  - **no other change of the same kind** _(proposed)_ (`IDENTITY_IDENTIFIER_CHANGE_TOO_SOON`,
    409, with `settlesAt`). Without this, an attacker could change twice and leave the first
    cancel link pointing at a change already replaced. A change of the other kind is allowed.
- **Cancelling** gives the old one back (or removes an addition), ends every session with a new
  reason, `identifier_change_cancelled`, and tells the old one and the other one. Whoever made
  the change had a session. The `sessions_revoke_reason` check is widened in the same migration.
  A second tap answers the same; a tap after the seven days is refused
  (`IDENTITY_IDENTIFIER_CHANGE_SETTLED`). The link is the only way to cancel: a session cannot,
  since the session may be the attacker's.
- **Two changes made at once** are taken one after the other: looking for the person's change
  locks their row first, so the second sees the first and is refused as too soon.
- **A security alert** for each change and each cancel, ids and kinds only, as ADR 0090's.
- **Rows are deleted a year after they were made** _(proposed)_, like a recovery's. A change binds
  for seven days; the year is for whoever looks into an account taken over, and the account's
  audit trail keeps every step for good.

## Consequences

- One new global table, `identifier_changes`, and migration 0011, which drops and adds again two
  checks: it carries the contract-migration label.
- Sign-up asks whether a phone number or email is held, and a recovery whether its phone number
  or email is new.
- The second part adds the routes, the step-up action, the notice wording with the cancel link
  (a setting of its own, like `RECOVERY_LINK_BASE`) and the wiring in core.
