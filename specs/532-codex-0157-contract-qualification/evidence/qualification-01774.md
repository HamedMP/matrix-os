# Codex 0.177.4 provider contract qualification

[ENG-790](https://linear.app/matrix-os/issue/ENG-790/repair-red-ci-on-main) follows the [ENG-788 qualification](qualification-01750.md). The [main provider run](https://github.com/HamedMP/matrix-os/actions/runs/49158516216) selected 0.177.4 and rejected it on Linux x64 and Darwin arm64.

## Published inputs

- The [tagged exec source](https://raw.githubusercontent.com/openai/codex/rust-v0.177.4/codex-rs/exec/src/exec_events.rs) has SHA-256 `36384bc7bbf707d469e953d7c383baaca45edcc1e6fa9900783ce62d00fb9932`.
- The official Linux x64 CLI reported 0.177.4 and generated the experimental schema with SHA-256 `941e74d0b491f15df92624acdd2f6583d2ed6008d3061b5d82c9c79aed0358f3`. Both [hosted targets](https://github.com/HamedMP/matrix-os/actions/runs/49158516216) reported the same whole-schema and protected server payload digests.
- Both inputs are byte-identical to the inputs reviewed for 0.177.1 in [#3942](https://github.com/HamedMP/matrix-os/pull/3942). The retained [35-path delta](../../../tests/fixtures/codex-01774/reviewed-delta.json) reconstructs the 0.175.0 schema.

## Protocol review

- Exec adds an optional agent-message phase and a separate web-search `call_id`. Matrix correlates search events by the outer item ID.
- Changed server definitions remove the number format annotation from MCP elicitation and add image-input and client turn identity to lifecycle events. Matrix keeps this metadata out of projected events. The command, file-change and permission approval payload digests are unchanged.
- Codex retains the eligible-session automatic review default. The Matrix runner requests the user reviewer on thread start, resume and turn start, and rejects a different effective reviewer before issuing a turn. Managed installations retain the existing 0.171.0 pin.

## Verification

The production verifier rejected 0.177.4 on the parent and accepted the published bytes after the contract update. The 65 focused tests cover the full schema delta, altered routine and approval payload rejection, notification projection, and a mismatched reviewer. The official Linux CLI completed fresh, loaded-resume and cold-resume loopback turns with scoped sentinels A, A and C, user approval review, and sandbox network access disabled. Ten Python fixture controls passed.
