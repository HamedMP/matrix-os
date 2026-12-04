# Chat-defined Slack summary rules implementation plan

> For agentic workers: use the existing Trellis implement/check workflow. Implement directly in the persistent Slack worktree; the main session owns commits and rollout decisions.

**Goal:** A user configures durable Slack summary behavior by talking to their bot in a private Matrix Chat. Ordinary messages and owner mentions are selectable triggers. Reports remain private Matrix text.

**Architecture:** The platform authenticates enrolled Slack source provenance; owner Postgres stores executable, revisioned user rules. Native Chat tools manage those rules. The existing signed intake, durable summary jobs, canonical queue and zero-tool/one-inference executor perform the work. No second router or timer scheduler.

**Tech stack:** Existing TypeScript/Zod4, Hono, Kysely/Postgres, Vitest and native bot tools. No dependencies or alternative databases.

**Spec:** Existing 540 Slack spec, active Trellis prd/design/implement and research/chat-defined-slack-summary-rules-2026-11-20.md. The user approved implementation after the stated Chat-create/persist/execute/lifecycle plan.

## Global constraints

- Modify only the isolated matrix-os-slack-integration worktree; preserve unrelated primary work.
- Source access remains the existing explicitly enrolled channel/thread; no chat instruction can grant another source, org, user or runtime.
- Rules, receipts, job insertion and lifecycle fences use owner Postgres and transactions/CAS. No prompt-only or generic memory-only execution policy.
- Manual rule tools are owner/private-Chat/interactive only; automatic summaries retain no tools or generic memory, one inference, ephemeral context, private output and existing aggregate25/day,100pending/concurrency1 bounds.
- No runtime rule activation, Slack calls/messages, paid model calls, environment changes, merge, push or deployment during local implementation. Pushing this branch auto-builds/deploys Preview; leave commits local for main coordination.
- Agent prompts, responses, demo artifacts, PR content and documentation are English. Bilingual synthetic unit inputs may verify Chinese owner instructions with English output. Main user conversation remains Chinese.
- Missing critical cadence/focus fields are clarified in Chat; no silent global every-message activation. Keep current source grants and native manual-read compatibility.

## Bounded first slice decisions

- Deterministic source triggers: new_message and owner_mention. Natural-language report focus and requested output language are bounded fields; do not add an always-running semantic evaluator.
- Support explicit immediate delivery and a bounded per-thread coalescing window. Cadence must be supplied/acknowledged; preserve all contributing source refs and a stable persisted batch identity. Calendar digests/cron and cross-thread semantic grouping remain later work.
- Ordinary human messages may include the owner; owner_mention remains a genuine mention by another human. App/bot/subtype/external sources cannot create a self-trigger loop. Reads remain within the enrolled source.
- Prefer direct durable creation/update from a clear explicit owner standing request, with server-derived canonical owner-message provenance. Reuse existing imported-content/confirmation barriers when needed; do not invent blanket external approval or allow an agent claim/Slack body to authorize standing work. One-shot summary instructions must not silently create standing rules.
- Use list/get/create/update/pause/resume/delete with strict schemas, source-bound identity and CAS revisions. Return a persisted receipt describing source, trigger, cadence, focus, language, state, revision and private destination. Acknowledgement must reflect committed state.
- Keep a small rule cap and prevent duplicate overlapping delivery for the same bot/source policy. The implementer may use one current policy per bot/enrollment with historical revisions as the smallest coherent first slice; make this limit explicit in receipts/docs rather than silently emitting multiple summaries.
- Updates invalidate old-revision pending work. Pause/delete revoke late read/inference/publication; resume advances enabledAfter with no historical catch-up. Deleted means inactive audited tombstone; past owner summaries remain.
- Do not auto-import the environment rule as user-created. Once an explicit owner policy controls an enrollment, legacy fallback must not reactivate a paused/deleted policy or double-dispatch. Preserve strict legacy compatibility for unenrolled migrations.
- Native rule authority is a process-private authenticated owner HTTP input stamp, persisted atomically on the original canonical Turn or queued input. JWT/platform-verified personal-owner requests qualify; internal Slack submissions, configured-container/dev-default principals, imported content and automatic runs do not. Retries inherit the original Turn rather than manufacturing authority. Mutation idempotency uses the original owner message, so replay after a later pause/delete cannot reactivate a rule.
- Preserve rolling compatibility with the installed strict owner bridge: keep the old JSON body and its signature unchanged. Carry the bounded enrolled-source extension in a separately runtime-signed header binding exact body, path and timestamp. New owners reject inline wire `source` and malformed/tampered extension pairs; old owners ignore the extension and retain existing passive/legacy behavior. The platform source proof still binds the current enrollment incarnation and content digest.

