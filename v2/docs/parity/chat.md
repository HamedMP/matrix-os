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
| Computer, project and Space scope, change draft location                                   | Partial, local open.ts:27, new-chat.tsx:32                           | Scope picker in 32d2bf48e8. Remote launch requires computer routing.                                        |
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

| Capability                                                                                                      | Baseline and evidence                                                              | Plan / progress                                                                                              |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Stream, resume cursor, reasoning, tool progress, folded work log, notices                                       | Present live.ts:26, timeline.ts:37, turn-view.tsx:58                               | Keep                                                                                                         |
| Tool details, input/output, command rerun, file links, activity log                                             | Partial previews C/chat.ts:121                                                     | Extend structured tool results                                                                               |
| Markdown, copy, image attachments, duration, retry, reset time                                                  | Present turn-view.tsx:18, turn-view.tsx:51                                         | Keep                                                                                                         |
| Find in thread, jump, folds, older history, quote, edit and replay prompts, response audio, HTML/media previews | Partial follow thread.tsx:41, C/chat.ts:162                                        | Search and quote loaded messages, add history/branch API                                                     |
| Per-tool, turn and thread diffs, checkpoints, restore files and conversation                                    | Missing, working tree only H/tools/diff.ts:49, C/chat.ts:199                       | Edit previews in be177cd742. Need authoritative host checkpoints and guarded revert.                         |
| Diff scope, branch/base, file tree, split/unified, collapse, hide tests, inline comments                        | Partial panel/diff-pane.tsx:49                                                     | Add scope and review controls                                                                                |
| Branch create/switch, lock running checkouts, stage, commit, push, sync                                         | Missing C/chat-tools.ts:85                                                         | Copy commands for a new branch and staged commit in c3b0e2d7a8. Git writes need a typed port.                |
| Clone/init/publish, PR create/link/review/merge/watch, stacks, issues, repository pins                          | Missing panel/state.ts:5                                                           | Draft PR command in c3b0e2d7a8. Source-control provider integration remains.                                 |
| Root, existing or new worktree per thread, base, setup scripts, multi-repo                                      | Partial first location folder.ts:31                                                | Choose existing Git folder in 950e5248e8. Worktree command in c3b0e2d7a8. Need managed creation and cleanup. |
| Queue, pause/resume, edit, remove, reorder, send now, offline, steer                                            | Missing thread.tsx:90, C/chat.ts:190                                               | Main chat queue, edit, confirm removal, pause and retry in ad4879b005. Host queue, reorder and steer remain. |
| Proposed plans, steps, progress, accept/revise, goals and tasks                                                 | Missing timeline.ts:37                                                             | Task progress in be177cd742. Need structured plan actions and plan-only enforcement.                         |
| Approve/deny, jump, stop, retry                                                                                 | Present approval.tsx:11, chat-view.tsx:20, thread.tsx:105                          | Keep                                                                                                         |
| Remember permission, session overrides, tool and file scopes, questions with choices/attachments                | Missing C/chat.ts:115                                                              | Add typed requests and decisions                                                                             |
| Side panel tabs, resize, dock, maximize and shortcuts                                                           | Present panel/state.ts:25, panel/state.ts:79, W/keyboard/catalog.ts:128            | Keep                                                                                                         |
| Terminal splits, files and diff                                                                                 | Present panel/terminal-pane.tsx:24, panel/files-pane.tsx:8, panel/diff-pane.tsx:49 | Keep folder aligned                                                                                          |
| Browser, previews, local servers, device, PR, linked items, issue tabs                                          | Missing panel/state.ts:5                                                           | Removed unavailable panel options in c3b0e2d7a8. Desktop isolation and integrations remain.                  |
| Side question, context fork, return to parent, ask from selection, promote                                      | Partial panel/side-chat-pane.tsx:36, chat-view.tsx:51                              | Quote selection and expand lifecycle                                                                         |
| Subagents, lineage, delegated stop, inspector, proactive panels, thread details                                 | Missing except usage C/chat.ts:90                                                  | Expose child sessions and events                                                                             |

## Composer and preferences

