# Codex 0.177.1 provider contract qualification

The [post-merge provider workflow](https://github.com/HamedMP/matrix-os/actions/runs/48859373487) resolved 0.177.1 after the 0.175.0 qualification landed. Both targets reached the exact-version refusal. This update extends [ENG-788](https://linear.app/matrix-os/issue/ENG-788/qualify-codex-01750-provider-contracts) to the published version CI now selects.

## Published inputs

- [The official 0.177.1 release](https://github.com/openai/codex/releases/tag/rust-v0.177.1) provides the tagged source reviewed here. Its SHA-256 is `36384bc7bbf707d469e953d7c383baaca45edcc1e6fa9900783ce62d00fb9932`.
- The exact Darwin arm64 and Linux x64 npm archives matched the registry's SHA-512 integrity strings. The native Darwin binary reported `codex-cli 0.177.1` and generated the experimental schema locally with SHA-256 `941e74d0b491f15df92624acdd2f6583d2ed6008d3061b5d82c9c79aed0358f3`. The official runtime on each hosted target independently reported the same complete-schema and consumed-method digests. [Linux](https://github.com/HamedMP/matrix-os/actions/runs/48859373487/job/150245793932) · [macOS](https://github.com/HamedMP/matrix-os/actions/runs/48859373487/job/150245793479)

## Protocol review

- Exec added optional message phase and renamed the inner web-search call ID to `call_id`. The outer thread item ID still correlates search start and completion. Matrix projects text and search state with that outer ID and omits the raw provider data.
- The [35-path schema delta](../../../tests/fixtures/codex-01771/reviewed-delta.json) reconstructs 0.175.0 from 0.177.1. The four changed protected server payloads cover removal of number formats from MCP form annotations and new image-input path and opaque turn identity metadata in the lifecycle notifications. Matrix still cancels unsupported value forms, keeps image details and client turn IDs private, and projects the same image artifact. The new client request fields are optional, including dynamic-tool output schemas and search selection. Matrix sends neither.
- Codex 0.177.1 retains the eligible-session automatic review default and the same explicit user reviewer field. Matrix requests `user` for fresh threads, resumed threads and turns, and rejects a different effective reviewer before starting a turn. The managed installer stays on 0.171.0. Unreviewed versions still fail closed.

## Verification

The production verifier rejected the official 0.177.1 source and schema on the parent, then accepted them after both exact version records were added. Three runner regressions first failed because the 0.177.1 requests omitted the reviewer. The official Darwin binary also completed fresh, loaded-resume and cold-resume turns using the existing loopback Responses and stdio MCP probe. The scoped MCP result markers were A, A and C. Each thread reported `approvalsReviewer:user` and `workspaceWrite.networkAccess:false`. Forced initialization cleanup passed. The probe uses fixture responses and isolated credentials-free state. Current-head hosted checks and signed-in product acceptance are separate.
