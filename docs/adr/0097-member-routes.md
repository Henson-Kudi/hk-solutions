# ADR 0097: The members of a business over HTTP, and nobody gives branches they do not have

- **Status:** Accepted
- **Date:** 2026-12-12
- **Decided by:** Henson (2026-12-12: a step-up for changing a member's role and for removing a
  member; none for listing members, setting their branches, suspending or reinstating). The points
  marked _proposed_ are defaults put forward in this PR, for Henson to confirm or change at review.
- **Relates to:** ADR 0020 (memberships and their rules, which the branch rule adds to), ADR 0021
  and ADR 0084 (invites, which follow the same rule), ADR 0086 (step-up), ADR 0094 (what signs a
  person out), ADR 0096 (the role routes, and step-up in a business).

## Context

The use cases for members have existed since ADR 0020, with no way to reach them over HTTP. Before
opening them, one gap showed. ADR 0020 says nobody gives, or acts on, access greater than their
own, and the code compared permissions only. A membership can also be limited to some branches.
Someone limited to one branch who may manage members could give a colleague every branch, or invite
a second account of their own with every branch. Inviting was already reachable over HTTP.

## Decision

- **Routes**, under `/members`, a prefix of the `business` kind:

  | Route                               | Permission       | Step-up                    |
  | ----------------------------------- | ---------------- | -------------------------- |
  | `GET /members`                      | `members:view`   | no                         |
  | `PUT /members/:memberId/role`       | `members:update` | `core.members.change_role` |
  | `PUT /members/:memberId/branches`   | `members:update` | no                         |
  | `POST /members/:memberId/suspend`   | `members:update` | no                         |
  | `POST /members/:memberId/reinstate` | `members:update` | no                         |
  | `DELETE /members/:memberId`         | `members:remove` | `core.members.remove`      |

  Every write takes an `Idempotency-Key`. Joining stays with invites: there is no route that adds
  an account directly.

- **Suspending takes no step-up**: keeping someone out must be quick, and can be undone. Someone
  using a colleague's unlocked device could suspend people, but only those with no more access than
  that colleague.
- **Nobody gives, or acts on, branches they do not have** _(proposed)_. The branches given must all
  be the giver's own, and "every branch" can be given only by someone who has every branch. The
  same holds for the member acted on: someone limited to one branch cannot change, suspend or
  remove a member who also works elsewhere. The refusal is a 403,
  `IDENTITY_BRANCHES_EXCEED_OWN`.
- **Invites follow the same rule** when made, when sent again, and when accepted. At acceptance the
  sender's branches are read as they stand, as their role already was: an invite offering more than
  its sender has by then is no longer valid.
- **Every branch must be said.** `branchIds` is a list or `null`, and leaving it out is refused, so
  that a client's mistake does not open every branch to someone.
- **The summary names the person, the roles and the business**, and says what follows: "Change the
  role of Cy Example in Ada Boutique from “Cashier” to “Manager”: they will have to sign in again".
  Someone who is not in the business is not named.
- **The audit record** of a change of branches now says which branches were given, and that of a
  change confirmed with a step-up names it.

## Consequences

- Only people limited to some branches notice the new rule. The owner has every branch. By default
  no other built-in role may invite or change members, so it touches people to whom the business
  itself gave those permissions and a branch limit. An invite already waiting from such a person
  that offers more branches than they have stops working.
- A branch id is checked for its form, not that the branch exists, as for invites. Naming one that
  does not exist opens nothing: the gateway's admission refuses it.
- The gateway reads the prefixes from `@hk/contracts/core-api`, so it is deployed with core.
- Still to come: transferring ownership, which needs a design of its own, and the roles and team
  screen (plan row 4.3b).
