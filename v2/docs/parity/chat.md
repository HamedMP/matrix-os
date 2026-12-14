# Chat parity

Baseline 16649d13ac. Evidence below uses apps/web/src/chat unless prefixed with
W (apps/web/src), C (packages/contracts/src), H (packages/agent-host/src) or U (packages/ui/src/components).
Partial means only the named subset works. Missing rows cite the nearest existing boundary.
The progress column tracks this branch separately from the baseline.

Reviewed reference 5ded2b0570 including Sidebar, SidebarThreadRow, ChatComposer,
ComposerPromptEditorTiptap, RightPanelTabs, DiffPanel, GitActionsControl, provider
settings, builtInDrivers, registry driver and the associated user guides.
Use ADR 0003 for archive and one-sidebar semantics. Keep provider capabilities explicit.

## Navigation

| Capability                                                                                 | Baseline and evidence                                                | Plan / progress                                                                                             |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Project folders, collapse, counts, new in folder                                           | Partial, mixed scoped tabs W/library/scoped-tabs.tsx:70              | Done in 32d2bf48e8. Chat routes switch the single sidebar.                                                  |
| New draft, scratch without project, default project, previous model                        | Partial, home folder open.ts:26, folder.ts:16, selection.ts:67       | Empty draft reuse in 32d2bf48e8. Isolated scratch and promotion need host support.                          |
| Computer, project and Space scope, change draft location                                   | Partial, local open.ts:27, new-chat.tsx:32                           | Done in 8477be8690 and 0d5652c9f3. Draft reuse and folder selection respect the target.                     |
| Rename, generated titles, regenerate and title instructions                                | First prompt only new-chat.tsx:23                                    | Local alias survives sync in 32d2bf48e8. Host metadata and regeneration remain.                             |
| Close, archive, undo, restore, discard, delete                                             | Local open bit tabs.ts:187, finder W/library/finder-entries.tsx:84   | Archive, restore and keep named/text drafts in 32d2bf48e8. Undo and delete remain.                          |
| Search title, project, machine, harness, branch, PR, message, exact phrase                 | Partial W/library/finder-entries.tsx:84                              | 32d2bf48e8 and afe18040d9 cover metadata, archives and loaded messages. PRs, phrases and full index remain. |
| Running, approval, failed, unread, mark read and notifications                             | Partial status world.ts:16, chat-view.tsx:42                         | Done locally in 32d2bf48e8 and afe18040d9. U toggles unread on inactive rows.                               |
| Harness mark, machine hint, shortcut hints, keyboard selection, resizing                   | Partial W/library/scoped-tabs.tsx:162, W/terminal/session-tabs.ts:25 | Done for installed marks in 32d2bf48e8. F2, arrows and session shortcuts follow visible groups.             |
| Pin, drag order, multi-select, groups across machines, agent-created groups                | Missing tabs.ts:5                                                    | Local pin and move in afe18040d9. Drag, multi-select and synced groups remain.                              |
| Active, working, settled, auto-settlement rules, snooze, wake, cleanup hooks, offline sync | Missing tabs.ts:5                                                    | Defer automation under ADR 0003                                                                             |
| Drop files on row, copy reference/link/ID, hover details, pop-out, return                  | Missing W/library/scoped-tabs.tsx:162                                | File handoff, links and window commands                                                                     |
| Move, missing checkout recovery, migrate, fork, handoff, import native sessions            | Partial side fork panel/side-chat-pane.tsx:50                        | Add host session lifecycle                                                                                  |
| Background send, advance to next, parallel model runs                                      | Missing new-chat.tsx:38                                              | Coordinate checkout creation with dispatch                                                                  |

## Timeline, review and workspace

