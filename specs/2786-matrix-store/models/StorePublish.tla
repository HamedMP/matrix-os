\* check-models: helper
---------------------------- MODULE StorePublish ----------------------------
(***************************************************************************)
(* Spec 2786 (WS-8) Matrix Store: publish pipeline with the on-device       *)
(* privacy scrub, automated checks and human review (quality bar §9).       *)
(*                                                                          *)
(* Files hold findings. The scrub scans files (in any order, resumable);    *)
(* scanning reveals a file's findings. The creator decides each finding:    *)
(* remove (rewritten out) or keep (published as is). High-confidence       *)
(* secrets are blocked: they can never be kept; they are cleared only by    *)
(* leaving the file out or by a fix that rebuilds the file. A rebuild       *)
(* changes a file's bytes: its earlier scan and decisions are invalidated   *)
(* and it may carry new findings (R-SC-9, rescan every changed file).       *)
(* Submit starts automated checks; checks must run at least once with no    *)
(* failure; human review is required for public first publish and for       *)
(* capability growth (R-RV-2).                                              *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Files,          \* the app's files
    Findings,       \* every finding that could ever exist
    FileOf,         \* Findings -> Files
    Locked,         \* high-confidence secrets and credentials: never kept (R-SC-7)
    Unrewritable,   \* locked findings in minified or vendor code: cannot be removed either (R-SC-9)
    Checks,         \* the automated checks that run on every version
    MaxRebuilds     \* bound on agent fixes, keeps the state space finite

ASSUME FileOf \in [Findings -> Files] /\ Locked \subseteq Findings /\ Unrewritable \subseteq Locked /\ Checks # {}

VARIABLES
    present,        \* findings currently in the clean copy's bytes
    scanned,        \* files the scrub has checked since their last change
    revealed,       \* findings the scrub reported (a snapshot taken when their file was scanned)
    decision,       \* Findings -> {"none", "removed", "kept"}
    excluded,       \* files the creator left out
    version,        \* "draft" | "checks" | "in_review" | "live" | "rejected"
    checkResult,    \* Checks -> {"pending", "passed", "failed"}
    reviewRequired, \* public first publish or capability growth
    humanApproved,
    rebuilds

vars == <<present, scanned, revealed, decision, excluded, version, checkResult, reviewRequired, humanApproved, rebuilds>>

Included(f) == FileOf[f] \notin excluded
Detected == {f \in revealed : Included(f)}
Resolved(f) == f \notin Unrewritable /\ (decision[f] = "removed" \/ (decision[f] = "kept" /\ f \notin Locked))

\* The guard Submit uses: every included file scanned, every detected finding resolved.
ReadyToSubmit ==
    /\ \A file \in Files \ excluded : file \in scanned
    /\ \A f \in Detected : Resolved(f)

Init ==
    /\ present \in SUBSET Findings
    /\ scanned = {}
    /\ revealed = {}
    /\ decision = [f \in Findings |-> "none"]
    /\ excluded = {}
    /\ version = "draft"
    /\ checkResult = [c \in Checks |-> "pending"]
    /\ reviewRequired \in BOOLEAN
    /\ humanApproved = FALSE
    /\ rebuilds = 0

Scan(file) ==
    /\ version = "draft" /\ file \notin scanned /\ file \notin excluded
    /\ scanned' = scanned \cup {file}
    /\ revealed' = revealed \cup {f \in present : FileOf[f] = file}
    /\ UNCHANGED <<present, decision, excluded, version, checkResult, reviewRequired, humanApproved, rebuilds>>

Remove(f) ==   \* The deterministic rewrite; impossible in minified or vendor code.
    /\ version = "draft" /\ f \in Detected /\ f \notin Unrewritable /\ decision[f] # "removed"
    /\ decision' = [decision EXCEPT ![f] = "removed"]
    /\ UNCHANGED <<present, scanned, revealed, excluded, version, checkResult, reviewRequired, humanApproved, rebuilds>>

Keep(f) ==   \* Restore: publishes the original value. Unavailable for locked findings (R-SC-7).
    /\ version = "draft" /\ f \in Detected /\ f \notin Locked /\ decision[f] # "kept"
    /\ decision' = [decision EXCEPT ![f] = "kept"]
    /\ UNCHANGED <<present, scanned, revealed, excluded, version, checkResult, reviewRequired, humanApproved, rebuilds>>

LeaveFileOut(file) ==
    /\ version = "draft" /\ file \notin excluded
    /\ excluded' = excluded \cup {file}
    /\ UNCHANGED <<present, scanned, revealed, decision, version, checkResult, reviewRequired, humanApproved, rebuilds>>

\* An agent fix rebuilds the app: any set of files changes (not only the blocked one), each
\* may gain or lose findings, and their scans and decisions are invalidated.
Rebuild(changed, nowPresent) ==
    /\ version = "draft" /\ rebuilds < MaxRebuilds /\ changed # {}
    /\ nowPresent \subseteq {f \in Findings : FileOf[f] \in changed}
    /\ present' = {f \in present : FileOf[f] \notin changed} \cup nowPresent
    /\ scanned' = scanned \ changed
    /\ revealed' = {f \in revealed : FileOf[f] \notin changed}
    /\ decision' = [f \in Findings |-> IF FileOf[f] \in changed THEN "none" ELSE decision[f]]
    /\ rebuilds' = rebuilds + 1
    /\ UNCHANGED <<excluded, version, checkResult, reviewRequired, humanApproved>>

Submit ==
    /\ version = "draft" /\ ReadyToSubmit
    /\ version' = "checks"
    /\ UNCHANGED <<present, scanned, revealed, decision, excluded, checkResult, reviewRequired, humanApproved, rebuilds>>

\* The server rescans: a kept blocked secret would fail it; nothing else is assumed about checks.
RunCheck(c, outcome) ==
    /\ version = "checks" /\ checkResult[c] = "pending"
    /\ outcome \in {"passed", "failed"}
    /\ checkResult' = [checkResult EXCEPT ![c] = outcome]
    /\ UNCHANGED <<present, scanned, revealed, decision, excluded, version, reviewRequired, humanApproved, rebuilds>>

ChecksSettle ==
    /\ version = "checks"
    /\ \A c \in Checks : checkResult[c] # "pending"
    /\ version' = IF \E c \in Checks : checkResult[c] = "failed" THEN "rejected"
                  ELSE IF reviewRequired THEN "in_review" ELSE "live"
    /\ UNCHANGED <<present, scanned, revealed, decision, excluded, checkResult, reviewRequired, humanApproved, rebuilds>>

HumanDecide(approve) ==
    /\ version = "in_review"
    /\ humanApproved' = approve
    /\ version' = IF approve THEN "live" ELSE "rejected"
    /\ UNCHANGED <<present, scanned, revealed, decision, excluded, checkResult, reviewRequired, rebuilds>>

Next ==
    \/ \E file \in Files : Scan(file) \/ LeaveFileOut(file)
    \/ \E f \in Findings : Remove(f) \/ Keep(f)
    \/ \E changed \in SUBSET Files, now \in SUBSET Findings : Rebuild(changed, now)
    \/ Submit
    \/ \E c \in Checks, o \in {"passed", "failed"} : RunCheck(c, o)
    \/ ChecksSettle
    \/ \E a \in BOOLEAN : HumanDecide(a)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ present \subseteq Findings /\ revealed \subseteq Findings /\ scanned \subseteq Files /\ excluded \subseteq Files
    /\ decision \in [Findings -> {"none", "removed", "kept"}]
    /\ version \in {"draft", "checks", "in_review", "live", "rejected"}
    /\ checkResult \in [Checks -> {"pending", "passed", "failed"}]

Submitted == version \in {"checks", "in_review", "live"}

(* No listing leaves the creator's computer while any finding in its bytes is unresolved:
   every included file's current bytes were scanned and every finding in them decided. *)
NoUnresolvedFindingPublished ==
    Submitted => /\ \A file \in Files \ excluded : file \in scanned
                 /\ \A f \in present : Included(f) => (f \in revealed /\ Resolved(f))

(* A locked secret is never published: it is rewritten out, or its file is left out; an
   unrewritable one only by leaving the file out or a rebuild that drops it. *)
BlockedNeverPublished ==
    Submitted => /\ \A f \in (present \cap Locked) : ~Included(f) \/ decision[f] = "removed"
                 /\ \A f \in (present \cap Unrewritable) : ~Included(f)

(* Live needs every check to have run and passed (Checks is non-empty, so never a vacuous pass). *)
LiveOnlyAfterChecks == version = "live" => \A c \in Checks : checkResult[c] = "passed"

(* The human review gate cannot be skipped. *)
ReviewGateHolds == (version = "live" /\ reviewRequired) => humanApproved

Safety == TypeOK /\ NoUnresolvedFindingPublished /\ BlockedNeverPublished /\ LiveOnlyAfterChecks /\ ReviewGateHolds
=============================================================================
