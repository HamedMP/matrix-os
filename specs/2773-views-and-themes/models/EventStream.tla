---------------------------- MODULE EventStream ----------------------------
(*
 * Spec 2773 S5 event stream fan-out (Studio v2 quality bar §9; owners WS-2, WS-3).
 * Mirrors createStreamReplayLog (contracts/public-api/stream.ts) and
 * subscribeWithResume (client/src/subscribe.ts):
 *   - the producer appends events with a rising seq; the server keeps a bounded window;
 *   - a live socket may lose a frame or deliver one twice; it may drop at any time;
 *   - a client delivers seq = last + 1, drops a repeat, and on a jump or a
 *     resync_required refetches the snapshot (the whole log so far) and resumes.
 * Checked: every surface's view is a prefix of the one server order (so no two
 * surfaces contradict each other), nothing is delivered twice or out of order,
 * and a gap is never skipped silently.
 *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Clients, MaxEvents, Window

VARIABLES
  log,        \* the server's full event order, 1..Len(log) (seqs)
  view,       \* view[c]: the seqs client c has shown, in order
  inbox,      \* inbox[c]: frames in flight to c (seq numbers, or 0 = resync_required)
  connected   \* connected[c]: c has a live socket

vars == <<log, view, inbox, connected>>

Last(c) == IF view[c] = <<>> THEN 0 ELSE view[c][Len(view[c])]
Oldest == IF Len(log) > Window THEN Len(log) - Window + 1 ELSE 1

Init ==
  /\ log = <<>>
  /\ view = [c \in Clients |-> <<>>]
  /\ inbox = [c \in Clients |-> <<>>]
  /\ connected = [c \in Clients |-> TRUE]

\* The producer appends; every live socket gets the frame.
Produce ==
  /\ Len(log) < MaxEvents
  /\ log' = Append(log, Len(log) + 1)
  /\ inbox' = [c \in Clients |-> IF connected[c] THEN Append(inbox[c], Len(log) + 1) ELSE inbox[c]]
  /\ UNCHANGED <<view, connected>>

\* A live frame is lost in flight.
Lose(c) ==
  /\ inbox[c] /= <<>>
  /\ inbox' = [inbox EXCEPT ![c] = Tail(inbox[c])]
  /\ UNCHANGED <<log, view, connected>>

\* A frame is delivered twice.
Duplicate(c) ==
  /\ inbox[c] /= <<>>
  /\ Len(inbox[c]) < MaxEvents + 2
  /\ inbox' = [inbox EXCEPT ![c] = <<Head(inbox[c])>> \o inbox[c]]
  /\ UNCHANGED <<log, view, connected>>

Drop(c) ==
  /\ connected[c]
  /\ connected' = [connected EXCEPT ![c] = FALSE]
  /\ inbox' = [inbox EXCEPT ![c] = <<>>]
  /\ UNCHANGED <<log, view>>

\* Reconnect with after = Last(c): replay the window, or one resync_required.
Reconnect(c) ==
  /\ ~connected[c]
  /\ connected' = [connected EXCEPT ![c] = TRUE]
  /\ inbox' = [inbox EXCEPT ![c] =
       IF Last(c) + 1 < Oldest /\ Last(c) < Len(log)
       THEN <<0>>
       ELSE [i \in 1..(Len(log) - Last(c)) |-> Last(c) + i]]
  /\ UNCHANGED <<log, view>>

\* The client's rules for one frame.
Receive(c) ==
  /\ inbox[c] /= <<>>
  /\ LET f == Head(inbox[c]) IN
       \/ /\ f = 0                                   \* resync_required: refetch the snapshot
          /\ view' = [view EXCEPT ![c] = log]
          /\ inbox' = [inbox EXCEPT ![c] = <<>>]
       \/ /\ f # 0 /\ f <= Last(c)                   \* a repeat: drop it
          /\ inbox' = [inbox EXCEPT ![c] = Tail(inbox[c])]
          /\ UNCHANGED view
       \/ /\ f = Last(c) + 1                         \* the next one: deliver it
          /\ view' = [view EXCEPT ![c] = Append(view[c], f)]
          /\ inbox' = [inbox EXCEPT ![c] = Tail(inbox[c])]
       \/ /\ f > Last(c) + 1                         \* a gap: snapshot, never skip
          /\ view' = [view EXCEPT ![c] = SubSeq(log, 1, f)]
          /\ inbox' = [inbox EXCEPT ![c] = Tail(inbox[c])]
  /\ UNCHANGED <<log, connected>>

Next ==
  \/ Produce
  \/ \E c \in Clients : Lose(c) \/ Duplicate(c) \/ Drop(c) \/ Reconnect(c) \/ Receive(c)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ log \in Seq(1..MaxEvents)
  /\ \A c \in Clients : view[c] \in Seq(1..MaxEvents)

\* One order: every view is a prefix of the server log, so two surfaces never contradict.
ViewIsPrefixOfLog == \A c \in Clients : Len(view[c]) <= Len(log) /\ view[c] = SubSeq(log, 1, Len(view[c]))

\* Nothing twice, nothing skipped: a view is exactly 1, 2, ..., n.
NoGapNoRepeat == \A c \in Clients : \A i \in 1..Len(view[c]) : view[c][i] = i
=============================================================================
