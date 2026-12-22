# Codex 0.179.0 provider contract qualification

[ENG-810](https://linear.app/matrix-os/issue/ENG-810) follows the [ENG-790 qualification](qualification-01774.md). The [provider run on #4400](https://github.com/HamedMP/matrix-os/actions/runs/51181634171) selected 0.179.0 and rejected it on Linux x64 and Darwin arm64.

## Published inputs

- The [tagged exec source](https://raw.githubusercontent.com/openai/codex/rust-v0.179.0/codex-rs/exec/src/exec_events.rs) has SHA-256 `ed2c6e1d7077d5cbc283a83a4646139e5b8f1cad1192958691f2c526eca2a4a7`.
- The official Linux x64 CLI reported 0.179.0 and generated the experimental schema with SHA-256 `895d72fb172077ddbc34df6d64b662844b59ca22e1e7440978e83d53958cbf5b`. The hosted Darwin arm64 job reported the same digest.
- The retained [60-path delta](../../../tests/fixtures/codex-01790/reviewed-delta.json) reconstructs the 0.177.4 schema.

## Protocol review

- Exec collab tool calls can now end as `interrupted`. Matrix rejected that status and dropped the completion, which left the tool running in Chat. It now settles as cancelled.
- Exec adds `tool_call`, `function_call_output`, `hook_prompt` and `sub_agent_activity` items and an optional error severity. Matrix ignores the new items, so their tool activity isn't shown, and it still ignores error items.
- No server request or notification was added. The command approval payload changed only in the `approvalId` description: a sandbox retry reuses `itemId` with its own `approvalId`. Matrix identifies each approval by the JSON-RPC request ID, so a retry is a separate decision.
- `turn/completed` adds the `gatewaySpendLimitExceeded` error code. Matrix reports it as a failed turn without a specific reason, like the other spend-limit codes it doesn't map.
- `thread/start` adds an optional `isolatedDynamicTools` flag, which Matrix doesn't send. The `turn/start` change is documentation only.
- Eligible sessions still default to automatic review. The runner requests the user reviewer for 0.179.0 and rejects a different effective reviewer before issuing a turn. The managed install pin stays at 0.171.0.

## Verification

The new tests failed before the contract, runner and parser changes and passed after them. The production verifier accepted the published bytes. The official Linux CLI completed the loopback probe's fresh, loaded-resume and cold-resume turns with scoped sentinels A, A and C. All three threads reported the user reviewer and no sandbox network access. Account sign-in and a real Matrix computer were not tested.
