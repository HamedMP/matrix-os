# Owner spaces and intake rules

ENG-759, Studio 97.3 and stabilisation step 9. Web and Electron use one owner space collection and the same sidebar and space page projection. A space groups items. Moving an item or deleting a space leaves its session and files in place.

## Authority and persistence

| Platform calls | Authority |
| --- | --- |
| `studio.spaces.list`, `studio.spaces.members` | Signed-in owner session |
| `studio.spaces.create`, `update`, `delete`, `setMembership`, `mapHerdr`, `importLegacy` | Signed-in owner session, same-origin check for cookies, bounded request body |

The platform derives the owner from the existing Studio session. Scoped API tokens, collaborators and app grants cannot use the collection. All storage keys and reads include the owner. A space can remember a computer without granting access to it. Opening a linked folder or item still goes through that host's exact binding and authorization. Signed-out Electron keeps its existing native Herdr view.

List returns each space with ID, revision, name, colour, placement, linked project, pin, and origin. `create` accepts a retry-stable UUID in `requestId`, name, optional colour, placement and linked project, and returns the persisted space. Placement defaults to all computers. A computer binding is either a runtime slot, or the Electron device UUID with an optional SSH alias (`null` for This computer). Paths use the linked computer's Files address convention. A runtime folder path is canonical and home-relative. A native folder path is canonical and absolute. `repoKey` describes canonical repository identity from project inventory. It is never a fetch target.

Edits, deletion and membership changes take an expected revision. The owner transaction checks the revision before each change. Delete removes memberships and keeps a bounded identity record to make retries safe. A create UUID cannot recreate a deleted row. The Web and Electron host controller publishes the returned persisted row before create resolves. Startup, focus and explicit refresh read the platform snapshot. A late refresh from another owner or before a local mutation cannot replace it.

## Membership and provenance

- **Added by hand** uses explicit owner memberships for chats, terminals and agents. Terminal membership uses computer and incarnation. Native identity additionally needs the device UUID and a stable core identity for reused addresses. A manual removal records an exclusion so the same automatic rule cannot immediately re-add the item.
- **Repo rule** matches a terminal's verified launch placement against the linked folder or verified repo key, including checkouts on other owned computers when placement allows. It does not use mutable foreground cwd, folder basenames or display labels. An item without launch or checkout evidence stays outside the rule.
- **Adopted from Herdr** maps exact computer, core session and native space ID to one owner record. Names and tabs come from existing typed inventory. Legacy derived keys may map through exact current inventory only. UI colours, pins and override names are stored on the owner record. Neither this mapping nor its deletion mutates the Herdr core.

The greenfield persists `studio-next:sidebar.spaces.v1` on the originating Electron profile. Migration keeps a stable source key for each local space, maps valid placement and colours, and resolves old row keys against exact owner inventory before assigning membership. Unresolved old references stay in the local source for retry. The write is scoped to the currently confirmed owner. Do not copy an account-ambiguous document automatically. Repeat migration returns existing records and leaves later edits and deletions intact.

## Acceptance

Exercise the registered platform route and Postgres store for owner isolation, retries, stale edits, deletion and migration. Exercise both host adapters against that producer for inline create and the 97.3 linked-folder target. The single coordinated smoke uses real owned data to create, rename, recolour, link, add and remove items, verify Herdr and repo provenance, pin, restart, and reread the same IDs and settings on Web and Electron. The existing diagnostic artifacts retain their own baseline and lease.
