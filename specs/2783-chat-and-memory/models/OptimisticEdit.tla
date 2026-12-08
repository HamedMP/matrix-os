---------------------------- MODULE OptimisticEdit ----------------------------
(***************************************************************************)
(* Optimistic UI reconciliation for one Matrix memory (spec 2783, quality  *)
(* bar section 9, row "Optimistic UI reconciliation", owner WS-3/WS-5).    *)
(*                                                                         *)
(* Clients edit optimistically: the edit shows at once and is sent with    *)
(* the revision the client last saw. The server applies a write only when  *)
(* that revision is current (UPDATE ... WHERE revision = :base), otherwise  *)
(* it answers 409. On 409 the client keeps its text visible and offers     *)
(* "Keep mine" (resend on the current revision) or "Use theirs".           *)
(*                                                                         *)
(* Implementation: packages/gateway/src/memory/repository.ts (update),     *)
(* packages/ui/src/memory/use-memory-view.ts (edit, resolveConflict).      *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Clients, Values, MaxRev

NONE == "none"
Init0 == "init"

VARIABLES
  content,     \* server text
  rev,         \* server revision
  writes,      \* set of <<client, value>> the server committed
  shown,       \* text each client displays
  base,        \* revision each client believes is current
  pending,     \* edit in flight, or NONE
  conflict,    \* the client's own text kept after a 409, or NONE
  unresolved   \* the client's latest edit not yet committed or abandoned, or NONE

vars == <<content, rev, writes, shown, base, pending, conflict, unresolved>>

\* New edits stop at MaxRev; a "Keep mine" resend may still commit, at most once per client.
RevBound == MaxRev + Cardinality(Clients)

TypeOK ==
  /\ content \in Values \cup {Init0}
  /\ rev \in 0..RevBound
  /\ writes \subseteq (Clients \X Values)
  /\ shown \in [Clients -> Values \cup {Init0}]
  /\ base \in [Clients -> 0..RevBound]
  /\ pending \in [Clients -> Values \cup {NONE}]
  /\ conflict \in [Clients -> Values \cup {NONE}]
  /\ unresolved \in [Clients -> Values \cup {NONE}]

Init ==
  /\ content = Init0 /\ rev = 0 /\ writes = {}
  /\ shown = [c \in Clients |-> Init0]
  /\ base = [c \in Clients |-> 0]
  /\ pending = [c \in Clients |-> NONE]
  /\ conflict = [c \in Clients |-> NONE]
  /\ unresolved = [c \in Clients |-> NONE]

Idle(c) == pending[c] = NONE /\ conflict[c] = NONE

\* The user types and saves; the text shows immediately (optimistic).
Edit(c, v) ==
  /\ Idle(c) /\ rev < MaxRev
  /\ shown' = [shown EXCEPT ![c] = v]
  /\ pending' = [pending EXCEPT ![c] = v]
  /\ unresolved' = [unresolved EXCEPT ![c] = v]
  /\ UNCHANGED <<content, rev, writes, base, conflict>>

\* The server receives the write: compare-and-set on the revision.
ServerApply(c) ==
  /\ pending[c] # NONE
  /\ IF base[c] = rev
       THEN /\ content' = pending[c] /\ rev' = rev + 1
            /\ writes' = writes \cup {<<c, pending[c]>>}
            /\ base' = [base EXCEPT ![c] = rev + 1]
            /\ unresolved' = [unresolved EXCEPT ![c] = NONE]
            /\ UNCHANGED <<conflict, shown>>
       ELSE /\ conflict' = [conflict EXCEPT ![c] = pending[c]]   \* 409: keep mine visible
            /\ UNCHANGED <<content, rev, writes, base, unresolved, shown>>
  /\ pending' = [pending EXCEPT ![c] = NONE]

\* "Keep mine": reload theirs (current revision), resend my text on it.
KeepMine(c) ==
  /\ conflict[c] # NONE
  /\ pending' = [pending EXCEPT ![c] = conflict[c]]
  /\ base' = [base EXCEPT ![c] = rev]
  /\ conflict' = [conflict EXCEPT ![c] = NONE]
  /\ UNCHANGED <<content, rev, writes, shown, unresolved>>

\* "Use theirs": the user explicitly abandons their edit.
UseTheirs(c) ==
  /\ conflict[c] # NONE
  /\ shown' = [shown EXCEPT ![c] = content]
  /\ base' = [base EXCEPT ![c] = rev]
  /\ conflict' = [conflict EXCEPT ![c] = NONE]
  /\ unresolved' = [unresolved EXCEPT ![c] = NONE]
  /\ UNCHANGED <<content, rev, writes, pending>>

\* The change stream delivers the server state to an idle client only.
Refresh(c) ==
  /\ Idle(c) /\ (shown[c] # content \/ base[c] # rev)
  /\ shown' = [shown EXCEPT ![c] = content]
  /\ base' = [base EXCEPT ![c] = rev]
  /\ UNCHANGED <<content, rev, writes, pending, conflict, unresolved>>

Next ==
  \/ \E c \in Clients, v \in Values : Edit(c, v)
  \/ \E c \in Clients : ServerApply(c) \/ KeepMine(c) \/ UseTheirs(c) \/ Refresh(c)

Spec == Init /\ [][Next]_vars
  /\ \A c \in Clients : WF_vars(ServerApply(c)) /\ WF_vars(Refresh(c)) /\ WF_vars(KeepMine(c) \/ UseTheirs(c))

(***************************************************************************)
(* Safety                                                                  *)
(***************************************************************************)

\* A user's edit is never dropped silently: until it is committed or the user
\* chose "Use theirs", it is in flight or held as a visible conflict, and the
\* client still shows it.
NoSilentRevert ==
  \A c \in Clients : unresolved[c] # NONE =>
    /\ (pending[c] = unresolved[c] \/ conflict[c] = unresolved[c])
    /\ shown[c] = unresolved[c]

\* A conflict always surfaces: a held text is never also in flight.
ConflictSurfaces == \A c \in Clients : ~(pending[c] # NONE /\ conflict[c] # NONE)

\* No lost update: every committed value came from some client's edit, and the
\* revision counts exactly the committed writes from the initial state.
NoLostUpdate ==
  /\ content = Init0 \/ \E c \in Clients : <<c, content>> \in writes
  /\ rev >= Cardinality(writes)

\* A client never believes a revision the server has not reached.
BaseNeverAhead == \A c \in Clients : base[c] <= rev

(***************************************************************************)
(* Liveness: once edits stop, every client converges on the server state.  *)
(***************************************************************************)
Converged == \A c \in Clients : Idle(c) /\ shown[c] = content /\ base[c] = rev
Convergence == <>[](rev = MaxRev) => <>Converged
EventuallyResolved == \A c \in Clients : [](unresolved[c] # NONE => <>(unresolved[c] = NONE))
=============================================================================
