# ADR 0094: A passkey or the authenticator, required of owners and marked roles

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson (2026-12-12: no thirty days; owners set one up during onboarding; roles
  marked as requiring one; a setup-only session at sign-in; a first one without a step-up for ten
  minutes after signing in; a change of role ends the person's sessions; marking a role signs out
  its holders who have neither). The point marked _proposed_ is put forward in this PR, for Henson
  to confirm or change at review.
- **Supersedes:** point 1 of "Decided on the open points" in ADR 0087 (the authenticator required
  of owners thirty days after it ships, with reminders until then, and optional for everyone
  else).
- **Relates to:** ADR 0087 (the authenticator and the recovery tiers), ADR 0085 (passkeys), ADR
  0086 (step-up), ADR 0088 (two-step sign-in), ADR 0079 (the gateway asks core about every
  request).

## Context

ADR 0087 required the authenticator of owners thirty days after it shipped. Henson replaced that
with a rule that applies from the start, to owners and to whichever roles a business chooses, and
accepts a passkey as well as the authenticator. This ADR records how the rule is built. It ships
in two parts: the rule, its storage and its use cases first; its routes, the refusals and the
onboarding step second.

## Decision

- **Who.** A person must have a passkey or the authenticator app on, either or both, while they
  hold an active membership whose role requires one. The owner role always does. Any other role
  does when it is marked: roles gain `requiresStrongFactor`, set when the role is made or changed
  by someone who may manage roles. It cannot be taken off the owner role.
- **Asked on every request.** A session is "setup-only" while its person must have one and has
  neither. Core works this out each time it checks a session, which the gateway asks for every
  request (ADR 0079), and not once at sign-in. A role marked today therefore applies on the
  person's next request.
- **Read outside any business.** Roles live inside each business, behind row-level security. So
  that a sign-in need not open every business a person belongs to, the global directory of who
  belongs where (`user_businesses`) carries the mark of each membership's role. It is written in
  the same transaction as the membership, and again for every holder when a role's mark changes.
- **At sign-in.** A sign-in with a password or a code answers `setup_required` in place of
  `signed_in`, with a session all the same. A sign-in finished with the authenticator or a passkey
  proves the person has one, and is never setup-only. Until one is set up, the session may only
  set up a passkey or the authenticator, and sign out; everything else is refused with
  `IDENTITY_STRONG_FACTOR_REQUIRED` (part 2).
- **Without a step-up, briefly.** For ten minutes after signing in, a setup-only session may add
  its first passkey or turn on the authenticator without a step-up: the sign-in has just proved
  the password or a code. Later changes keep their step-up (part 2).
- **Sign-outs.** A change of a person's role in a business, a suspension and a removal end all
  their sessions, in every business: a session is the person's, not one business's
  (`role_changed`). Marking a role ends the sessions of those of its holders who have neither a
  passkey nor the authenticator (`strong_factor_required`). Both happen once the change has
  committed. A failure is a warn log line, `sessions not ended after a change of role`, and the
  rule above still holds the person to setting one up. Joining a business, by an invite or
  directly, signs nobody out. Changing only the branches, or giving the same role again, signs
  nobody out either.
- **The last one stays** _(proposed)_. Someone who must have a passkey or the authenticator cannot
  remove the last of them: `IDENTITY_STRONG_FACTOR_LAST` (409). They add another first.
- **Onboarding** _(part 2)_. A first step, `security`, comes before `business`: a business cannot
  be created until its owner has a passkey or the authenticator.
- **Existing owners.** The migration marks every owner role and every owner's directory line, so
  owners from before it meet the rule at their next request.

## Consequences

- An owner who has neither, today, is held to a setup-only session from their next request once
  part 2 ships. Part 1 changes what sign-in answers, but refuses nothing yet.
- Every request asks three more small questions of the database: the directory line, the
  passkeys, and the authenticator. Each is answered from an index.
- A person who loses every factor uses recovery (ADR 0090). Recovery removes them, so their next
  sign-in is setup-only, and they set one up again before doing anything else.
- The web and mobile apps handle `setup_required`: a screen to add a passkey or turn on the
  authenticator, and nothing else, until it is done.