| Capability                                                                                 | Baseline and evidence                                                   | Plan / progress                                 |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ----------------------------------------------- |
| Model, effort, previous selection, harness lock, account, custom models, project defaults  | Partial composer.tsx:165, selection.ts:13                               | Expose capability-driven account/model settings |
| Permission modes, sandbox, plan, fast mode, reasoning controls                             | Fixed ask composer.tsx:189                                              | Enforce in host before offering                 |
| Attach, paste, drop, preview/remove images                                                 | Present use-attachments.ts:23, C/chat-tools.ts:11                       | Keep                                            |
| Documents, large pastes, snippets, videos, external file access                            | Missing C/chat-tools.ts:8                                               | Add typed attachment formats and consent        |
| @files, /commands, $skills, side questions                                                 | Present commands.ts:33, commands.ts:66, use-composer-menu.tsx:105       | Keep                                            |
| Thread, selection, terminal, URL, issue, PR and context chips                              | Partial text composer.tsx:108                                           | Insert explicit references                      |
| Draft persistence, recall, stash, formatting, list continuation, code, suggestions         | Partial tabs.ts:37, new-chat.tsx:17                                     | Preserve drafts, add recall and quote           |
| Voice input, read aloud, dictation settings                                                | Missing composer.tsx:127                                                | Desktop audio permissions and preferences       |
| Interrupt, clear/restart session, compact, context window, usage limit resume              | Partial thread.tsx:105, turn-view.tsx:13                                | Add session control and reset-aware actions     |
| Active time, token breakdown, usage filters, costs, quotas                                 | Partial usage.tsx:10                                                    | Add provider usage readers and price settings   |
| Send behavior, shortcuts, appearance, panel defaults, thread rules, storage, notifications | Partial W/keyboard/catalog.ts:123, panel/state.ts:25                    | Settings owner adds chat preferences            |
| Tools, MCP, plugins, skills, secrets, providers per computer, logs, diagnostics, updates   | Partial command discovery commands.ts:33, W/settings/agents-page.tsx:20 | Provider configuration and health by computer   |
| Scheduled tasks, workflows, triage, linked agents, mobile alerts, guest sharing            | Missing C/chat.ts:199                                                   | Separate orchestration and sharing decisions    |

## Scope of verification

The UI uses the existing chat port. The queue lives in the current window and restores paused
after a reload. Archived conversations remain available in the global finder. Archived draft
text is available in chat search. Aliases, pins and read state are local.
A tool preview is limited to complete input records within the host’s 4,096-character preview.
Shell writes, truncated edits and full-file overwrites need host snapshots for reliable review.
The diff pane still reads the current working tree. Git commands are copied for review and manual execution.

## Drivers

H/main.ts:13 registers exactly two adapters. C/chat.ts:18 limits harness IDs.
U/harness-icon.tsx:14 supplies five marks. Each additional provider needs registration,
binary and account discovery, model/effort and command catalogs, permission policy,
capability checks, stream/resume/interrupt tests and its own mark before exposure.
The new modules in H/drivers have fixture coverage only. They are unregistered and
must stay out of the picker until the host and contract owners complete those steps.
Registry metadata is read-only. Only a trusted local configuration can supply executable arguments.

| Provider                                  | Baseline and evidence                    | Plan / progress                                                                                           |
| ----------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Claude Code                               | Partial H/adapters/ClaudeAdapterV2.ts:36 | Accounts, presets, compact, usage, tasks, browser, routers                                                |
| Codex                                     | Partial H/adapters/CodexAdapterV2.ts:183 | Profiles, accounts, service tier, usage, browser                                                          |
| Cursor                                    | Missing H/main.ts:13                     | Local ACP adapter 424874b27d. SDK integration and usage remain.                                           |
| OpenCode                                  | Icon only U/harness-icon.tsx:17          | Local ACP adapter 424874b27d. External server and catalog refresh remain.                                 |
| Pi                                        | Icon only U/harness-icon.tsx:18          | Text RPC in 424874b27d. Tools and extensions disabled until supervised.                                   |
| Kiro                                      | Missing C/chat.ts:18                     | CLI v3 ACP adapter in 424874b27d. Agent profiles and compact remain.                                      |
| Antigravity                               | Icon only U/harness-icon.tsx:19          | Local ACP adapter in 424874b27d. Login, goals and quotas remain.                                          |
| Fx                                        | Missing C/chat.ts:18                     | ACP adapter in 424874b27d. Backends and child sessions remain.                                            |
| Muse Code                                 | Missing C/chat.ts:18                     | Read-only text adapter in 424874b27d. Interactive tool support and usage remain.                          |
| ACP registry including third-party agents | Missing H/main.ts:13                     | Metadata and trusted local adapter in 424874b27d. Install, login, terminal and checkpoint support remain. |
| Hermes and Gemini                         | Fallback initials U/harness-icon.tsx:22  | Separate local catalog targets outside the built-in set                                                   |
