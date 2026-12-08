# Spike 2792 E3: per-account harness profiles (ENG-771)

Question (spec 2792 Q7 / open question 27b): can two logins of the same harness coexist on one computer, and can a session move between them with "same model, full context"?

## What is built

- `resolveHarnessAccountEnv(home, harness, memberId)` returns `CLAUDE_CONFIG_DIR` (Claude Code) or `CODEX_HOME` (Codex) pointing at `~/.matrix/ai-accounts/<member-id>`, created with mode 0700, symlinks refused, the path built from the member UUID only.
- WS-4/WS-5 spawners get it from the Studio port `lifecycle.accountSwitch`.
- Removing a pool member deletes its profile directory.

## What is verified

- Unit tests: separate 0700 directories per member, symlink and path-injection refusal, cleanup (`tests/gateway/ai-accounts/profile-dirs.test.ts`).

## Not verified yet (needs real logins on a computer)

- Claude Code honours `CLAUDE_CONFIG_DIR` for credentials and session storage in the pinned version (documented behaviour; confirm on a dev computer).
- Resuming a Claude session under a different `CLAUDE_CONFIG_DIR`: sessions live under the config directory, so "full context" needs the transcript copied into the target profile or a summary hand-off. Until this is proven, the switch keeps the same model and WS-4 should fall back to a summary hand-off, and the 5.6 toast must then say so (spec Q7).
- Codex `CODEX_HOME` resume across homes: same open question.

Owner for the follow-up: WS-15 with WS-4 (spawner call sites).
