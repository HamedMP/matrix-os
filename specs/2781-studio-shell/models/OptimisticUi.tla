---------------------------- MODULE OptimisticUi ----------------------------
(***************************************************************************)
(* Spec 2781 section 4 "Optimistic UI", quality bar section 9, row         *)
(* "Optimistic UI reconciliation" (owners WS-3 and WS-5).                  *)
(*                                                                         *)
(* Model of packages/ui/src/studio/model/optimistic.ts, the reconciler for *)
(* the Studio shell's server-backed actions (project archive, remove       *)
(* computer, os-view-state tab sync). An edit shows at once. Edits are     *)
(* sent one at a time with the revision the client believes is current,    *)
(* and the server commits a write only on that revision (compare-and-set). *)
(* A rejected or timed-out edit is rolled back with a visible notice that  *)
(* offers Retry; the user's other edits stay. The model-based test         *)
(* tests/studio/optimistic-ui.model.test.ts runs the same actions against  *)
(* the real reducer.                                                       *)
(*                                                                         *)
(* A document is abstracted to the set of edits it contains, and a write   *)
(* carries the whole document (the writer's copy plus its edit), so a      *)
(* write on a stale copy visibly loses the edits it never saw.             *)
(*                                                                         *)
(* Shared vocabulary with WS-5's chat model                                *)
(* (specs/2783-chat-and-memory/models/OptimisticEdit.tla; that file stays  *)
(* WS-5's): pending = an edit in flight, base = the revision the client    *)
(* believes is current, Shown = what the client displays, a "conflict"     *)
(* notice = the held conflict, Retry = "Keep mine", Dismiss = "Use         *)
(* theirs", Push = Refresh. Differences: Studio rolls the edit back under  *)
(* a toast instead of holding the text in an editor, keeps a queue of      *)
(* edits, and models the network (responses reordered, repeated, timed     *)
(* out).                                                                   *)
(*                                                                         *)
(* Server pushes follow WS-2's event stream                                *)
(* (specs/2773-views-and-themes/models/EventStream.tla and                 *)
(* EventFanOut.tla). Guarantees assumed here:                              *)
(*   A1 one order, no gap, no repeat (ViewIsPrefixOfLog, NoGapNoRepeat,    *)
(*      ViewIsPrefixOfOrder): pushes reach the reconciler in commit order, *)
(*      each at most once. A gap, a resync_required or a new epoch is      *)
(*      replaced by a snapshot of the current state, never skipped. Push   *)
(*      therefore only moves forward and may jump.                         *)
(*   A2 nothing invented (NoPhantom): a pushed state is a state the        *)
(*      server committed, with its revision.                               *)
(*   A3 catch-up: a connected stream reaches the head. WS-2's models check *)
(*      safety only, so this is an assumption; it is what "all messages    *)
(*      delivered" means in Quiescent.                                     *)
(*   A4 pushes and request responses use different channels, so a push     *)
(*      may arrive before or after the response to the same commit.        *)
(* A disconnect is a delay followed by a jump, a restart is a jump: the    *)
(* revision belongs to the stored document, not to the stream's epoch.     *)
(* Safety does not depend on A1: the client compares revisions, and the    *)
(* model-based test also delivers stale and repeated pushes.               *)
(*                                                                         *)
(* Rule selects the rules. "correct" is the real code; every other value   *)
(* is one deliberate bug that TLC must catch (results at the bottom).      *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  ClientEdits,  \* edits the Studio user can make, each at most once
  OtherEdits,   \* edits a second writer can commit (another window, the CLI, an agent)
  MaxPending,   \* cap on pending edits plus notices (32 in the code)
  MaxTimeouts,  \* bound on request timeouts
  MaxRetries,   \* bound on Retry clicks
  Rule

ASSUME Rule \in {"correct", "no_cas", "no_dedupe", "silent_rollback", "silent_overflow", "no_cap",
                 "no_rev_check", "ack_bumps_base", "push_clobbers_pending", "drop_push_while_pending",
                 "ignore_attempt", "retry_not_resent"}

VARIABLES
  log,        \* server: log[n] is the document at revision n (revision 0 is empty)
  applied,    \* server: client edit ids already committed (idempotency by id)
  rejected,   \* ghost: <<id, attempt>> pairs the server answered with a conflict
  otherDone,  \* second writer: edits it has committed
  otherBase,  \* second writer: the revision it last read
  otherVal,   \* second writer: the document it last read
  base,       \* client: the revision it believes is current
  confirmed,  \* client: the document at that revision
  pending,    \* client: edits not yet settled, oldest first; only the head is in flight
  notices,    \* client: rolled-back edits shown with Retry and Dismiss
  overflow,   \* client: the "too many unsaved changes" notice is showing
  reqs,       \* network: requests on their way to the server
  resps,      \* network: responses on their way to the client
  pushed,     \* network: the newest revision the push stream has delivered
  submitted,  \* ghost: every edit the user made
  acked,      \* ghost: edits the client was told are committed
  dismissed,  \* ghost: edits the user gave up on by dismissing their notice
  refused,    \* ghost: edits refused at the cap and still under the overflow notice
  timeouts, retries

serverVars == <<log, applied, rejected, otherDone, otherBase, otherVal>>
clientVars == <<base, confirmed, pending, notices, overflow>>
netVars == <<reqs, resps, pushed>>
ghostVars == <<submitted, acked, dismissed, refused, timeouts, retries>>
vars == <<serverVars, clientVars, netVars, ghostVars>>

Rev == Len(log)
Val(n) == IF n = 0 THEN {} ELSE log[n]
ServerVal == Val(Rev)
PendingIds == {pending[i].id : i \in 1..Len(pending)}
NoticeIds == {n.id : n \in notices}
\* What the user sees: the confirmed document with every pending edit applied on top.
Shown == confirmed \cup PendingIds

Init ==
  /\ log = <<>> /\ applied = {} /\ rejected = {}
  /\ otherDone = {} /\ otherBase = 0 /\ otherVal = {}
  /\ base = 0 /\ confirmed = {} /\ pending = <<>> /\ notices = {} /\ overflow = FALSE
  /\ reqs = {} /\ resps = {} /\ pushed = 0
  /\ submitted = {} /\ acked = {} /\ dismissed = {} /\ refused = {}
  /\ timeouts = 0 /\ retries = 0

(* The user edits: the edit shows at once. Past the cap it is refused under a notice. *)
Edit(e) ==
  /\ e \in ClientEdits \ submitted
  /\ submitted' = submitted \cup {e}
  /\ IF Len(pending) + Cardinality(notices) < MaxPending \/ Rule = "no_cap"
       THEN /\ pending' = Append(pending, [id |-> e, att |-> 1, sent |-> FALSE])
            /\ UNCHANGED <<refused, overflow>>
       ELSE /\ refused' = refused \cup {e}
            /\ overflow' = (overflow \/ Rule # "silent_overflow")
            /\ UNCHANGED pending
  /\ UNCHANGED <<serverVars, base, confirmed, notices, netVars, acked, dismissed, timeouts, retries>>

(* The oldest pending edit goes out with the client's revision and its whole document. *)
Send ==
  /\ pending # <<>> /\ ~pending[1].sent
  /\ pending' = [pending EXCEPT ![1].sent = TRUE]
  /\ reqs' = reqs \cup {[id |-> pending[1].id, att |-> pending[1].att, base |-> base, val |-> confirmed \cup {pending[1].id}]}
  /\ UNCHANGED <<serverVars, base, confirmed, notices, overflow, resps, pushed, ghostVars>>

(* The server: an id it already committed is acknowledged again; otherwise compare-and-set. *)
ServerReceive(q) ==
  /\ q \in reqs
  /\ reqs' = reqs \ {q}
  /\ IF q.id \in applied /\ Rule # "no_dedupe"
       THEN /\ resps' = resps \cup {[id |-> q.id, att |-> q.att, ok |-> TRUE, rev |-> Rev, val |-> ServerVal]}
            /\ UNCHANGED <<log, applied, rejected>>
       ELSE IF q.base = Rev \/ Rule = "no_cas"
       THEN /\ log' = Append(log, q.val)
            /\ applied' = applied \cup {q.id}
            /\ resps' = resps \cup {[id |-> q.id, att |-> q.att, ok |-> TRUE, rev |-> Rev + 1, val |-> q.val]}
            /\ UNCHANGED rejected
       ELSE /\ rejected' = rejected \cup {<<q.id, q.att>>}
            /\ resps' = resps \cup {[id |-> q.id, att |-> q.att, ok |-> FALSE, rev |-> Rev, val |-> ServerVal]}
            /\ UNCHANGED <<log, applied>>
  /\ UNCHANGED <<otherDone, otherBase, otherVal, clientVars, pushed, ghostVars>>

(* The client takes a server state only when it is newer than the one it has. *)
Newer(r) == r > base \/ Rule = "no_rev_check"
Observe(r, v) ==
  /\ base' = IF Newer(r) THEN r ELSE base
  /\ confirmed' = IF Newer(r) THEN v ELSE confirmed

(* A response arrives, in any order; keep = TRUE leaves a copy in flight (a repeat). *)
DeliverResp(r, keep) ==
  /\ r \in resps
  /\ resps' = IF keep THEN resps ELSE resps \ {r}
  /\ LET mine == /\ pending # <<>> /\ pending[1].sent /\ pending[1].id = r.id
                 /\ (pending[1].att = r.att \/ Rule = "ignore_attempt")
     IN /\ IF Rule = "ack_bumps_base" /\ mine /\ r.ok
             THEN base' = base + 1 /\ confirmed' = confirmed \cup {r.id}
             ELSE Observe(r.rev, r.val)
        /\ IF mine
             THEN /\ pending' = Tail(pending)
                  /\ acked' = IF r.ok THEN acked \cup {r.id} ELSE acked
                  /\ notices' = IF r.ok \/ Rule = "silent_rollback" THEN notices
                                ELSE notices \cup {[id |-> r.id, att |-> pending[1].att, why |-> "conflict"]}
             ELSE UNCHANGED <<pending, acked, notices>>
  /\ UNCHANGED <<serverVars, overflow, reqs, pushed, submitted, dismissed, refused, timeouts, retries>>

(* The request in flight times out; its outcome is unknown and it may still commit later. *)
Timeout ==
  /\ timeouts < MaxTimeouts
  /\ pending # <<>> /\ pending[1].sent
  /\ pending' = Tail(pending)
  /\ notices' = IF Rule = "silent_rollback" THEN notices
                ELSE notices \cup {[id |-> pending[1].id, att |-> pending[1].att, why |-> "failed"]}
  /\ timeouts' = timeouts + 1
  /\ UNCHANGED <<serverVars, base, confirmed, overflow, netVars, submitted, acked, dismissed, refused, retries>>

(* Retry on a notice: the same edit, the same id, a new attempt on the current revision. *)
Retry(n) ==
  /\ n \in notices /\ retries < MaxRetries
  /\ notices' = notices \ {n}
  /\ pending' = Append(pending, [id |-> n.id, att |-> n.att + 1, sent |-> Rule = "retry_not_resent"])
  /\ retries' = retries + 1
  /\ UNCHANGED <<serverVars, base, confirmed, overflow, netVars, submitted, acked, dismissed, refused, timeouts>>

Dismiss(n) ==
  /\ n \in notices
  /\ notices' = notices \ {n}
  /\ dismissed' = dismissed \cup {n.id}
  /\ UNCHANGED <<serverVars, base, confirmed, pending, overflow, netVars, submitted, acked, refused, timeouts, retries>>

DismissOverflow ==
  /\ overflow
  /\ overflow' = FALSE
  /\ dismissed' = dismissed \cup refused
  /\ refused' = {}
  /\ UNCHANGED <<serverVars, base, confirmed, pending, notices, netVars, submitted, acked, timeouts, retries>>

(* The push stream delivers revision n: the next one, or a jump (A1). Pending edits stay on top. *)
Push(n) ==
  /\ n \in (pushed + 1)..Rev
  /\ pushed' = n
  /\ IF Rule = "drop_push_while_pending" /\ pending # <<>>
       THEN UNCHANGED <<base, confirmed, pending>>
       ELSE /\ Observe(n, Val(n))
            /\ pending' = IF Rule = "push_clobbers_pending" THEN <<>> ELSE pending
  /\ UNCHANGED <<serverVars, notices, overflow, reqs, resps, ghostVars>>

(* The second writer reads the document, then writes its copy plus one edit on that revision. *)
OtherRead ==
  /\ otherBase # Rev
  /\ otherBase' = Rev /\ otherVal' = ServerVal
  /\ UNCHANGED <<log, applied, rejected, otherDone, clientVars, netVars, ghostVars>>

OtherWrite(o) ==
  /\ o \in OtherEdits \ otherDone
  /\ otherBase = Rev \/ Rule = "no_cas"
  /\ log' = Append(log, otherVal \cup {o})
  /\ otherDone' = otherDone \cup {o}
  /\ otherBase' = Rev + 1 /\ otherVal' = otherVal \cup {o}
  /\ UNCHANGED <<applied, rejected, clientVars, netVars, ghostVars>>

Next ==
  \/ \E e \in ClientEdits : Edit(e)
  \/ Send \/ Timeout \/ DismissOverflow \/ OtherRead
  \/ \E q \in reqs : ServerReceive(q)
  \/ \E r \in resps, keep \in BOOLEAN : DeliverResp(r, keep)
  \/ \E n \in notices : Retry(n) \/ Dismiss(n)
  \/ \E n \in 1..Rev : Push(n)
  \/ \E o \in OtherEdits : OtherWrite(o)

(* The system keeps moving; the user and the second writer may stop at any time. *)
Fairness ==
  /\ WF_vars(Send)
  /\ WF_vars(\E q \in reqs : ServerReceive(q))
  /\ WF_vars(\E r \in resps : DeliverResp(r, FALSE))
  /\ WF_vars(\E n \in 1..Rev : Push(n))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
TypeOK ==
  /\ Rev <= Cardinality(ClientEdits) + Cardinality(OtherEdits) + MaxRetries
  /\ applied \subseteq ClientEdits /\ otherDone \subseteq OtherEdits
  /\ base \in 0..Rev /\ pushed \in 0..Rev /\ otherBase \in 0..Rev
  /\ confirmed \subseteq ClientEdits \cup OtherEdits
  /\ \A i \in 1..Len(pending) : pending[i].id \in ClientEdits /\ pending[i].att \in 1..(MaxRetries + 1)
  /\ \A n \in notices : n.id \in ClientEdits /\ n.why \in {"conflict", "failed"}
  /\ submitted \subseteq ClientEdits /\ acked \subseteq submitted /\ dismissed \subseteq submitted

(* Property 1: an edit is confirmed by the server or rolled back under a visible notice. *)
\* Every edit the user made is still pending (so it is in Shown), or was acknowledged, or sits in a
\* notice, or the user dismissed its notice. It never just disappears.
NoSilentRevert ==
  \A e \in submitted :
    \/ e \in PendingIds \/ e \in acked \/ e \in NoticeIds \/ e \in dismissed
    \/ (e \in refused /\ overflow)

\* Confirmed means it stays: an acknowledged edit is on the server and stays on screen.
AckedStaysShown == acked \subseteq ServerVal /\ acked \subseteq Shown

\* A rolled-back edit is never also in flight, and a conflict notice is true:
\* the server did reject that attempt (a late copy of an older answer does not count).
ConflictSurfaces ==
  /\ PendingIds \cap NoticeIds = {}
  /\ \A n \in notices : n.why = "conflict" => <<n.id, n.att>> \in rejected

\* The cap holds: pending edits plus notices never exceed MaxPending.
Bounded == Len(pending) + Cardinality(notices) <= MaxPending

(* Property 2: concurrent writers interleave without a lost update. *)
\* Every committed edit, from either writer, is in the server's document.
NoLostUpdate == (applied \cup otherDone) \subseteq ServerVal

\* Each revision is the one before it plus exactly one edit: nothing dropped, nothing applied twice.
Linear == \A n \in 1..Rev : Val(n - 1) \subseteq Val(n) /\ Cardinality(Val(n)) = n

\* The client never believes a revision the server has not reached, and what it holds as
\* confirmed is the server's document at that revision.
BaseNeverAhead == base <= Rev /\ confirmed = Val(base)

\* The client's revision never goes back (a stale push or response never replaces newer state).
Monotonic == [][base' >= base]_vars

(* Property 3: after quiescence the client shows the server's state. *)
\* Quiescent: nothing pending, no message in flight, and the push stream at the head (A3).
Quiescent == pending = <<>> /\ reqs = {} /\ resps = {} /\ pushed = Rev
Convergence == Quiescent => (Shown = ServerVal /\ base = Rev)

\* The edits and retries are bounded, so the system reaches quiescence and stays there.
Converges == <>[]Quiescent

(***************************************************************************)
(* Results (TLC 2.19 from tla2tools 1.7.4, 2 workers, 2026-12-08).         *)
(*                                                                         *)
(* Rule = "correct":                                                       *)
(*   OptimisticUi.cfg       3 client edits, 1 other edit, cap 2, 1 timeout,*)
(*                          1 retry: 908,733 distinct states, depth 24,    *)
(*                          34 s, no error (all invariants and Monotonic). *)
(*   OptimisticUi-live.cfg  2 client edits, same bounds: 25,553 distinct   *)
(*                          states, 7 s, no error (Converges).             *)
(*                                                                         *)
(* Mutation check. Each mutant is one changed rule. To repeat: set Rule in *)
(* the cfg, keep only the property named here, run TLC. Bounds as in       *)
(* OptimisticUi.cfg (OptimisticUi-live.cfg for the last one). Every mutant *)
(* was caught; the trace is the shortest one TLC found.                    *)
(*                                                                         *)
(* Property 1 (confirmed, or rolled back under a notice)                   *)
(*   silent_rollback          a rejected or timed-out edit is dropped      *)
(*                            without a notice.                            *)
(*                            NoSilentRevert violated, 4 states:           *)
(*                            Edit, Send, Timeout.                         *)
(*   silent_overflow          an edit past the cap is refused without the  *)
(*                            overflow notice.                             *)
(*                            NoSilentRevert violated, 4 states: 3 Edits.  *)
(*   push_clobbers_pending    a server push replaces the view and wipes    *)
(*                            pending edits.                               *)
(*                            NoSilentRevert violated, 4 states:           *)
(*                            Edit, OtherWrite, Push.                      *)
(*   no_rev_check             a stale push or response replaces newer      *)
(*                            state.                                       *)
(*                            AckedStaysShown violated, 10 states: two     *)
(*                            edits are acknowledged, then the push of     *)
(*                            revision 1 arrives and hides the second.     *)
(*                            Monotonic violated, 8 states: Edit, Send,    *)
(*                            ServerReceive, OtherRead, OtherWrite, Push   *)
(*                            (revision 2), DeliverResp (revision 1).      *)
(*   ignore_attempt           an answer to an older attempt settles the    *)
(*                            retried edit.                                *)
(*                            ConflictSurfaces violated, 9 states: Edit,   *)
(*                            Send, Timeout, Retry, Send, OtherWrite,      *)
(*                            ServerReceive (attempt 1), DeliverResp: a    *)
(*                            conflict notice for attempt 2, which the     *)
(*                            server never rejected.                       *)
(*   no_cap                   the cap is not enforced.                     *)
(*                            Bounded violated, 4 states: 3 Edits.         *)
(*                                                                         *)
(* Property 2 (no lost update)                                             *)
(*   no_cas                   the server skips the revision check.         *)
(*                            NoLostUpdate violated, 5 states: Edit, Send, *)
(*                            OtherWrite, ServerReceive (the client's      *)
(*                            write on revision 0 replaces the other       *)
(*                            writer's edit).                              *)
(*   no_dedupe                the server applies a repeated id again.      *)
(*                            Linear violated, 9 states: Edit, Send,       *)
(*                            Timeout, ServerReceive, DeliverResp, Retry,  *)
(*                            Send, ServerReceive (one edit, two           *)
(*                            revisions).                                  *)
(*   ack_bumps_base           on an ack the client adds 1 to its revision  *)
(*                            instead of taking the server's.              *)
(*                            BaseNeverAhead violated, 6 states: Edit,     *)
(*                            Send, ServerReceive, Push, DeliverResp.      *)
(*                                                                         *)
(* Property 3 (the client shows the server's state after quiescence)       *)
(*   drop_push_while_pending  a push that arrives while an edit is pending *)
(*                            is dropped.                                  *)
(*                            Convergence violated, 8 states: Edit, Send,  *)
(*                            ServerReceive, OtherRead, OtherWrite, Push   *)
(*                            (dropped), DeliverResp.                      *)
(*   retry_not_resent         a retried edit is queued as already sent.    *)
(*                            Converges violated: 15 states, then          *)
(*                            stuttering with the retried edit pending     *)
(*                            forever.                                     *)
(***************************************************************************)
=============================================================================
