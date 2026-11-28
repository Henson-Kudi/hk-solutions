# ADR 0021: Invites

- **Status:** Accepted
- **Date:** 2026-11-28
- **Decided by:** Henson
- **Relates to:** ADR 0003 (tenancy and row-level security), ADR 0013 (the audit chain), ADR 0015
  (messaging ports), ADR 0017 (sessions and tokens), ADR 0020 (access; this is the second half of
  part 4)

## Context

Plan row 3.2 lists invites among identity's flows, and section 12 says an external accountant "can
be invited to many tenants". BizTrack's documents give the rules it used: an invite is addressed
to a phone number or an email, carries a role, is sent as a link holding a random token, can be
used once, and can be accepted only by an account whose contact matches. Sending, re-sending and
cancelling were the owner's alone. They do not say how long an invite lasts.

ADR 0020 left invites to this pull request and said they "end in `addMember`".

## Decision

### An invite is the business's data; one more small table sits outside the businesses

`invites` has the tenant columns and the tenant policy, and is reached through
`ScopedRepository`. Whom a business has invited, and to what, is that business's data.

A link is opened before any business is chosen, so, exactly as for `user_businesses` in ADR 0020,
the question "which business does this link belong to?" cannot be answered from behind row-level
security. There is one more global table, `invite_tokens`: the hash of the token, the business,
its tenant, and the invite's id. No phone number, no email, no role.

- It is written in the same transaction as the invite, and only for the business that
  transaction is open for.
- **It only says where to look.** The invite is then read inside its business, and it must be
  pending, unexpired, and carry that same token hash. A test plants a pointer that leads a
  different token to a real invite and checks it opens nothing.

The alternative was to put the business's id in the link. It was not chosen: it makes the link
longer, which costs SMS segments, and it puts internal ids in front of people.

### The link holds a token; only its hash is stored

The token is 256 random bits behind the prefix `hki_`, made by the same `TokenCodec` as session
tokens (ADR 0017) and stored as SHA-256. It is returned to nobody: it goes into the message and
nowhere else. Sending an invite again makes a new token, and the old link stops working.

### Accepting needs an account that has verified the invited phone number or email

The person signs in (or signs up) first, then accepts. The account must hold the invite's phone
number or email **verified**; having typed it at sign-up is not enough. Otherwise the answer is
`IDENTITY_INVITE_NOT_FOR_YOU`, which says which kind of identifier is needed and never the
identifier itself.

Before signing in, the link's page can show what is offered: the business's name, the role's
name, and the masked destination. That needs no account; the token is the proof.

An unknown, cancelled or used link gets one answer, `IDENTITY_INVITE_INVALID`. An expired one
gets `IDENTITY_INVITE_EXPIRED`, because the person can do something about it: ask for it to be
sent again. Telling the two apart gives nothing away, since either answer needs the token.

### An invite is only as good as the member who sent it

When an invite is accepted, the member who sent it must still be an active member, still hold
`members:invite`, and still hold every permission of the role offered. Otherwise the invite is
refused as invalid, and nothing is used up.

Without this, a manager who was removed would leave working invites behind, and a role that was
widened after an invite was sent would hand out more than its sender could give.

Sending an invite again makes the sender the member who answers for it, after the same check. So
the owner can revive an invite whose first sender has left.

The person is then admitted by the same code that `addMember` uses (`access-core.ts`): a person
who is already a member, suspended ones included, is refused, so an old invite is not a way back
in for someone who was suspended; a person who was removed gets their membership back.

### Who may invite

`members:invite` is needed to invite, to send again and to cancel; `members:view` to list. By
default only the owner holds the first (ADR 0020), as in BizTrack, and a business may grant it to
a custom role.

### Limits

An invite lasts 7 days. It can be sent 5 times in all, at least 60 seconds apart; a send that no
channel accepted does not start the 60 seconds. A business can have 50 invites waiting, and make
50 new ones in 24 hours, cancelled ones included.

The last two exist because every invite to a phone number is an SMS that the platform pays for
and a stranger receives. They bound what one business can send in a day at 250 messages.

### The message

Sent through the messaging ports (ADR 0015): SMS then WhatsApp for a phone number, email for an
email address. It is marked sensitive, because the link is a secret.

The business's name comes from a `BusinessNames` port, answered by tenancy when it exists (row
3.3), not from the caller. It is put on one line and cut at 40 characters. When it cannot be
read, the message says "A business" and the invite is still sent.

When no channel takes the message, the invite still exists; the caller is told nothing was sent
and can send it again at once.

### Audit

Making, re-sending, cancelling and accepting an invite are each written to the business's audit
chain in the same transaction. The events carry ids, the kind of identifier and the role; never
the phone number, the email, the token or its hash.

## Consequences

- Two more tables need Henson's line-by-line review: `invites` and `invite_tokens`.
  `ACCESS_GLOBAL_TABLES` now lists two tables, `user_businesses` and `invite_tokens`. `invites`
  is not on it and must never be.
- A phone number or an email is stored in `invites` for people who have no account. It is
  personal data the business typed in; it is kept with the invite as a record after the invite is
  settled. A retention rule for settled invites is not decided here.
- A pointer in `invite_tokens` is removed when its invite is accepted, cancelled or sent again.
  The pointer of an invite that simply expires stays until one of those happens, or until the
  same person is invited again. It leads to an invite that refuses it.
- `addMember`'s steps moved from `access.ts` into `access-core.ts` unchanged, so both ways of
  becoming a member share them.
- The gateway needs two routes that take a token instead of a business header: looking at an
  invite (no session) and accepting one (a session, no business).
- A WhatsApp template named `team_invite`, with three blanks, has to be approved before WhatsApp
  can carry invites.

## Open

- **A business's name goes into a message sent under the platform's name.** A business could
  name itself to mislead. The name is cut at 40 characters and kept on one line; a review of
  business names belongs to tenancy or to onboarding.
- **"Invites waiting for me."** A person who signs up without the link does not see their
  invites. That needs a lookup by phone number or email across businesses, which is a second
  directory holding personal data. Not built; the link is the only way in.
- **A limit on members by plan** is still to come with entitlements; accepting an invite will
  check it where `addMember` does.
- **How long settled invites are kept.**
- **Declining an invite.** A person can only ignore one; it expires.
