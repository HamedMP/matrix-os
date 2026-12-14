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

| Capability                                                                                 | Baseline and evidence                                                | Plan / progress                                                                     |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Project folders, collapse, counts, new in folder                                           | Partial, mixed scoped tabs W/library/scoped-tabs.tsx:70              | Switch sidebar on chat routes, group and launch                                     |
| New draft, scratch without project, default project, previous model                        | Partial, home folder open.ts:26, folder.ts:16, selection.ts:67       | Reuse empty drafts, support isolated scratch and promotion via host                 |
| Computer, project and Space scope, change draft location                                   | Partial, local open.ts:27, new-chat.tsx:32                           | Preserve location, coordinate remote routes                                         |
| Rename, generated titles, regenerate and title instructions                                | First prompt only new-chat.tsx:23                                    | Inline alias, later metadata RPC and generator                                      |
| Close, archive, undo, restore, discard, delete                                             | Local open bit tabs.ts:188, finder W/library/finder-entries.tsx:84   | Restore via search, retain drafts with text, confirm deletion when host supports it |
| Search title, project, machine, harness, branch, PR, message, exact phrase                 | Partial W/library/finder-entries.tsx:84                              | Filter including archives, index message contents in core                           |
| Running, approval, failed, unread, mark read and notifications                             | Partial status world.ts:16, chat-view.tsx:42                         | Track seen updates independently of sync                                            |
| Harness mark, machine hint, shortcut hints, keyboard selection, resizing                   | Partial W/library/scoped-tabs.tsx:162, W/terminal/session-tabs.ts:25 | Publish visible order, arrows and inline keys                                       |
| Pin, drag order, multi-select, groups across machines, agent-created groups                | Missing tabs.ts:5                                                    | Shared ordering and membership in core                                              |
| Active, working, settled, auto-settlement rules, snooze, wake, cleanup hooks, offline sync | Missing tabs.ts:5                                                    | Defer automation under ADR 0003                                                     |
| Drop files on row, copy reference/link/ID, hover details, pop-out, return                  | Missing W/library/scoped-tabs.tsx:162                                | File handoff, links and window commands                                             |
| Move, missing checkout recovery, migrate, fork, handoff, import native sessions            | Partial side fork panel/side-chat-pane.tsx:50                        | Add host session lifecycle                                                          |
| Background send, advance to next, parallel model runs                                      | Missing new-chat.tsx:38                                              | Coordinate checkout creation with dispatch                                          |

## Timeline, review and workspace

| Capability                                                                                                      | Baseline and evidence                                                              | Plan / progress                                                     |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Stream, resume cursor, reasoning, tool progress, folded work log, notices                                       | Present live.ts:26, timeline.ts:37, turn-view.tsx:58                               | Keep                                                                |
| Tool details, input/output, command rerun, file links, activity log                                             | Partial previews C/chat.ts:121                                                     | Extend structured tool results                                      |
| Markdown, copy, image attachments, duration, retry, reset time                                                  | Present turn-view.tsx:18, turn-view.tsx:51                                         | Keep                                                                |
| Find in thread, jump, folds, older history, quote, edit and replay prompts, response audio, HTML/media previews | Partial follow thread.tsx:41, C/chat.ts:162                                        | Search and quote loaded messages, add history/branch API            |
| Per-tool, turn and thread diffs, checkpoints, restore files and conversation                                    | Missing, working tree only H/tools/diff.ts:49, C/chat.ts:199                       | Compare observed changes, require host snapshots and guarded revert |
| Diff scope, branch/base, file tree, split/unified, collapse, hide tests, inline comments                        | Partial panel/diff-pane.tsx:49                                                     | Add scope and review controls                                       |
| Branch create/switch, lock running checkouts, stage, commit, push, sync                                         | Missing C/chat-tools.ts:85                                                         | Reviewable commands until typed Git operations                      |
| Clone/init/publish, PR create/link/review/merge/watch, stacks, issues, repository pins                          | Missing panel/state.ts:5                                                           | Source-control integration and explicit confirmations               |
| Root, existing or new worktree per thread, base, setup scripts, multi-repo                                      | Partial first location folder.ts:31                                                | Choose registered checkout, host must create and clean up           |
| Queue, pause/resume, edit, remove, reorder, send now, offline, steer                                            | Missing thread.tsx:90, C/chat.ts:190                                               | Serialize follow-ups, separate native steering                      |
| Proposed plans, steps, progress, accept/revise, goals and tasks                                                 | Missing timeline.ts:37                                                             | Render structured plans, require provider enforcement for plan-only |
| Approve/deny, jump, stop, retry                                                                                 | Present approval.tsx:11, chat-view.tsx:20, thread.tsx:105                          | Keep                                                                |
| Remember permission, session overrides, tool and file scopes, questions with choices/attachments                | Missing C/chat.ts:115                                                              | Add typed requests and decisions                                    |
| Side panel tabs, resize, dock, maximize and shortcuts                                                           | Present panel/state.ts:25, panel/state.ts:79, W/keyboard/catalog.ts:128            | Keep                                                                |
| Terminal splits, files and diff                                                                                 | Present panel/terminal-pane.tsx:24, panel/files-pane.tsx:8, panel/diff-pane.tsx:49 | Keep folder aligned                                                 |
| Browser, previews, local servers, device, PR, linked items, issue tabs                                          | Missing panel/state.ts:5                                                           | Desktop surfaces with isolated permissions                          |
| Side question, context fork, return to parent, ask from selection, promote                                      | Partial panel/side-chat-pane.tsx:36, chat-view.tsx:51                              | Quote selection and expand lifecycle                                |
| Subagents, lineage, delegated stop, inspector, proactive panels, thread details                                 | Missing except usage C/chat.ts:90                                                  | Expose child sessions and events                                    |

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

## Drivers

H/main.ts:13 registers exactly two adapters. C/chat.ts:18 limits harness IDs.
U/harness-icon.tsx:14 supplies five marks. Each additional provider needs registration,
binary and account discovery, model/effort and command catalogs, permission policy,
capability checks, stream/resume/interrupt tests and its own mark before exposure.

| Provider                                  | Baseline and evidence                    | Plan / progress                                                                                                              |
| ----------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Claude Code                               | Partial H/adapters/ClaudeAdapterV2.ts:36 | Accounts, presets, compact, usage, tasks, browser, routers                                                                   |
| Codex                                     | Partial H/adapters/CodexAdapterV2.ts:183 | Profiles, accounts, service tier, usage, browser                                                                             |
| Cursor                                    | Missing H/main.ts:13                     | Local executable, models, sign-in and usage                                                                                  |
| OpenCode                                  | Icon only U/harness-icon.tsx:17          | Local or external server, catalog refresh, compact                                                                           |
| Pi                                        | Icon only U/harness-icon.tsx:18          | RPC, extensions, model provider, permission gates                                                                            |
| Kiro                                      | Missing C/chat.ts:18                     | ACP, agent profiles, model switching, compact                                                                                |
| Antigravity                               | Icon only U/harness-icon.tsx:19          | ACP, accounts, planning, goals and quotas                                                                                    |
| Fx                                        | Missing C/chat.ts:18                     | Backends, tools, steering and child agents                                                                                   |
| Muse Code                                 | Missing C/chat.ts:18                     | Models, permissions, usage                                                                                                   |
| ACP registry including third-party agents | Missing H/main.ts:13                     | Registry metadata, installation approval, login, native sessions, permission callbacks, terminal and checkpoint capabilities |
| Hermes and Gemini                         | Fallback initials U/harness-icon.tsx:22  | Separate local catalog targets outside the built-in set                                                                      |
