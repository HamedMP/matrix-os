# Owner Space read and pin on main

The Platform database owns the account's Spaces, saved membership and pin
revision. A selected runtime or a native device qualifies an item reference.
It does not select the account that supplies the data.

| POST operation | Authority | Result |
| --- | --- | --- |
| `/api/v1/studio.spaces.list` | Verified private owner session | Owner's active Space records, including empty Spaces |
| `/api/v1/studio.spaces.members` | Verified private owner session | Saved memberships for up to 30 exact item references |
| `/api/v1/studio.spaces.update` | Verified owner bearer or same-app-origin owner cookie, then account deletion admission | Committed Space record after matching ID and base revision |

All three routes reject unknown body fields, limit body size, and return
private, no-store responses. For pin, the owner/admission lock and the Space
revision check hold in one database transaction. A missing or foreign ID is
not found. A stale revision conflicts. An account scheduled for deletion
cannot pin. Existing owner export includes Space settings and membership and
the account erasure transaction removes both tables' owner records.

Local validation exercises the actual Platform app and migrated database,
strict ref and payload admission, cross-owner reads and pin rejection,
revision readback and account export and erasure. The Electron mount owns
selection and explicit page opening.