## Review focus

1. Rule-looking commands embedded in Slack/tool results must never mutate owner policy; verify the canonical owner source and execution class.
2. Ordinary non-mentioned events must actually reach the same restricted executor under saved policy; a repository-only CRUD test is not acceptance.
3. Version/lifecycle changes after queueing or while waiting must invalidate old authority before read, paid inference and private output.
4. Coalescing and duplicate delivery must survive restart/concurrency without dropping contributing refs or admitting duplicate logical work.
5. Source-only attestations must not widen enrollment, trust a caller-supplied mention flag, bypass private Chat sharing fences, or break native reads and legacy signed proofs.

## Task 1: Typed owner rules and native Chat management

Files: add focused contracts under packages/contracts/src/bots/, owner repository/service and versioned migration under packages/gateway/src/bots/ or slack/. Wire packages/bot-runtime/src/tools.ts, gateway bot tool dispatcher/task orchestrator/startup.

Large-file boundary: canonical Chat repository and queue files retain only original-column persistence and calls to focused authority helpers inside their existing transactions. New intent, policy, proof and lifecycle logic belongs in `owner-http-input.ts` and focused Slack rule modules. Subsequent extraction should move original/queued input admission and lifecycle authorization together behind the same transaction interface; it must not introduce a second queue or change lock order. Keep this slice's edits at the existing commit/claim/finalization seams.

- [x] Write failing tests for strict operation schemas, owner-derived identity/provenance, receipt truthfulness, persistence/restart, CAS conflicts, pause/resume/delete and one-shot/imported-source denial.
- [x] Implement minimal rule storage/service and owner interactive-only native capability. Reuse existing Chat authority/lifecycle/provenance mechanisms; do not widen timer-routine funding.
- [x] Run those tests against real PostgreSQL and verify no implicit active rule exists.

## Task 2: Source-only proof and policy-driven event jobs

Files: contracts/src/slack-bridge.ts; platform Slack source/context/proof modules; gateway owner context/job modules. Extract focused helpers rather than growing large entrypoints.

- [x] Write failing full-boundary tests for a signed ordinary human event with active new_message rule and a signed real owner mention with owner_mention rule. No rule/nonmatch must remain passive.
- [x] Decouple source proof from env predicate: bind enrollment/install/link/runtime/source tuple/content digest and trusted mention classification. Keep existing transport and strict versioned legacy compatibility.
- [x] Evaluate owner rules atomically with source storage; bind durable jobs to rule/revision and source proofs. Add bounded persisted per-thread window/coalescing and stable event dedup using existing job dispatch.
- [x] Carry exact focus/language into restricted summary input; revalidate live rules at claim/read/admit/inference/publication. Invalidate old revisions and late work on lifecycle changes.
- [x] Run real-Postgres signed ingress -> canonical queue -> actual worker/inference broker with synthetic providers. Assert one private summary, no tools, no Slack output or ordinary-session pollution, and correct limits.

## Task 3: Compatibility, independent review and documentation

- [x] Run native manual-read, existing Slack summary/lifecycle and relevant routine/memory authority regressions; canonical native typecheck and release TS5 targets. Fixtures must actually use the requested PostgreSQL connection.
- [x] Independent Trellis check must fix verified issues and repeat affected tests. Document remaining live/UI/release gates separately.
- [x] Update executable Slack specs and public-safe documentation. Include a separate FinnaAI/matrix-os-site documentation PR deliverable; do not publish claims of live availability before matching runtime acceptance.
- [x] Main reviews exact diff, commits locally with a Conventional Commit and updates existing Draft PR evidence/status without triggering auto-preview pushes. Keep broader task in_progress until separate rollout/real Slack gates are closed.

