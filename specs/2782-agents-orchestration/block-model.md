# 2782 addendum: Agent pages and the block model (Studio v2, WS-4)

Status: Draft · Owner: Hamed · Tickets: [ENG-760](https://linear.app/matrix-os/issue/ENG-760) (WS-4), ENG-756 · Sibling of [`mission-control.md`](mission-control.md) · Design: Figma `USFVlYYFZ3WKJBAzFZSceC`, section **85 · Swarm mission control** (frames 85.14–85.18) and band **82 · Mobile · M17** (M17.6–M17.8).

Hamed's decision (2026-12-08): agents use a Notion-style block model. It is designed and specified now, and WS-4 builds it in v1, as its next layers after the Codex review fixes.

## Goal

Every agent is a page, rendered by **one recursive view**: the main agent, a subagent, a Codex or Antigravity delegate, a Rabbit run and a race entry alike. Opening any child gives the same chat, terminal, files, approvals and controls as the main agent, with breadcrumbs back up. Results can be mentioned, passed to other agents, live-embedded and backlinked, using the same mention and backlink pattern as Brain.

**Done when:**
- every acceptance journey passes on its surfaces;
- the same agent renders identically whichever harness produced it;
- a mention never passes more than the cap, or anything outside the owner's scope.

## Model

- **BM-1 Page.** One page per agent node (2782 `agent_nodes`, keyed by `lineage_id` so a Move keeps the page; see mission-control MC-4).
  - **Views:** Page (blocks) · Terminal · Files · Changes; the same views at every depth.
  - **Toolbar:** breadcrumbs (`Agents/Breadcrumbs`): program › parent chain › this agent. Chains deeper than 3 collapse the middle into `…` with a menu.
  - **Controls:** Move…, Stop, and the SES-1 menu.
  - **Side panel:** children, results on this page, embeds, backlinks.
  - **Composer:** at the bottom, with @ mentions.
- **BM-2 Blocks.** A page body is an ordered list of typed blocks. Every block has a stable id (`b-` plus a short hash, unique per owner). The kinds:
  - `message` (user, agent, or `◆ From <agent>` envelope);
  - `tool_call`;
  - `terminal_snapshot` (≤ 200 lines, ANSI stripped);
  - `child_agent` (a live card: `Studio/Terminal card`, the 80.3 child card, like a Notion sub-page);
  - `result`;
  - `approval` (`Studio/Approval`; it still bubbles to the parent and Needs you, per APR/SPN-8);
  - `note`;
  - `embed`;
  - `marker` (returned to parent, moved harness, stalled, resumed).

  Blocks are rendered with existing components: `Studio/Message *`, `Studio/Tool call`, `Studio/Diff card`, `Studio/Approval`, `Studio/Terminal card`.
- **BM-3 Result blocks** (`Agents/Result block`, Kind = summary, pr, test-run, file, decision, diff). A result is what an agent hands back. It comes from:
  - `matrix agents report --result/--handoff` (mission-control MC-3);
  - a PR opened by the agent;
  - a test run (RAC-4 parsers);
  - a decision gate answer (ORC-3);
  - a file the agent marks as a result.

  Results are addressable as `@agent/result` (the latest) or `@agent/result/<blockId>`.
- **BM-4 Mentions.** Typing `@` in any composer opens one picker. The composers are: agent page, Chat (WS-5), the overlay (WS-14), a Brain note. The picker is built from `Shared/Mention row`, the same pattern as the 5.11 Canvas @ menu and Brain's link autocomplete. It lists results first when the query names an agent, then agents, Brain notes and files, all **owner scope only**.
  - Choosing an item inserts a `Shared/Mention chip` and an `agent_refs` row (`kind = mention`).
  - The receiving agent gets the referenced content inlined into its next message, bounded at **8 KB per mention and 24 KB per message**. Larger content goes as a reference the agent reads with `matrix read <ref>`, bounded by the same owner check.
  - Brain `[[links]]` render with `Kind = note`.
- **BM-5 Live embeds** (`Agents/Live embed`, synced-block style). An embed renders another page's block in place:
  - live while the source is reachable (it updates through the stream);
  - **stale** with last-seen time when the source's computer is unreachable;
  - **copy** when the source is archived or deleted. The embed then shows the frozen copy taken when it was created or last refreshed, at most 8 KB, marked "source archived".

  Open source goes to the source page.
- **BM-6 Backlinks.** Every page and result lists who mentions or embeds it (`Shared/Backlink card`, Brain A1's pattern), including Brain notes. Brain's backlinks pane lists agent pages that mention a note, using the same card.
- **BM-7 Harness normalization.** Harness events are normalized into the same block shapes by per-harness adapters in WS-4's bridge layer. The sources are Claude/Codex/OpenCode hooks, the Codex app-server, Pi/Hermes/Antigravity output and Rabbit runs. A harness without structured events yields `terminal_snapshot` and `marker` blocks only; it never invents tool calls from output (2735 §4.3).

## Data (gateway owner Postgres, Kysely; additive versions in WS-4's ledger, numbers reserved by the coordinator)

`agent_events` stays the source of truth. Blocks are a **projection**, rebuilt from events when needed.

| Table | Key columns |
|---|---|
| `agent_blocks` | `id text (b-…), owner_id, node_lineage_id, node_id, parent_block_id null, kind, position numeric (fractional index), content jsonb ≤ 16 KiB, source_event_seq bigint, revision, created_at, updated_at, archived_at`; UNIQUE `(owner_id, id)`; idx `(owner_id, node_lineage_id, position)` |
| `agent_refs` | `id, owner_id, from_block_id, to_lineage_id null, to_block_id null, kind (mention/embed), snapshot jsonb ≤ 8 KiB null (embeds only), snapshot_at, created_at, deleted_at`; CHECK exactly one target; idx `(owner_id, to_lineage_id)`, `(owner_id, to_block_id)` for backlinks |
| `agent_projection_cursor` | `owner_id, last_seq` (the projector's high-water mark) |

- **Projection.** A projector in WS-4 services reads `agent_events` with `seq > last_seq` in order and upserts blocks with `INSERT … ON CONFLICT (owner_id, id) DO UPDATE … WHERE revision < :new`. It advances the cursor in the same transaction. Event payloads carry the block id, so a replay is idempotent. A full rebuild truncates one owner's projection and replays (operator command; also run on version upgrade if a block shape changes).
- **Writes.** Notes and embeds created by the owner are events first (`block.note.created`, `ref.created`), then projected, so one writer exists. Mentions are written with the message event that contains them.
- **Retention.** Blocks follow the agent's lifetime: archived with the node, and deleted with it after the 2782 delete undo. `terminal_snapshot` content is capped at 200 lines; only the last 50 snapshots are kept per node.

## Contracts

- Zod in `@matrix-os/contracts/agents-orchestration/blocks.ts`: `AgentBlockSchema` (a discriminated union on `kind`), `AgentRefSchema`, `MentionTargetSchema`.
- Operations, registered through WS-2:
  - `agents.pages.get({ lineageId, cursor? })` (blocks, paged, ≤ 200 per page);
  - `agents.pages.breadcrumbs`;
  - `agents.blocks.get`;
  - `agents.notes.add`;
  - `agents.refs.{search, create, delete}` (search feeds the picker; Brain's picker calls the same search with `kinds`);
  - `agents.backlinks.list({ lineageId | blockId })`;
  - `agents.embeds.refresh`.
- REST: `GET /api/agents/pages/:lineageId`, `GET /api/agents/blocks/:blockId`, `POST /api/agents/pages/:lineageId/notes`, `GET /api/agents/refs/search?q=&kinds=`, `POST /api/agents/refs`, `DELETE /api/agents/refs/:id`, `GET /api/agents/backlinks`.
- Stream: `block.upserted`, `block.archived`, `ref.created`, `ref.deleted`, on `/ws/agents/stream`.
- UI (`@matrix-os/ui/agents`):
  - `AgentPage`, a recursive component: it renders itself for a child when entered;
  - `BlockList`, `ResultBlock`, `LiveEmbed`, `Breadcrumbs`;
  - shared with Brain from `packages/ui/src/mentions`: `MentionPicker`, `MentionChip`, `BacklinkCard`. Brain (2785 P-3/P-4) moves its link autocomplete and backlinks pane onto these.

## Security

- **Owner scope only.** Refs, search, backlinks and embeds resolve only inside the requesting owner's runtime. A ref to another owner's id returns `not_found`. Team sharing (WS-11) is out of v1.
- **Embeds respect the target's permissions.** An embed is rendered for a viewer only if that viewer can read the source page. In v1 that is the owner. Read-only share links (SES-1 Share, WS-11) render embeds as "Not shared" unless the source is shared too. Snapshots are taken with the creator's rights and shown only where the viewer has rights to the source.
- **Mentions passed to agents** are untrusted data. They are inlined inside a bounded, clearly delimited `<matrix ref="…">` block with `sanitizeTag`, and they never carry actions. Sizes: 8 KB per mention, 24 KB per message, 20 mentions per message. A secret-redaction pass (WS-15's redactor) runs on inlined content.
- **Principals.**
  - Pages and refs are read by the owner, `agents.read` scoped tokens, and the local terminal token **for the caller's own tree** (its ancestors, descendants and siblings in the same space).
  - Notes and refs are created by the owner, or by an agent for its own page.
  - Delete is owner-only.
  - All mutating routes use `bodyLimit` (8 KiB for notes and refs) and validate params at the route boundary (block id regex, lineage uuid, `q` ≤ 100 chars, `kinds` enum).
- **Rendering.** Block content renders as text and markdown subset only; no HTML from agents. Terminal snapshots are ANSI-stripped.

## Failure modes

| Failure | Behavior |
|---|---|
| Target deleted or archived | mention chip shows "archived" and opens the last copy; embed shows the frozen copy (BM-5); backlinks drop deleted sources |
| Target's computer unreachable | embed stale with last-seen; mention passes the last snapshot with "as of <time>" |
| Mentioned content over the cap | passed as a reference only, with "too large to inline · read with matrix read" |
| Projector behind or crashed | page shows events-derived blocks up to the cursor and "Catching up"; the projector resumes from `last_seq`; idempotent upserts |
| Event schema unknown to an older bundle | block rendered as `marker` "Unsupported block" (never dropped); full rebuild after upgrade |
| Ref cycle (A embeds B embeds A) | embeds render one level deep; a nested embed shows as a link |
| Moved agent (lineage) | page and refs follow `lineage_id`; old node id resolves to the lineage |

## Resource management

- Blocks: ≤ 5,000 per page (older blocks are paged, never loaded at once); content ≤ 16 KiB per block; snapshots ≤ 200 lines.
- Refs: ≤ 20 per message, ≤ 2,000 embeds per owner; embed snapshots ≤ 8 KiB.
- Client: the page store keeps ≤ 500 rendered blocks per open page (virtualized); the embed subscription map is bounded by the visible embeds and dropped on unmount.
- Projector: batches of ≤ 500 events per transaction; per-owner advisory lock so only one projector runs.

## Performance budgets

| Budget | Test |
|---|---|
| Open a child page from a card or breadcrumb: first paint from cache < 100 ms | `tests/e2e/agents/agent-page.spec.ts` |
| Page with 5,000 blocks scrolls at 60 fps (virtualized) | `tests/perf/agents/block-list.perf.test.tsx` |
| Mention search p95 < 50 ms on 10k blocks | `tests/perf/agents/ref-search.perf.test.ts` |
| Event → block upsert → stream p95 < 150 ms | `tests/perf/agents/projector.perf.test.ts` |

## Acceptance

| Journey | Web Desktop | Web Canvas | Electron Desktop | Web Mobile | Native Mobile |
|---|---|---|---|---|---|
| BJ-A Enter a subagent from a child card and from the tree; breadcrumbs back up; same views and controls (85.14, 85.15) | e2e `agent-page` | e2e (`__agents__` in CanvasWindow) | Electron lane | M17.6 | M17.6 (device) |
| BJ-B Same page shape for Claude, Codex (structured) and Pi (unstructured: snapshots + markers only) via the fake harness | e2e `agent-page-harnesses` | — (same renderer) | Electron lane | — | — |
| BJ-C `@ws9-d1-broker/result` in a composer; receiving agent gets ≤ 8 KB; over-cap passes a reference (85.16) | e2e `mentions` | e2e | Electron lane | M17.7 | M17.7 |
| BJ-D Live embed updates when the source changes; stale when its computer is down; copy after archive (85.17) | e2e `live-embed` | e2e | Electron lane | read-only | read-only |
| BJ-E Backlinks list agent and Brain mentions; Brain's pane lists the agent page (85.17, A1) | e2e `backlinks` with Brain | e2e | Electron lane | list | list |
| BJ-F Owner scope: a ref to another owner's id and a scoped token without `agents.read` get `not_found`/403 | integration `refs-scope` | — | — | — | — |
| BJ-G Projector crash mid-batch and replay produce identical blocks | integration `projector-replay` (fast-check) | — | — | — | — |

Every lane fails on zero collected tests. Dark mode: 85.18, M17.8.

## Workstream split

| WS | Builds |
|---|---|
| **WS-4** (ENG-760) | New stack `ws4-blocks`, after the Codex review fixes and before mission-control's M layers (Hamed: next layers): **K1** `feat(agents): agent blocks projected from events` (tables, projector, harness adapters, `agents.pages/blocks` ops); **K2** `feat(agents): recursive agent page with breadcrumbs and result blocks` (`AgentPage`, `BlockList`, `ResultBlock`, `Breadcrumbs`, child-agent and approval blocks); **K3** `feat(agents): mentions, live embeds and backlinks` (refs, search, inlining with caps, `LiveEmbed`, backlinks, shared `packages/ui/src/mentions`). Backend to Codex/Antigravity via `delegate.sh`; UI by WS-4. |
| **Brain (WS-10, 2785)** | Move link autocomplete and the backlinks pane onto `MentionPicker` / `BacklinkCard`; list agent pages in backlinks; render `[[note]]` chips with `Kind = note`. |
| **WS-5** | @ mentions of agents and results in the Chat composer through `agents.refs.search` and `MentionPicker`. |
| **WS-17** | M17.6–M17.8: agent page on phones (M/Nav bar back = parent, M/Child card, result blocks), mention picker. |
| **WS-14** | Overlay composer uses the same picker. |

## Figma frames

| Frame | Node | Builds |
|---|---|---|
| 85.14 Agent page · coordinator as ordered blocks | `3337:220855` | BM-1, BM-2, BM-3 |
| 85.15 Entering a subagent · same view, breadcrumbs | `3337:221715` | BM-1, BM-6 |
| 85.16 @-mention picker | `3338:222216` | BM-4 |
| 85.17 Live embed · backlinks | `3338:223060` | BM-5, BM-6 |
| 85.18 Agent page · dark | `3338:223877` | — |
| M17.6 Agent page on a phone | `3339:224371` | BM-1 |
| M17.7 Mention picker on a phone | `3339:224539` | BM-4 |
| M17.8 Agent page on a phone · dark | `3339:224708` | — |

Components (on board 85.0): `Agents/Result block` `3335:220832`, `Agents/Live embed` `3335:220931`, `Agents/Breadcrumbs` `3335:220933`, `Shared/Mention chip` `3335:220972`, `Shared/Mention row` `3335:220988`, `Shared/Backlink card` `3335:220990`. Child-agent blocks reuse `Studio/Terminal card` (80.3); messages, tool calls, diffs and approvals reuse the Studio chat components. The shared mention and backlink components were built from the 5.11 @ menu and the A1 backlinks pane; those frames themselves are untouched.

## Open questions

1. Mention caps (8 KB per mention, 24 KB per message): fine for v1?
2. Should Brain adopt the shared picker in v1, or only after WS-4 K3 lands? The default is after K3.
