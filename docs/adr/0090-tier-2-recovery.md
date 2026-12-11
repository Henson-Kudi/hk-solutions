# ADR 0090: Tier 2 recovery, as built

- **Status:** Accepted. Built in two parts: the rules, the use cases, the table and its cleanup
  first; then the routes, the notices with their cancel links, the security alerts and the
  sign-in that cancels.
- **Date:** 2026-12-11
- **Decided by:** Henson (2026-12-11: recovery before the phone or email change; cancel by a link
  in every notice and from a session; alerts as warn log lines for now; a code purpose of its own;
  the two parts). The points marked _proposed_ below are defaults put forward in the first PR, for
  Henson to confirm or change at review.
- **Relates to:** ADR 0087 (the recovery tiers; this ADR adds to its tier 2 and changes none of
  it), ADR 0016 (codes), ADR 0017 (sessions and the lockout), ADR 0023 (the account's audit
  trail), ADR 0073 (cleanup).

## Context

ADR 0087 sets out tier 2: a person who lost every strong factor but still holds a verified phone
number or email starts a recovery with a code, waits 72 hours (seven days for the owner of an
open business) while everyone is told and anyone can cancel, then completes it with a fresh code,
which removes the authenticator, the backup codes and every passkey. Building it raised questions
ADR 0087 leaves open: how the codes are told apart, how a notice can cancel, how long a ready
recovery stays ready, and how long the rows are kept.

The phone or email change of ADR 0087, with its seven days in which a new phone number or email
cannot start a recovery, is built after this, in a PR of its own.

## Decision

- **A code purpose of its own, `recovery`.** A password reset code cannot start or complete a
  recovery, and the messages say what the code is for. The `otp_challenges_purpose` check is
  dropped and added again with the new value, under the contract-migration label. On WhatsApp the
  code goes in an approved template, `otp_recovery`.
- **Three calls.** `requestRecoveryCode` sends a code to a verified phone number or email (to one
  that is not, it answers the same and sends nothing). `startRecovery` takes the code and starts
  the wait. After the wait, `requestRecoveryCode` again and `completeRecovery` with the new code.
  Only the phone number or email the recovery was started with completes it.
- **Only for a person with something to lose.** A person with no authenticator and no passkey
  signs in with a code; for them `startRecovery` answers `IDENTITY_RECOVERY_NOT_NEEDED`, and only
  once the code is right, so the answer tells a stranger nothing.
- **A ready recovery stays ready for seven days, then expires** _(proposed)_. One nobody completes
  must not stay ready for months, long after the notices were read and forgotten. An expired one
  is closed when the next one starts.
- **Completing ends every session with the reason `recovered`,** a new value of the
  `sessions_revoke_reason` check (dropped and added again, under the same label), and lifts the
  lockout after wrong passwords, as ADR 0087 says.
- **Cancelling.** Every notice carries a link with a 256-bit token (prefix `hkc_`); only its hash
  is stored. Whoever holds the message may cancel with it: cancelling is safe. A session of the
  person can cancel too, and a sign-in with a strong factor cancels quietly. A second tap of the
  link answers the same as the first and tells nobody twice; after completion it answers
  `IDENTITY_RECOVERY_COMPLETED`.
- **One open recovery per person** is a partial unique index. A cancel and a completion arriving
  together lock the row and are taken one after the other.
- **Notices and alerts go after the transaction,** through two ports: `RecoveryNotices` (every
  verified phone number and email: started, with the cancel link; cancelled; completed, naming
  each passkey removed) and `SecurityAlerts`. Alerts are a warn log line with a fixed field, ids
  only, for an alarm to watch, until HK has an alerting channel. A start within 90 days of
  another is marked `repeat`.
- **Whether a person owns an open business** is asked of tenancy through a port,
  `BusinessOwnership`, before the transaction; identity does not read tenancy's tables.
- **Kept a year from the start, then deleted** _(proposed)_ by core's worker (ADR 0073). That
  covers the longest a recovery can be open (14 days) and the 90 days that decide a repeat, with
  room. The account's audit trail keeps every step for good.

## Consequences

- A new global table, `recovery_requests`, and migration 0010, which also widens two checks: it
  needs Henson's line-by-line review and the contract-migration label.
- A new WhatsApp template, `otp_recovery`, to be approved on WhatsApp's side before WhatsApp
  carries recovery codes; until then SMS and email do.
- The second part adds `RECOVERY_LINK_BASE`, the routes under `/auth/recovery` and `/me`, the
  wording of the notices, and the alert log line.
