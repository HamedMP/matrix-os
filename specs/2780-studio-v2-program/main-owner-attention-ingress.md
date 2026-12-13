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

Local verification exercises the mounted Platform routes with the migrated
disposable database. Host settlement triggers and the mixed Inbox remain
separate consumers.
