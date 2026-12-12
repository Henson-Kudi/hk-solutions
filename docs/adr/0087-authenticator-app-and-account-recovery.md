# ADR 0087: The authenticator app, and getting an account back

- **Status:** Accepted; partly superseded by 0088 (a session records its second step in a field
  of its own, not as the method `totp`) and by 0094 (point 1 of the decided points: a passkey or
  the authenticator is required of owners and marked roles from the start, not after thirty days). Built in parts: the authenticator app, its backup codes
  and its step-up actions first (PR #153); then the two-step sign-in and password reset with the
  password as a step-up action (ADR 0088); then tier 2 recovery and the phone or email change
  notice; then the owners' requirement. Tier 3 waits for HK's staff console.
- **Date:** 2026-12-11
- **Decided by:** Henson (the recovery tiers and the factor order; then the three open points and
  clearing lost passkeys in recovery, all on 2026-12-11)
- **Relates to:** ADR 0016 (accounts, codes, password reset), ADR 0017 (sessions and the lockout),
  ADR 0018 and ADR 0085 (passkeys), ADR 0023 (the account's audit trail), ADR 0081 (a person's own
  account, codes-only accounts), ADR 0086 (step-up)

## Context

Today a person signs in with a password, a code sent to a verified phone number or email, or a
passkey. Anyone who controls the mailbox or the SIM can sign in by code. That is fine for most
people, and it is how a codes-only account (ADR 0081) works, but it means the mailbox or SIM is
the whole account.

ADR 0086 orders the ways of proving it is you: a passkey, then **an authenticator app**, then a
password and a code. The authenticator app does not exist yet. Adding a second factor also raises
the question every second factor raises: what happens when it is lost?

Henson compared the recovery of a crypto exchange's admins, where two other admins restore an
account after checking the person out of band. Most of HK's people are cashiers and shop owners,
who lose a phone far more often than they are targeted; that process for everyone would bury
support. Henson chose three tiers (2026-12-11), below.

## Decision

### Passwords stay, and stay optional

A person may have a password, or sign in by codes only (ADR 0081), and is encouraged to add a
passkey. Passwords are not removed:

- **Code-only makes the mailbox or SIM the whole account**, with no second thing to know.
- **Every sign-in would cost a message.** SMS is paid per message, and email is less common than
  a phone among HK's merchants.
- **Codes are phished as easily as passwords.** Only a passkey stops phishing.

### The authenticator app (TOTP)

- **The standard:** RFC 6238 as every authenticator app uses it: SHA-1, six digits, thirty
  seconds, the step before and after accepted for clock drift. A code is accepted once: the last
  step used is stored, and an earlier or equal step is refused.
- **The secret** is 160 random bits, shown once while setting up (a QR code of an `otpauth://`
  address, and the text for typing in). It is stored **encrypted**, unlike a password or a passkey,
  because checking a code needs the secret itself: AES-256-GCM, with a key from the setting
  `IDENTITY_TOTP_KEY` and its id stored beside it so keys can be rotated. A key in AWS KMS can
  replace the setting later, behind the same port.
- **A library does the arithmetic,** behind a port, as for WebAuthn (ADR 0018): `otpauth` (MIT),
  pinned, in a new `core/identity/infra-totp` lib, tested against RFC 6238's own test vectors.
- **Setting it up** is prepare, then commit. Preparing shows the secret, the QR code and the ten
  backup codes, once, and turns nothing on; it waits ten minutes. A code from the app then proves
  the app holds the secret (five wrong ones end the setup). Turning it on is the step-up action:
  its answer is kept by the idempotency layer (ADR 0086), so it shows no secret, which is why the
  secret and the codes are shown when preparing. One authenticator per person.
- **Ten backup codes** are shown with the secret and work once it is on: ten characters each from
  an alphabet with no look-alike letters, stored as an HMAC under the server's code key, bound to
  the person, so a copied table is useless. Each works once. New ones are made the same way,
  prepare then commit: they replace the old set only when turned on, after a step-up. The person
  is told when three or fewer remain.
- **Wrong codes** are counted where they are used: in a step-up, with its lockout (ADR 0086: five
  in fifteen minutes lock step-up for fifteen); in a sign-in's second step, with the lockout of
  ADR 0017.

### Once it is on, signing in takes two steps

A person with an authenticator signs in with a password or a code, and then a code from the app
or a backup code. The first step answers "the second step is needed" with an id that lives five
minutes; the session starts only after the second. A passkey alone is enough: it is already two
factors, the device and the person's fingerprint or PIN.

The same applies to a password reset: a reset code alone does not get past an authenticator. The
person also gives an app code or a backup code, or goes to recovery. Otherwise the reset would be
a way around the stronger factor.

A person without an authenticator signs in as today.

### Changing how an account is secured is a step-up action

Someone holding a stolen session should not be able to lock the person out or keep a way in. So
these are step-up actions (ADR 0086), **adding to ADR 0086's first list**:

- adding or removing a passkey;
- turning the authenticator on or removing it, and replacing the backup codes;
- setting or changing the password;
- changing the phone number or email (already in ADR 0086's list).

A person setting up their first strong factor proves it with what they have, the password and a
code, as ADR 0086's order allows.

**Changing the phone number or email** also tells the old one, and for seven days the new one
cannot be used to start a recovery, while the old one can still cancel the change. A SIM swap's
usual first move is to change where codes go.

### Tier 1: lost part of it — the person helps themselves

They sign in with what they still have: another passkey, the app, or a backup code. Then they
replace what was lost, with step-up.

### Tier 2: lost every strong factor — wait, and everyone is told

For a person who can no longer prove it is them with a strong factor, but still has a verified
phone number or email. That is someone who has lost their authenticator and backup codes and has
no passkey left, **or someone whose passkeys are all lost**, with or without an authenticator.
The second matters because step-up asks a person with a passkey for a passkey (ADR 0086): without
this, someone whose only passkey was on a lost phone could not remove it.

1. They start a recovery at `/auth/recovery` with a code sent to that phone number or email.
2. A **waiting period** starts: 72 hours, or seven days when they own a business that is open.
3. Every verified phone number and email, and every live session, is told at once, and can cancel
   it with one tap. Signing in with a passkey, the app or a backup code also cancels it: the person
   evidently has their factors.
4. After the wait, a fresh code to the same phone number or email completes it. The authenticator,
   the backup codes **and every passkey** are removed, every session ends, sign-in lockouts are
   lifted, and the person signs in and sets up again. Each passkey removed is named in the
   message that confirms it, so the person can also remove it from the device or password
   manager that held it. A passkey still at hand is added back in a minute; one left on a stolen
   phone must not outlive the recovery (Henson, 2026-12-11).

The delay is the protection: an attacker with the mailbox still has to get past the real person
noticing. One recovery can be open per person; a cancelled one cannot be restarted for 24 hours.
The new phone number or email of a change in its first seven days cannot start one.

A person who has lost every phone number and email as well cannot use tier 2. If they work in a
business, the business removes them and invites their new account. If they own one, tier 3.

### Tier 3: an owner who lost everything — two people at HK

For the owner of a business who cannot use tier 2, Henson's four-eyes design is kept:

1. **Start:** an HK support person checks the owner out of band (a video call, the business's
   registration documents from onboarding, the legal representative's ID), records how and why,
   and starts the recovery with step-up. The owner is told at every phone number and email at once.
2. **Approve:** a different HK support person, with step-up, approves or rejects. Approval, in
   one transaction, removes the authenticator, backup codes and passkeys, clears the password,
   lifts the lockouts and ends every session.
3. **Complete:** the owner gets a single-use link at a phone number or email they can now use
   (checked by the first person, and recorded), and the approver reads them a one-time code.
   Both are needed. Five wrong tries end the recovery. Each step must follow within 24 hours.

HK's own support staff are recovered this way too, and HK's top administrator by a break-glass
command on the server, run by two operators and audited as such. These need HK's staff console,
which does not exist yet: tier 3 is built with it. Until then, the break-glass command is the
only tier-3 path, and is used for owners too.

### What never happens

- **A business never recovers a person's account.** An account belongs to the person and may work
  in several businesses; an owner who could reset a cashier's account could take their access to
  every other one. The business removes the member and invites the new account.
- **Nothing is recovered by answering questions** (a mother's maiden name, a first school).
- **HK support never sees or sets a password,** and never reads a code to anyone but in tier 3's
  step 3.

### Audit and alerts

Setting up, removing and using the authenticator, each backup code used, and every step of every
recovery go to the account's audit trail (ADR 0023). A recovery started, cancelled or completed
is also an alert to HK's security channel; a second recovery of the same person within 90 days
raises an extra one.

## Consequences

- New global identity tables, each needing Henson's line-by-line review: `authenticators`,
  `backup_codes`, `recovery_requests`, and the pending second step of a sign-in.
- A new setting, `IDENTITY_TOTP_KEY`, required once the authenticator is built. Losing it makes
  every authenticator unusable; it is kept as carefully as the database.
- A new runtime dependency, `otpauth` (9.6 at the time of writing), pinned. Its one dependency
  is `@noble/hashes`, an audited hashing library.
- The session's sign-in method gains `totp`, as the second step.
- ADR 0086's first list of step-up actions grows by the account-security actions above.
- Tier 3 waits for HK's staff console; the break-glass command comes first.

## Decided on the open points (Henson, 2026-12-11)

1. **The authenticator is required for owners of a business that is open,** thirty days after it
   ships. Until then it is encouraged, with a reminder at each sign-in. For everyone else it stays
   optional. Whether to require it for other sensitive permissions is decided with those
   permissions.
2. **The waiting periods** are 72 hours, and seven days for the owner of a business that is open.
3. **A new phone number or email cannot start a recovery for seven days** after the change.
4. **Recovery clears lost passkeys too** (tier 2 above).
