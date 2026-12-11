# ADR 0022: The approval PIN and step-up on a shared device

- **Status:** Partly superseded by 0086 (the approval: it becomes a step-up)
- **Date:** 2026-11-28
- **Decided by:** Henson
- **Relates to:** ADR 0002 (the universal runtime), ADR 0003 (tenancy and row-level security),
  ADR 0013 (the audit chain), ADR 0016 (accounts; this is part 5, the last, of identity), ADR 0017
  (sessions and the password lockout), ADR 0020 (access)

## Context

Plan row 3.2 lists a "device PIN", and section 12 says BizTrack's "device PIN for shared POS
devices" is kept.

BizTrack's documents say what that PIN is. It is not a way to sign in. A cashier's till sometimes
needs a yes from someone with more access: a discount above the cashier's limit, a void. A
manager walks over and types a six-digit PIN on the cashier's device; nobody signs out, and the
sale is recorded as authorized by the manager ("manager step-up"). BizTrack's rules: the PIN is
checked on the device, with no connection; five wrong PINs lock the device; a device that has not
synced for 30 days may not use it.

BizTrack also designed, and did not build, a scannable card carrying a long random secret, as a
stronger alternative to the PIN.

## Decision

### A PIN belongs to one member in one business, and the member sets it

`member_pins` has the tenant columns and the tenant policy: a PIN is the business's data, and a
person who works in two businesses has two. Only the member sets or removes their own PIN.
Nobody, the owner included, sets or sees another person's.

A PIN is six digits, and not one of the few everyone tries first: one repeated digit, or a
straight run up or down.

### It is stored as a slow hash, tied to the membership

A six-digit PIN has a million possibilities, so the hash is Argon2id (the same hasher as
passwords, ADR 0016), and the column is to be treated as a secret. What is hashed is the PIN
together with the membership's id, so a hash copied onto another member's row matches nothing.

### Setting a PIN needs proof that it is really the person

The current PIN, or a sign-in in the last ten minutes. Without this, anyone who picked up a
manager's unlocked phone could give them a new PIN and then approve their own discounts with it.
Someone who forgot their PIN signs in again and sets a new one.

### The approver is named first, then types the PIN

BizTrack compared the typed PIN with every manager's hash and took whichever matched as the
approver. Two managers with the same PIN were told apart by luck, and each attempt cost one slow
hash per manager.

Here the device lists who could approve (`listApprovers`), the approver picks their name, and
their PIN is checked against their own hash only. **This changes the screen**: a list, then a
PIN pad.

### An approval is worth what the approver's role allows

`approve` is given the permission that needs approving and, when the action belongs to a branch,
the branch. It succeeds only when the approver is an active member, holds that permission, may
work in that branch, has a PIN, and is not the person asking. It returns who approved what,
where, for whom and on which device. The product records that with the sale.

Everything that makes an approver ineligible gets one answer, `IDENTITY_STEP_UP_NOT_ALLOWED`,
and no attempt is counted for it.

A PIN set before a person was removed does not work after they are added again: only a PIN set
during the membership as it stands counts.

### Five wrong PINs lock, for the device and for the approver

Two counts are kept for each attempt: one for the device and one for the approver. Five wrong
PINs in fifteen minutes lock both for fifteen minutes.

- The device's count is BizTrack's rule: a till someone is guessing on stops accepting PINs.
- The approver's count is new. Without it, a person with several tills, or one who invents
  device ids, gets five more guesses at a manager's PIN on each.

The attempt is counted, in a transaction that commits, **before** the PIN is looked at; the slow
hash runs outside any transaction; a right PIN clears both counts. This is the pattern of the
password lockout (ADR 0017), and the counting rule is now one function with two sets of limits.
On PostgreSQL the counts are read under a lock, so guesses that arrive together are counted one
after the other. A test sends twenty at once and checks that five are looked at.

### Approving runs offline

`approve`, `listApprovers` and `pinStatus` are declared `offline: true`: a till with no
connection must still be able to get a manager's yes. They need only the business's own data
(members, roles, PIN hashes, counts), which is what a device receives by sync. One scripted
scenario is run on the in-memory storage and on PostgreSQL, and both must produce the same
transcript.

`setPin` and `removePin` need the server.

A device working offline passes when it last received the business's members and PINs. After 30
days without a sync, approving is refused until it connects: someone removed a month ago could
otherwise still approve on it.

### Audit

Setting, changing and removing a PIN, every approval, and every lockout are written to the
business's audit chain. A lockout is recorded as the doing of the person signed in on the
device, not of the approver, who may not have been there. Neither the PIN nor its hash is ever
written.

## Consequences

- Two more tables need Henson's line-by-line review: `member_pins` and `step_up_attempts`. Both
  are tenant-scoped; neither is on the list of global tables.
- **A PIN's hash will be on every device of the business**, because approving works offline. A
  person who copies a device's database can try all million PINs against it without the lockout
  ever seeing an attempt. Argon2id makes that slow, not impossible. BizTrack's documents record
  the same weakness. It is bounded by what the PIN is worth: an approval, on that business's
  tills, recorded in the approver's name, by someone who already has a device of the business in
  their hands. It is not a credential for signing in.
- The device adapter (SQLite, phase 6) has to provide Argon2id on the device, with the same
  parameters, and its own counts. The lockout on a device that is offline protects that device
  only; the counts meet when it syncs.
- The step-up screen differs from BizTrack's: pick the approver, then the PIN.
- `core/identity` has no table of devices. A device says which device it is, and that id is used
  for counting only. Registering and revoking devices belongs with sync and document numbering
  (plan section 6 and row 3.9).
- The gateway must pass the session's sign-in time to `setPin`; `authenticate` already returns
  it.
- This completes plan row 3.2. One test (`identity-flows.spec.ts`) walks BizTrack's journeys end
  to end on PostgreSQL: sign up by phone, verify, sign in with a password and with a code, create
  a business, invite by phone and by email, accept, choose between two businesses, set a PIN and
  approve at a till, renew a session, reset a password, suspend a member, sign out. Until row
  3.11 adds routes, "end to end" means from the use case a route will call to the database.

## Open

- **The scannable card** BizTrack designed: a long random secret printed as a QR code, issued by
  the owner. Its hash would be safe on a device where a PIN's is not. Not built. `member_pins`
  holds PINs only; a card would be its own table and a second way into `approve`.
- **Turning PINs off for a business** that has moved to cards: with the card.
- **An approver's own limits.** BizTrack's rule R26 says a manager cannot approve a discount
  beyond their own limit. Limits belong to the sales product; `approve` returns who approved, so
  the product can apply the rule.
- **Telling the owner** when a till is locked or a PIN is changed. The audit trail has it;
  notifications are a later row.
- **The numbers** (five attempts, fifteen minutes, ten minutes for a fresh sign-in) are my
  proposal. Thirty days is BizTrack's.
