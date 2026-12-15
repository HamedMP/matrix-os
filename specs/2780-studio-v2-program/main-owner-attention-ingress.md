# Owner Attention on main

The Platform owns mixed Chat, terminal and agent shelf state. All operations
use a verified account principal and strict, size-limited request bodies.
Responses are private and non-cacheable.

| Owner POST operation under `/api/v1/studio.attention.` | Authority | Result |
| --- | --- | --- |
| `get`, `list`, `counts` | Owner session | Exact item states, paged shelf or distinct mixed-kind counts |
| `set`, `undo` | Owner bearer or same-app-origin owner cookie, then account admission | Acknowledged owner state and undo token |

Writes hold the existing account deletion fence through commit, followed by
the Attention owner and item locks. Stale undo conflicts, expired or
foreign undo is not found, and a pending account deletion rejects writes.
Startup migrates the independent Attention scope and schedules bounded
retention. Account export and erasure include both Attention tables.

Native address-only records can still be decoded, exported and erased.
Platform owner sessions carry no verified native installation, pane birth
or saved SSH enrollment proof. The public shelf omits their state from item
reads, history and counts, and refuses native writes and legacy native Undo.
A claimed device or birth in a request does not establish that authority.

Scoped and overall counts are evaluated in one database statement so a
concurrent Archive or Snooze change cannot split the response across snapshots.

Local verification exercises the mounted Platform routes with the migrated
disposable database. Host settlement triggers and the mixed Inbox remain
separate consumers.