| Capability                                                                                                      | Baseline and evidence                                                              | Plan / progress                                                                                               |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Stream, resume cursor, reasoning, tool progress, folded work log, notices                                       | Present live.ts:26, timeline.ts:37, turn-view.tsx:58                               | Keep                                                                                                          |
| Tool details, input/output, command rerun, file links, activity log                                             | Partial previews C/chat.ts:121                                                     | Extend structured tool results                                                                                |
| Markdown, copy, image attachments, duration, retry, reset time                                                  | Present turn-view.tsx:18, turn-view.tsx:51                                         | Keep                                                                                                          |
| Find in thread, jump, folds, older history, quote, edit and replay prompts, response audio, HTML/media previews | Partial follow thread.tsx:41, C/chat.ts:162                                        | Search and quote loaded messages, add history/branch API                                                      |
| Per-tool, turn and thread diffs, checkpoints, restore files and conversation                                    | Missing, working tree only H/tools/diff.ts:49, C/chat.ts:199                       | Turn file checkpoints and guarded revert in 2bea319ae9. Conversation rewind and historical diffs remain.      |
| Diff scope, branch/base, file tree, split/unified, collapse, hide tests, inline comments                        | Partial panel/diff-pane.tsx:49                                                     | Add scope and review controls                                                                                 |
| Branch create/switch, lock running checkouts, stage, commit, push, sync                                         | Missing C/chat-tools.ts:85                                                         | Create branch, commit staged files, push and checkout lock in aa997656a3. Staging and sync remain.            |
| Clone/init/publish, PR create/link/review/merge/watch, stacks, issues, repository pins                          | Missing panel/state.ts:5                                                           | Confirmed draft PR via signed-in GitHub CLI in aa997656a3. Other operations remain.                           |
| Root, existing or new worktree per thread, base, setup scripts, multi-repo                                      | Partial first location folder.ts:31                                                | Pick, create from base and remove clean managed worktrees in aa997656a3 and 0d5652c9f3. Setup scripts remain. |
| Queue, pause/resume, edit, remove, reorder, send now, offline, steer                                            | Missing thread.tsx:90, C/chat.ts:190                                               | Host queue, pause, edit, remove, reorder and Codex steering in d450189465. Offline adds and send now remain.  |
| Proposed plans, steps, progress, accept/revise, goals and tasks                                                 | Missing timeline.ts:37                                                             | Task progress in be177cd742. Need structured plan actions and plan-only enforcement.                          |
| Approve/deny, jump, stop, retry                                                                                 | Present approval.tsx:11, chat-view.tsx:20, thread.tsx:105                          | Keep                                                                                                          |
| Remember permission, session overrides, tool and file scopes, questions with choices/attachments                | Missing C/chat.ts:115                                                              | Add typed requests and decisions                                                                              |
| Side panel tabs, resize, dock, maximize and shortcuts                                                           | Present panel/state.ts:25, panel/state.ts:79, W/keyboard/catalog.ts:128            | Keep                                                                                                          |
| Terminal splits, files and diff                                                                                 | Present panel/terminal-pane.tsx:24, panel/files-pane.tsx:8, panel/diff-pane.tsx:49 | Scoped terminal and diff in 8477be8690 and 0d5652c9f3. Remote folders and previews in 6c297edd58.             |
| Browser, previews, local servers, device, PR, linked items, issue tabs                                          | Missing panel/state.ts:5                                                           | Removed unavailable panel options in c3b0e2d7a8. Desktop isolation and integrations remain.                   |
| Side question, context fork, return to parent, ask from selection, promote                                      | Partial panel/side-chat-pane.tsx:36, chat-view.tsx:51                              | Quote selection and expand lifecycle                                                                          |
| Subagents, lineage, delegated stop, inspector, proactive panels, thread details                                 | Missing except usage C/chat.ts:90                                                  | Expose child sessions and events                                                                              |

## Composer and preferences

