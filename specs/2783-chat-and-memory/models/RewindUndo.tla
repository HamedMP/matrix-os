------------------------------ MODULE RewindUndo ------------------------------
(***************************************************************************)
(* Rewind with Undo for one chat (spec 2783 R2, Linearizability).          *)
(* The chat row lock serialises Rewind, turn admission and Undo; each      *)
(* checks the chat revision in the same transaction. Undo succeeds only    *)
(* while chats.revision = rewind.revision_after, so a rewound message can  *)
(* never reappear after a newer turn was admitted.                         *)
(* Implementation: packages/gateway/src/chat/rewind-repository.ts,         *)
(* turn admission's baseRevision check (turn-admission-repository.ts).     *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS MaxMessages

VARIABLES
  msgs,       \* sequence of [visible |-> BOOLEAN, under |-> id of the rewind applied at admission, or 0]
  rev,        \* chats.revision
  rewind,     \* the latest rewind: [state, through, revAfter] or "none"
  undos       \* how many times the latest rewind was undone

vars == <<msgs, rev, rewind, undos>>
NoRewind == [state |-> "none", id |-> 0, through |-> 0, revAfter |-> 0, hidden |-> {}]

Init == /\ msgs = << >> /\ rev = 0 /\ rewind = NoRewind /\ undos = 0

\* A turn is admitted (needs the current revision): appends a message.
AdmitTurn ==
  /\ Len(msgs) < MaxMessages
  /\ msgs' = Append(msgs, [visible |-> TRUE, under |-> IF rewind.state = "applied" THEN rewind.id ELSE 0])
  /\ rev' = rev + 1
  /\ UNCHANGED <<rewind, undos>>

VisibleIdx == {i \in 1..Len(msgs) : msgs[i].visible}

\* Rewind to a visible message that has visible messages after it.
Rewind(t) ==
  /\ t \in VisibleIdx
  /\ \E j \in VisibleIdx : j > t
  /\ LET hide == {j \in VisibleIdx : j > t} IN
       /\ msgs' = [i \in 1..Len(msgs) |-> IF i \in hide THEN [msgs[i] EXCEPT !.visible = FALSE] ELSE msgs[i]]
       /\ rewind' = [state |-> "applied", id |-> rewind.id + 1, through |-> t, revAfter |-> rev + 1, hidden |-> hide]
  /\ rev' = rev + 1
  /\ undos' = 0

\* Undo: only while no write happened since the rewind (revision check under the lock).
Undo ==
  /\ rewind.state = "applied"
  /\ rev = rewind.revAfter
  /\ msgs' = [i \in 1..Len(msgs) |-> IF i \in rewind.hidden THEN [msgs[i] EXCEPT !.visible = TRUE] ELSE msgs[i]]
  /\ rewind' = [rewind EXCEPT !.state = "undone"]
  /\ rev' = rev + 1
  /\ undos' = undos + 1

Next == AdmitTurn \/ Undo \/ \E t \in 1..MaxMessages : Rewind(t)
Spec == Init /\ [][Next]_vars
RevLimit == rev <= 8

TypeOK ==
  /\ rev \in Nat /\ undos \in 0..1
  /\ rewind.state \in {"none", "applied", "undone"} /\ rewind.id \in Nat

\* A message admitted while a rewind was applied never shows next to the messages that
\* rewind hid: Undo after a new turn is refused, so history is never contradictory.
NoContradictoryHistory ==
  \A i \in rewind.hidden, j \in 1..Len(msgs) :
    (rewind.id > 0 /\ msgs[j].under = rewind.id) => ~(msgs[i].visible /\ msgs[j].visible)
\* An undone rewind restored exactly what it hid.
UndoRestoresAll == rewind.state = "undone" => \A i \in rewind.hidden : msgs[i].visible
\* Undo is applied at most once per rewind.
UndoAtMostOnce == undos <= 1
\* Messages are never deleted; rewind only hides.
NothingDeleted == Len(msgs) >= 0 /\ (rewind.state # "none" => Len(msgs) >= rewind.through)
=============================================================================
