# Codex 0.174.0 provider contract qualification

[ENG-705](https://linear.app/matrix-os/issue/ENG-705/qualify-codex-01740-provider-contracts) covers the release that failed the scheduled [Codex Provider Contracts workflow](https://github.com/HamedMP/matrix-os/actions/runs/47280135557) at the exact-version guard.

## Published artifacts

- Tagged `codex-rs/exec/src/exec_events.rs` matches the retained 0.172.0 source. SHA-256 is `dafa872d7e86a099e56e28a329dcb9c03db90ed768c3b88cca8c91d46dc1d0e5`. [Official 0.174.0 release](https://github.com/openai/codex/releases/tag/rust-v0.174.0)
- The official CLI reports `codex-cli 0.174.0`. Its `app-server generate-json-schema --experimental` output has SHA-256 `8280dc2b906d1891a84f8b2f697a71562996e467f5147fed86ec7f810115a0ad` on both targets. [Linux x64 log](https://github.com/HamedMP/matrix-os/actions/runs/47280135557/job/144863437792), [Darwin arm64 log](https://github.com/HamedMP/matrix-os/actions/runs/47280135557/job/144863437425)

## Protocol changes from 0.172.0

- `item/tool/call` carries an optional nullable `supportedResultFormat` capability. It accepts `structuredContent` when present. The strict routine callback now validates this field and strips it before deduplication. Existing content-items replies remain an accepted branch of the released response union. Call and turn binding, the parent IPC payload, and approval flow still use the existing contracts. [Tagged app-server reply decoder](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/app-server/src/dynamic_tools.rs)
- `item/started`, `item/completed`, and `turn/completed` share the changed thread-item schema. Agent moderation can carry wellbeing scores and generated images can carry provider metadata. The existing Matrix event projection keeps that metadata out of the event stream while preserving the reply and image artifact. The command, file, input, permission, and elicitation request digests are unchanged.
- The routine `turn/start` schema changes only in the `additionalContext` description. The `turn/steer` description has the same change. Codex accepts the existing `{threadId}` cleanup request and the scoped Browser MCP status query. Their new optional fields are `savedSideChatIds` and `connectorId`, respectively. Native execution proof reads the same effective provider and credential-store fields from `config/read` after Codex dropped an unused search provider setting.
- The remaining changes cover voice settings and realtime voice selection, hook handling, gateway OAuth target metadata, Guardian review evidence, and filesystem and MCP diagnostics. The server request and notification method sets are identical. The client adds `account/voiceSettings/read` and `account/voiceSettings/write`.

## Verification

The production verifier rejected the published bytes before the paired version records and passes after the change. The retained exact-schema test accounts for the complete delta, accepts the official bytes using both target keys, and rejects altered approval payloads even when their whole-schema SHA-256 is refreshed. The routine callback regression first returned an unavailable result for both published hint values. After the fix, each supported hint routes once, and a retry with the same call ID and no hint receives the same result without a second IPC call. A schema-validated runner regression covers the new notification metadata and image artifact.

The exact Darwin arm64 executable passed the repository's isolated loopback Responses and stdio MCP probe. A fresh turn returned scoped sentinel A, loaded resume retained A, and cold resume returned C. A separate isolated probe advertised `matrix_routines`, observed the real Codex callback with `supportedResultFormat: structuredContent`, and completed the tool and turn using Matrix's existing `contentItems` reply shape. Both probes used synthetic credentials and reported `workspaceWrite` with `networkAccess: false`. These cover the native protocol and lifecycle. Live account and product Preview acceptance were outside the probes.

The managed CLI pin stays at 0.171.0. The separate Settings-native-auth allowlist keeps its existing records. This qualification admits the exact 0.174.0 provider contract.