| Capability                                                                                 | Baseline and evidence                                                   | Plan / progress                                                                              |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Model, effort, previous selection, harness lock, account, custom models, project defaults  | Partial composer.tsx:165, selection.ts:13                               | Expose capability-driven account/model settings                                              |
| Permission modes, sandbox, plan, fast mode, reasoning controls                             | Fixed ask composer.tsx:189                                              | Enforce in host before offering                                                              |
| Attach, paste, drop, preview/remove images                                                 | Present use-attachments.ts:23, C/chat-tools.ts:11                       | Keep                                                                                         |
| Documents, large pastes, snippets, videos, external file access                            | Missing C/chat-tools.ts:8                                               | Add typed attachment formats and consent                                                     |
| @files, /commands, $skills, side questions                                                 | Present commands.ts:33, commands.ts:66, use-composer-menu.tsx:105       | Keep                                                                                         |
| Thread, selection, terminal, URL, issue, PR and context chips                              | Partial text composer.tsx:108                                           | Insert explicit references                                                                   |
| Draft persistence, recall, stash, formatting, list continuation, code, suggestions         | Partial tabs.ts:37, new-chat.tsx:17                                     | Preserve drafts, add recall and quote                                                        |
| Voice input, read aloud, dictation settings                                                | Missing composer.tsx:127                                                | Desktop audio permissions and preferences                                                    |
| Interrupt, clear/restart session, compact, context window, usage limit resume              | Partial thread.tsx:105, turn-view.tsx:13                                | Add session control and reset-aware actions                                                  |
| Active time, token breakdown, usage filters, costs, quotas                                 | Partial usage.tsx:10                                                    | Add provider usage readers and price settings                                                |
| Send behavior, shortcuts, appearance, panel defaults, thread rules, storage, notifications | Partial W/keyboard/catalog.ts:123, panel/state.ts:25                    | Settings owner adds chat preferences                                                         |
| Tools, MCP, plugins, skills, secrets, providers per computer, logs, diagnostics, updates   | Partial command discovery commands.ts:33, W/settings/agents-page.tsx:20 | Per-computer probes and setup hints in c40fa6aedc. Provider settings and diagnostics remain. |
| Scheduled tasks, workflows, triage, linked agents, mobile alerts, guest sharing            | Missing C/chat.ts:199                                                   | Separate orchestration and sharing decisions                                                 |

## Scope of verification

Desktop follow-ups live in the selected computer’s host. They continue across renderer
disconnects. A stopped or interrupted turn pauses pending work. Browser simulation still
uses the window queue. Aliases, pins and read state remain local.

The diff panel shows the current checkout. The host snapshots tracked and non-ignored
untracked files under the chat folder using a temporary Git index. Revert covers all
captured edits during that turn, including manual edits. It preserves chat history and
requires matching branch, commit, index and working tree. Overlapping turns skip capture.
Git can eventually collect unreachable checkpoint objects. A tool preview still needs
complete input within 4,096 characters.

## Drivers

H/drivers/index.ts and H/provider/probe.ts register and check agents on the target
computer. Missing or unverified drivers offer setup guidance. Claude Code and Codex
use built-in catalogs. Antigravity requires a separate ACP login. The remaining
adapters require a trusted local MATRIX_CHAT_PROFILES entry with a tested CLI version,
passive status arguments and model list. A registry entry also pins a local binary and
arguments. Registry metadata never supplies executable commands.
The shared icon library still needs marks for Cursor, Kiro, Fx, Muse and registry agents.
Chat uses letter tiles where marks are missing.

| Provider                                  | Baseline and evidence                    | Plan / progress                                                                                     |
| ----------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Claude Code                               | Partial H/adapters/ClaudeAdapterV2.ts:36 | Per-computer check in c40fa6aedc. Accounts, presets, compact and usage remain.                      |
| Codex                                     | Partial H/adapters/CodexAdapterV2.ts:183 | Per-computer check in c40fa6aedc and live steering in d450189465. Profiles and service tier remain. |
| Cursor                                    | Missing H/main.ts:13                     | Host registration in c40fa6aedc. Profile required. CLI unavailable for live validation.             |
| OpenCode                                  | Icon only U/harness-icon.tsx:17          | Host registration in c40fa6aedc. Profile required. CLI unavailable for live validation.             |
| Pi                                        | Icon only U/harness-icon.tsx:18          | Text RPC registered in c40fa6aedc. Profile required. CLI unavailable for live validation.           |
| Kiro                                      | Missing C/chat.ts:18                     | CLI v3 ACP registered in c40fa6aedc. Profile required. CLI unavailable for live validation.         |
| Antigravity                               | Icon only U/harness-icon.tsx:19          | Registered in c40fa6aedc. Live ACP initialization succeeded. Login required before the first turn.  |
| Fx                                        | Missing C/chat.ts:18                     | ACP registered in c40fa6aedc. Profile required. CLI unavailable for live validation.                |
| Muse Code                                 | Missing C/chat.ts:18                     | Text adapter registered in c40fa6aedc. Profile required. CLI unavailable for live validation.       |
| ACP registry including third-party agents | Missing H/main.ts:13                     | Profile-based registration in c40fa6aedc. No configured third-party agent. Installer remains.       |
| Hermes and Gemini                         | Fallback initials U/harness-icon.tsx:22  | Separate local catalog targets outside the built-in set                                             |
