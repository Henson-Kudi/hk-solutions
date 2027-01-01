# ADR 0135: An app asks what a person may do in a business

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** Henson, 2027-01-01: a new `GET /business/access` route, over adding permissions
  to `/me/businesses` or showing every menu and letting the server refuse.
- **Decides:** how a client learns a person's permissions and branches in the business they are in.
- **Relates to:** ADR 0067 (what the gateway asks core), ADR 0082 (`/me/businesses`), ADR 0097
  (members and their branches), row 4.2 (the web shell).

## Context

The web shell (row 4.2) hides the menus and buttons a person cannot use, and offers only the
branches they may work in. The gateway asks core on every request in a business what the person may
do there (the admission, ADR 0067) and puts the permissions in the 60-second token it mints for the
service, but it tells the client nothing. `/me/businesses` lists the businesses and the person's
built-in role, not the permissions a role made by the business grants. `GET /branches` lists the
branches the person may work in; nothing lists the permissions.

## Decision

- **`GET /business/access`**, a route of the `business` kind under core's `/business` prefix, so
  the gateway routes it as it is. Every member may read it; someone who is not a member is refused
  403 `IDENTITY_ACCESS_DENIED`, as on every route of a business.
- **It answers `myAccess`:** the business, whether the person owns it, the built-in role or null,
  the permissions, and the branches they may work in (null for every branch).
- **From the membership as it stands,** by core's own `authorize`, the read every route in a
  business already makes. Not from the token: the gateway's token does not carry ownership or
  branches, and it may be a minute old.
- **A help to the app, not a guard.** Every route still checks the permission itself. An app that
  shows a button the person may not use meets a 403 and says so.

## Consequences

- The shell asks once when a business is entered, and again when a route answers 403, since the
  role may have changed.
- The permissions are those the role grants, less those of products the business does not have,
  as the gateway's are; a client does not combine roles or products itself.