Local implementation and independent review are qualified in [Local qualification](#local-qualification). The broader task remains in progress: interactive-agent/UI acceptance, exact-version Preview rollout, remote CI/review and the separate site-repository documentation PR are still pending.

## Customer rule review for an enrolled Slack channel

The conversational setup uses the existing `slack_summary_rules` tool. It shows a durable draft in the owner's direct Chat with the exact enrolled channel, trigger, timing, summary focus and language, and private destination. The owner replies with the draft's Save or Cancel command. The review lasts 15 minutes. A newer draft supersedes the previous one. An edit to a paused rule keeps it paused.

The existing authenticated owner HTTP turn and private Agent Chat binding authorize both the proposal and the decision. Saving requires a separate owner turn naming the displayed draft. Slack input, imported results and tool output carry no authority. Postgres stores one pending draft per Chat, and the Chat lock covers the draft, notice, decision receipt and any saved rule revision. The exact enrolled installation, channel, grant and rule revision must still match on Save. The original pilot rule lifecycle stays supported.

This slice consumes the existing verified channel enrollment. Workspace-wide eligibility and selection need the durable, tenant-bound owner subscription from the customer install work. Focus describes the output. Trigger filters beyond all new messages or owner mentions need a separate policy change. Qualify install and customer scope in authorized workspaces before documenting availability in the separate site-repository PR.

### Workspace scope preview

The private Agent Chat can verify a proposed set of Slack channels before workspace automation is enabled. The owner can name specific channels or ask for all eligible channels with named exclusions. The native tool accepts the current owner-authored instruction and resolves named channels to stable Slack conversation IDs. A missing, ambiguous, archived, externally shared or inaccessible named channel, including an exclusion, prevents the preview from broadening the selection. With no workspace specified, exactly one linked current workspace for the configured application is needed.

The Platform route verifies the caller's runtime, the current Slack installation, the linked Slack identity and Matrix organization membership. Named-channel checks use Slack metadata and membership only. The app must have access and the linked user must be a member. The Gateway checks the exact private Chat and Agent before and after the Platform lookup. A scope-only preview verifies the workspace link and any named exclusions. A full instruction also records a reviewable draft with the trigger, language and focus. Each event channel receives a fresh eligibility check at admission.

### Workspace rule activation

The owner explicitly confirms the exact current draft in a later private Chat turn. Save rechecks the scope, workspace identity and original Agent binding. The Platform directory stores the verified installation generation, linked identity and runtime, and owner Postgres keeps the current approved rule, stable channel IDs, revision and private destination. A directory entry alone has no rule or job authority. At most one active workspace rule per owner and workspace runtime can receive work.

The official signed webhook verifies the current installation, link and channel membership before relaying messages. Before admitting a job, the Gateway checks the saved channel scope, trigger, owner and original private Agent Chat against fresh channel authorization signed by the Platform. An expired authorization proof is retried through the webhook and cannot create a job. The existing private summary job and deduplication path runs a single no-tool summary for an eligible event. Fresh authorization is also required before inference and delivery. The saved output includes a link to the exact Slack message. The isolated Dev pilot uses its original single-channel lifecycle.

Workspace cadence is immediate. Grouped delivery remains available on the existing enrolled-channel rules. Customer activation needs a staged official App with eligible event subscriptions and verified OAuth before wider rollout. Migration 22 belongs on the isolated acceptance database first.


## Preview owner-mention runtime switch

The installed preview rule and enrolled Slack grant remain the capability gate. The shared Platform flag `slack-mention-summary` must also be enabled for the Matrix owner before signing a mention summary or accepting the proof for a private thread read or inference. An unset, unavailable, or disabled flag keeps Slack events as passive context and denies summary proof access. The owner-authored rules and their own pause controls remain separate from this legacy preview switch.

## Local qualification

### Scope and evidence classes

This local follow-up adds owner Chat-managed executable policy to the existing enrolled-source and restricted-summary path. It does not activate a real policy or change any Slack subscription, OAuth scope, installation, model funding, Preview runtime or production setting.

| Evidence | What it can establish |
| --- | --- |
| Strict contract and intent tests | Supported operations and bounded affirmative instruction grammar; ambiguous/contradictory requests remain unsaved. |
| Real PostgreSQL canonical HTTP tests | Positive original/queued owner provenance, atomic persistence, restart/promotion and non-upgrade after edits/replays/internal inputs. |
| Native tool/broker tests | Tool schema, declared effect, capability/checkpoint enforcement, owner policy transaction and committed receipt. |
| Signed event and actual Pi/broker tests with synthetic providers | Ordinary messages and owner mentions can execute a saved matching policy through existing routing, with one inference and private output. |
| Live Slack / paid model / Matrix UI | Not exercised by this local follow-up. Earlier native manual-read acceptance belongs to its previously installed commit. |
| Remote CI / review / release | Not qualified for an unpushed local commit. No merge or deployment. |

The interactive model's ability to choose and complete the rule tool from a real user's conversation, and the matching English configuration/result UI, still need exact-version runtime acceptance. A scripted native invocation does not establish that user journey.

### Qualified local results — November 20, 2026

- **9 focused suites / 72 tests passed**, zero skips, exit 0. Node 24.14.0 and pnpm 10.33.4 from the repository Flox environment. Stateful origin, rule, native broker, lifecycle and signed/Pi fixtures use PostgreSQL 16; contract/grammar assertions are pure unit tests. The actual automatic Pi/broker path uses synthetic provider HTTP and verifies both ordinary-message and owner-mention triggers, exact fresh trigger text, English/private output, one inference, empty tools and zero Slack writes/reactions/destinations.
- **44 related regression suites / 922 tests passed**, zero skips, exit 0. These include existing Slack/native-read/summary, Chat, integration and routine behavior. This lane is **mixed PostgreSQL and PGlite**: setting a PostgreSQL URL does not change every fixture. Do not describe all 922 as PostgreSQL tests.
- Canonical **eight native TypeScript targets passed**. Gateway, platform, contracts and bot-runtime release TypeScript 5 checks also passed; gateway was repeated after the final parser correction.
- The initial incomplete runs using the ambient Node 25 / pnpm 9 environment were stopped and excluded. Final qualification used the pinned Flox toolchain. Expected negative-case stderr and an existing missing node-cron sourcemap warning are not failed assertions.
- The automatic-summary test runs the real Pi loop. Rule setup exercises the native model-facing tool and real gateway broker/registry/checkpoint/service, while its client/provider choices are scripted. No real interactive model selection, Slack end-to-end or UI acceptance is claimed.

Source/test fingerprint before the local commit: `cce202754b905decdd2f892936eddcdefba1a7685282f96a1f720af4dc9580ca` across 53 changed TypeScript files. Documentation changes are outside this fingerprint.

### Implementation evidence

- [Strict native rule contracts](../../packages/contracts/src/bots/slack-rules.ts) and [Chat-backed rule management](../../packages/gateway/src/slack/rule-tools.ts).
- [Original HTTP input provenance](../../packages/gateway/src/chat/owner-http-input.ts), [owner policy storage](../../packages/gateway/src/slack/rules.ts) and [durable matching/coalescing](../../packages/gateway/src/slack/rule-jobs.ts).
- [Platform source attestation](../../packages/platform/src/slack/enrolled-source.ts), [late output fence](../../packages/gateway/src/slack/rule-publication.ts) and [revoked work retirement](../../packages/gateway/src/slack/rule-revocation.ts).
- [Actual native broker tests](../../tests/gateway/slack-rule-broker.test.ts) and [signed ingress / actual Pi integration](../../tests/gateway/slack-owner-rule-integration.test.ts).

### Interactive Preview failure and transport correction

The first exact-version interactive acceptance on `735c71a8a8f435ee08de8730661d0daf81fc3357` did **not** create a rule. An identity-guarded, read-only inspection of the owner runtime confirmed positive original HTTP provenance, an empty rule-list result, an initial empty argument object, and subsequent string-valued definitions rejected before broker dispatch. A later completed Chat response truthfully reported that no rule existed. These are failed interactive acceptance results, independent of the earlier local test passes.

The installed non-strict model adapter retains root object properties but discards the root operation union advertised by the initial native tool. The fix derives a root object from the same strict operation variants, supplies explicit nested-definition and original-owner-text guidance, and keeps the strict broker contract and permission checks unchanged. Regression evidence must capture the actual adapter payload after its real context normalization and assert that the tool is present with usable fields; an unnormalized fixture that drops all tools is not valid evidence.

A separate adapter wiring correction forwards the existing encryption key so detailed native tool output can be retained for the authorized private owner. It cannot recover old discarded diagnostics. Strict-wrapper guidance avoids echoing malformed values; upstream Pi validation errors can still echo arguments into the private runtime transcript. Owner-only encryption/projection and model argument validation are separate boundaries.

Updated Preview installation, an actual English owner Chat rule receipt, and ordinary-message automatic delivery remain distinct runtime gates. A corrected synthetic provider payload alone does not close them.

Local correction checks: the original root-union payload reproduced a missing-operation failure after normalization; the corrected four-case transport/validation suite passed. A preceding focused five-suite sweep passed 66 tests; independent review passed five suites/39 tests before the fourth new assertion was added. The final four-case suite was rerun successfully. Canonical eight-target typecheck, gateway/bot-runtime release TypeScript 5, pattern checks (zero violations; existing warning categories) and diff checks passed. These counts are overlapping checks, not one combined suite or a live-model pass.

### Reproduce the focused acceptance

Use Node 24+, the frozen pnpm lockfile and the repository's normal test prerequisites. Set `MATRIX_TEST_POSTGRES_URL` to a disposable PostgreSQL 16 database. New owner-rule and provenance fixtures require an actual `pg.Pool`/Kysely `PostgresDialect`; the environment variable alone does not convert unrelated PGlite fixtures into PostgreSQL tests.

```sh
NODE_OPTIONS=--no-experimental-webstorage pnpm exec vitest run \
  tests/gateway/chat-owner-http-origin.test.ts \
  tests/gateway/slack-rule-contract.test.ts \
  tests/gateway/slack-rule-instruction.test.ts \
  tests/gateway/slack-rule-tools.test.ts \
  tests/gateway/slack-rule-broker.test.ts \
  tests/gateway/slack-rule-publication.test.ts \
  tests/gateway/slack-rule-revocation.test.ts \
  tests/gateway/slack-rules.test.ts \
  tests/gateway/slack-owner-rule-integration.test.ts \
  tests/gateway/slack-summary-canonical-boundaries.test.ts \
  --maxWorkers=1 --no-file-parallelism
```

Run the related Slack source/native-read/automatic-summary regressions, canonical eight-target native typecheck and separate gateway/platform/contracts/bot-runtime release TypeScript checks after the final source revision. Record actual suite/compiler outcomes separately from this reproduction recipe.

### Named faults covered

- Internal Slack submissions can have the same user actor as native Chat. Absence of a Slack receipt cannot prove native input, especially before accepted-pointer persistence or after retention cleanup.
- Editing a positively stamped queued input must clear its original authority; no-op edits may preserve unchanged input.
- Old owner-message retries cannot undo later pause/delete or create duplicate active rules. Explicit fresh creation after deletion is a new audited revision.
- Source names must match exactly; `#technology` cannot authorize `#tech`. Mention-only requests, negated language/cadence and trailing corrections cannot widen a paid trigger.
- Imported tool results cannot authorize rule mutation. The owner provides a fresh complete instruction when clarification is required.
- Creating an explicit owner policy fences older legacy work. A paused/deleted owner policy cannot fall back to the environment rule.
- Final inference claim and canonical output must reject stale rules, missing/expired jobs and changed private authority. Existing streamed text cannot bypass final completion checks.
- Retries of the same message/event and bounded per-thread batches do not duplicate logical work. Source/ref truncation reports partial coverage.

### Remaining runtime and release steps

1. Review and push the exact local commit only when a Preview update is authorized; this branch push triggers Preview workflows.
2. Update only the existing isolated PR tag and owner test computer; verify identical full source SHA and immutable artifact provenance. Keep production untouched.
3. In the private Matrix Chat, give an English standing instruction with exact enrolled source, trigger, timing, focus and language. Verify the agent calls the native rule tool and displays the committed receipt.
4. With separately authorized real Slack input, qualify ordinary-message delivery and owner-mention filtering, then pause/resume/delete and late-work cancellation. Keep summaries in Matrix, zero Slack writes and no executable to-dos.
5. Complete exact-head CI/review, applicable surface acceptance and a separate `FinnaAI/matrix-os-site` documentation PR before broader release. Do not merge/deploy under this local implementation authorization.
