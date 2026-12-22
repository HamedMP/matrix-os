# Codex 0.157.0 provider contract qualification

The [0.179.0 qualification](evidence/qualification-01790.md) extends the exact provider contracts. Earlier evidence covers [0.177.4 / ENG-790](evidence/qualification-01774.md), [0.175.0 / ENG-788](evidence/qualification-01750.md), [0.174.0 / ENG-705](evidence/qualification-01740.md), [0.172.0 / ENG-571](evidence/qualification-01720.md), [0.169.1 through 0.171.0](evidence/qualification-01710.md) and [0.169.0](evidence/qualification-01690.md). Historical evidence remains scoped to its recorded version.

Managed pin: [0.171.0 / ENG-541](evidence/promotion-01710.md) is the installed/runtime-selected release. Statements below that the pin stays at an earlier version describe the time of that qualification.

**Status:** Exact 0.157.0 contract records implemented. Review and final-head CI remain required; installer promotion is out of scope.

The scheduled Codex provider contract workflow resolved published `@openai/codex@0.157.0` and failed on both `linux-x64` and `darwin-arm64` at the intentional `latestVerifiedVersion` guard. The installed customer tool remains pinned to 0.156.1. This work qualifies the **exact** 0.157.0 exec JSONL source and experimental app-server protocol against Matrix's provider adapter; it does not promote the customer installer, permit arbitrary future versions, or change Claude MCP behavior.

## Acceptance contract

- Preserve every existing verified-version record. Add 0.157.0 to both exec and app-server contracts together, and set both latest-verified pointers to 0.157.0 only after its exact source and generated target schemas pass. Unknown versions continue to fail closed.
- Compare the complete generated JSON schema, including definitions reached by `$ref`. Unchanged method tags alone are insufficient. Revalidate all five required server methods and six required notifications through their transitive payload digests on both supported targets. Any changed required payload requires a focused parser/approval regression before promotion.
- Run the exact published 0.157.0 CLI in an isolated, no-paid stdio MCP process fixture with fake Responses and no real credentials. Cover fresh launch and cold resume under the existing sandbox. Record the known loaded-resume registration-replacement behavior; do not infer broader compatibility from the schema alone.
- Use the existing scheduled workflow's actual `linux-x64` and `darwin-arm64` schema generation and verifier on the proposed green head. A local macOS result and a previously observed CI digest do not replace current-head, both-target evidence.
- Keep `distro/customer-vps/host-bin/matrix-install-developer-tools` and `matrix-install-tool-pack` at 0.156.1. Installer promotion and affected customer runtime acceptance require a separate decision. No approval, auth, or sandbox policy changes are in scope.

## Red-to-green boundary

The checked-in [test](../../tests/scripts/check-codex-provider-contracts.test.ts) reads pinned upstream source and generated schema bytes. It failed at `Codex 0.157.0 is not verified` on the bootstrap head, before the checker reached digest comparison. The green change adds only the exact version records to the two contract JSON files; required semantic digests remain subject to current-head verification on both generated targets. The guard is unchanged. The [evidence manifest](evidence/manifest.md) records source provenance, structural diff, hashes, process evidence, and remaining validation.

Public documentation is a separate deliverable if a subsequent installer promotion changes supported user-facing Codex behavior: assess and, if needed, open a documentation PR in `FinnaAI/matrix-os-site/content/docs/`. This test-only qualification does not change the public product contract.

## Exact patch qualification: 0.157.1

The next scheduled check downloaded exact 0.157.1 and stopped at the same intentional unknown-version guard. Qualify only that exact patch in both records, retain all previous records and the installed/runtime-selected 0.156.1 pin, and keep 0.157.2 unknown/fail-closed. The generated full schema and tagged exec source are byte-identical to 0.157.0; no nested definition or required method digest changes. [Patch evidence](evidence/patch-01571.md) records provenance, bidirectional structural comparison, an independently runnable no-paid native fixture, and its observed failure limitation. Current-head Linux/macOS generation, review, and full CI remain separate gates. No public behavior or installer change requires a site documentation update for this qualification.

## Exact qualification: 0.159.0

[ENG-53](https://linear.app/matrix-os/issue/ENG-53/fixcodex-qualify-provider-contracts-for-01590) qualifies published 0.159.0 after the shared workflow rejects it as unverified. Preserve every previous record, installer/runtime pins and all approval/auth/sandbox boundaries. Review the complete 0.158.0-to-0.159.0 schema and qualify the one changed required notification with adapter regression coverage. Exact-head Greptile, full Linux CI and both native target verifiers remain landing gates. [Evidence](evidence/qualification-01590.md).

## Exact patch qualification: 0.159.2

[ENG-54](https://linear.app/matrix-os/issue/ENG-54/fixcodex-qualify-provider-contracts-for-01592) qualifies the published 0.159.2 patch after the shared workflow rejects it at the intentional unknown-version guard. Its tagged exec source is byte-identical to the previously qualified source, and both published target schemas are byte-identical to the previously qualified 0.159.0 schema. Preserve all prior records, the 0.156.1 installer pin and fail-closed rejection of unreviewed versions. Exact-head Greptile, full CI and both native target verifiers remain landing gates. [Evidence](evidence/qualification-01592.md).

## Exact qualification: 0.163.0

Qualify the exact published 0.163.0 after the shared workflow refuses its unreviewed version. Tagged exec bytes and all eleven consumed transitive protocol digests are unchanged; the complete experimental schema adds only the explicitly reviewed requests, notification, definitions, optional properties and voice enum values. Preserve all historical records, unknown-version rejection and the 0.156.1 installer/runtime selection pin. The genuine isolated no-paid MCP/Responses fixture passes fresh and resumed turns; current-head Greptile, full CI and both-target provider verification remain required. No public user-facing capability or installer behavior changes, so no public documentation update is needed. [Evidence](evidence/qualification-01630.md).

## Exact qualification: 0.164.0

Qualify the exact published 0.164.0 after the shared workflow refuses its unreviewed version. The tagged exec source is byte-identical to 0.163.0. The complete experimental app-server schema adds client-only requests, definitions, optional fields and enum values, and changes image-generation items to admit a durable file ID instead of inline result bytes. That image variant changes the transitive digests of `item/started`, `item/completed`, and `turn/completed`; all other consumed method digests remain stable. Preserve earlier exact-version records, unknown-version rejection and the installed/runtime-selected 0.162.1 pin. The separate exact-version Settings admission gate is extended after verifying that only two additive plan values touch its transitive public auth schema. No new request, image retrieval path, approval or sandbox behavior is enabled in Matrix. [Evidence](evidence/qualification-01640.md). Since this qualification does not promote the installed release, a separate public docs-site PR is unnecessary; reassess if the installer or image retrieval behavior is promoted later.
