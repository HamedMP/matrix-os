---------------------------- MODULE EventFanOut ----------------------------
(*
 * Spec 2773 S5 event fan-out across surfaces (quality bar §9; WS-2 owns, WS-3 consumes).
 * EventStream.tla checks one producer and one log. This model adds what makes ordering hard:
 *   - several producers submit concurrently; the computer serializes them into ONE order;
 *   - every surface (Studio, Desktop, Electron, CLI, MCP) subscribes on its own socket, which
 *     can lose a frame, repeat a frame, or drop at any time;
 *   - the replay window loses old events by count (Window) and by age (Expire);
 *   - the computer can restart: a new epoch, seq starts again at 1, the window is empty.
 *
 * The unit is one owner operation stream on one computer. S5 gives each domain its sequence.
 * Order, Expire, and Since mirror append, prune, and since in contracts/src/public-api/stream.ts.
 * Reconnect models the gateway's replay (or resync_required) before live frames.
 * A first open without a cursor receives the head watermark instead. If that first
 * socket drops without a watermark, reconnect goes through the snapshot path.
 * Receive and SnapshotDone mirror subscribeWithResume in client/src/subscribe.ts. A crash drops
 * the sockets. An epoch change with an open socket exercises the client's frame-level check.
 * Lose abstracts a missing frame (including an SSE block skipped on JSON syntax error).
 * Recycle abstracts the connection deadline in client/src/stream-sse.ts: even if no later
 * frame exposes a loss, the socket eventually closes and the client retries from its cursor.
 * Heartbeats do not advance that cursor. Timing, auth refusal, and payload validation are
 * outside the model. Cursors are well-formed <<epoch, seq>> pairs ("<epoch>.<seq>").
 *
 * The history is the domain's committed order, a reference for the model. The replay window
 * is in memory and resets on restart. A snapshot projects the committed prefix and a matching
 * watermark atomically. Clients start either with an empty snapshot at epoch 1, seq 0,
 * or with no cursor. For the latter, view includes the baseline prefix through the
 * initial head for purposes of ordering, even though no history is sent on the wire.
 * Later appends can land between a snapshot and the reopen.
 *
 * EventFanOut.cfg checks ordering, replay rejection and gap recovery across interleavings.
 * EventFanOut-live.cfg checks convergence with fair reads, retries, snapshot completion and
 * recycling, and finitely many faults, appends, and restarts.
 *
 * Mutation check: Rule picks the rules. "correct" models S5; every other value is one
 * deliberate bug that TLC must catch. Their configs are in models/mutants/ (outside the CI
 * glob, because they must fail) and the recorded results are in models/mutants/README.md.
 *)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS
  Producers,    \* the writers (a terminal, a chat, a file watcher...)
  Clients,      \* the surfaces
  MaxEvents,    \* bound: events submitted in one run
  Window,       \* the replay window holds at most this many events (maxEvents in the code)
  MaxEpochs,    \* bound: the computer starts at most this many times
  Rule,         \* "correct" or one deliberate bug
  LimitFaults,  \* TRUE: at most MaxFaults injected socket faults (liveness runs)
  MaxFaults

Rules == {
  "correct",
  \* client bugs (subscribe.ts)
  "skip_gap",             \* delivers a frame past a gap instead of resyncing
  "ignore_epoch",         \* compares seq only, so another epoch's frame looks like its own
  "keep_repeats",         \* delivers a frame at or below its cursor again
  "ignore_resync",        \* stays on the socket after resync_required
  "stale_resume",         \* refetches the snapshot but resumes from its old cursor
  "no_reopen",            \* refetches the snapshot but never opens a socket again (liveness only)
  \* server bugs (stream.ts)
  "server_ignore_epoch",  \* since() serves a cursor from another epoch
  "ignore_window",        \* since() serves a cursor older than the window with what is left
  \* bugs in what the model assumes of the producer side
  "producer_lifo",        \* the serializer takes a producer's newest pending event first
  "volatile_tail"         \* an event is fanned out before it is durable; a restart loses it
}
ASSUME Rule \in Rules
ASSUME Window \in Nat \ {0} /\ MaxEvents \in Nat /\ MaxEpochs \in Nat \ {0}
ASSUME LimitFaults \in BOOLEAN /\ MaxFaults \in Nat

VARIABLES
  pending,    \* pending[p]: p's submitted events the computer has not ordered yet (p's own counts, oldest first)
  sent,       \* sent[p]: how many events p has submitted
  log,        \* the one order: a sequence of [p |-> producer, n |-> that producer's count]
  epoch,      \* the current epoch, 1..MaxEpochs
  start,      \* start[e]: the log index of seq 1 of epoch e
  dropped,    \* droppedThrough: the newest seq of this epoch that left the replay window
  view,       \* view[c]: the event identities surface c has shown, in order
  cursor,     \* cursor[c]: <<epoch, seq>> of the last event c delivered, or of its last snapshot
  inbox,      \* inbox[c]: frames in flight on c's socket, including any resync_required
  phase,      \* phase[c]: "cold" (first open pending), "live" (socket open), "down" (waiting to reconnect), "resync" (snapshot in flight)
  lossy,      \* lossy[c]: this socket lost a frame
  faults      \* socket faults so far (only counted when LimitFaults)

server == <<pending, sent, log, epoch, start, dropped>>
vars == <<pending, sent, log, epoch, start, dropped, view, cursor, inbox, phase, lossy, faults>>

NoCursor == <<0, 0>>
HeadFrame(e, s) == [kind |-> "head", e |-> e, s |-> s, event |-> "head"]
Resync == [kind |-> "resync", e |-> 0, s |-> 0, event |-> "resync"]
Frame(e, s, event) == [kind |-> "event", e |-> e, s |-> s, event |-> event]

\* The log index of seq s of epoch e, and the newest seq of the current epoch.
IndexOf(e, s) == start[e] + s - 1
HeadSeq == (Len(log) + 1) - start[epoch]

RECURSIVE Sum(_, _)
Sum(f, S) == IF S = {} THEN 0 ELSE LET x == CHOOSE y \in S : TRUE IN f[x] + Sum(f, S \ {x})
Submitted == Sum(sent, Producers)

\* A socket fault spends the budget when there is one.
Fault == IF LimitFaults THEN faults < MaxFaults /\ faults' = faults + 1 ELSE UNCHANGED faults

Init ==
  /\ pending = [p \in Producers |-> <<>>]
  /\ sent = [p \in Producers |-> 0]
  /\ log = <<>>
  /\ epoch = 1
  /\ start = [e \in 1..MaxEpochs |-> 1]
  /\ dropped = 0
  /\ view = [c \in Clients |-> <<>>]
  /\ inbox = [c \in Clients |-> <<>>]
  /\ \E initial \in {"cold", "down"} :
       /\ phase = [c \in Clients |-> initial]
       /\ cursor = [c \in Clients |-> IF initial = "cold" THEN NoCursor ELSE <<1, 0>>]
  /\ lossy = [c \in Clients |-> FALSE]
  /\ faults = 0

----------------------------------------------------------------------------
\* The producers and the computer.

Submit(p) ==
  /\ Submitted < MaxEvents
  /\ sent' = [sent EXCEPT ![p] = @ + 1]
  /\ pending' = [pending EXCEPT ![p] = Append(@, sent[p] + 1)]
  /\ UNCHANGED <<log, epoch, start, dropped, view, cursor, inbox, phase, lossy, faults>>

\* The computer puts p's oldest pending event into the one order (append), prunes the window
\* by count, and sends the frame to every open socket.
Order(p) ==
  /\ pending[p] /= <<>>
  /\ LET k == IF Rule = "producer_lifo" THEN Len(pending[p]) ELSE 1
         s == HeadSeq + 1
         event == [p |-> p, n |-> pending[p][k]]
     IN /\ log' = Append(log, event)
        /\ pending' = [pending EXCEPT ![p] = SubSeq(@, 1, k - 1) \o SubSeq(@, k + 1, Len(@))]
        /\ dropped' = IF s > dropped + Window THEN s - Window ELSE dropped
        /\ inbox' = [c \in Clients |-> IF phase[c] = "live" THEN Append(inbox[c], Frame(epoch, s, event)) ELSE inbox[c]]
  /\ UNCHANGED <<sent, epoch, start, view, cursor, phase, lossy, faults>>

\* The oldest event still in the window gets too old (maxAgeMs).
Expire ==
  /\ dropped < HeadSeq
  /\ dropped' = dropped + 1
  /\ UNCHANGED <<pending, sent, log, epoch, start, view, cursor, inbox, phase, lossy, faults>>

\* A new epoch: seq starts again at 1 and the window is empty. Either the whole computer
\* restarts and every socket drops, or one domain replaces its log and the sockets stay open.
Restart(socketsDrop) ==
  /\ epoch < MaxEpochs
  /\ epoch' = epoch + 1
  /\ log' = IF Rule = "volatile_tail" /\ log /= <<>> THEN SubSeq(log, 1, Len(log) - 1) ELSE log
  /\ start' = [start EXCEPT ![epoch + 1] = Len(log') + 1]
  /\ dropped' = 0
  /\ IF socketsDrop
     THEN /\ phase' = [c \in Clients |-> IF phase[c] = "live" THEN "down" ELSE phase[c]]
          /\ inbox' = [c \in Clients |-> <<>>]
          /\ lossy' = [c \in Clients |-> FALSE]
     ELSE UNCHANGED <<phase, inbox, lossy>>
  /\ UNCHANGED <<pending, sent, view, cursor, faults>>

\* since(after): the frames a socket opened with cursor <<ce, cs>> starts with.
Since(ce, cs) ==
  LET otherEpoch == ce /= epoch /\ Rule /= "server_ignore_epoch"
      tooOld == cs < HeadSeq /\ cs < dropped /\ Rule /= "ignore_window"
      from == IF cs > dropped THEN cs ELSE dropped     \* the window holds dropped+1 .. HeadSeq
  IN IF otherEpoch \/ cs > HeadSeq \/ tooOld THEN <<Resync>>
     ELSE IF from >= HeadSeq THEN <<>>
     ELSE [i \in 1..(HeadSeq - from) |-> Frame(epoch, from + i, log[IndexOf(epoch, from + i)])]

----------------------------------------------------------------------------
\* The sockets.

Lose(c) ==
  /\ phase[c] = "live" /\ inbox[c] /= <<>>
  /\ Fault
  /\ inbox' = [inbox EXCEPT ![c] = Tail(@)]
  /\ lossy' = [lossy EXCEPT ![c] = TRUE]
  /\ UNCHANGED <<server, view, cursor, phase>>

\* The next frame arrives twice (once more is enough to test the repeat rule).
Duplicate(c) ==
  /\ phase[c] = "live" /\ inbox[c] /= <<>>
  /\ IF Len(inbox[c]) = 1 THEN TRUE ELSE inbox[c][2] /= Head(inbox[c])
  /\ Fault
  /\ inbox' = [inbox EXCEPT ![c] = <<Head(@)>> \o @]
  /\ UNCHANGED <<server, view, cursor, phase, lossy>>

Disconnect(c) ==
  /\ phase[c] = "live"
  /\ phase' = [phase EXCEPT ![c] = "down"]
  /\ inbox' = [inbox EXCEPT ![c] = <<>>]
  /\ lossy' = [lossy EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<server, view, cursor>>

Drop(c) == Disconnect(c) /\ Fault

\* Model the deadline where it matters to recovery. Healthy socket renewals
\* have the same resume path and no effect on a caught-up consumer.
Recycle(c) ==
  /\ inbox[c] = <<>> /\ (lossy[c] \/ cursor[c][1] /= epoch)
  /\ Disconnect(c)
  /\ UNCHANGED faults

\* A first cursorless socket receives the head. A cursorless retry must refresh
\* the snapshot before resuming so it cannot start live past a missed change.
Reconnect(c) ==
  /\ phase[c] \in {"cold", "down"}
  /\ LET cold == phase[c] = "cold"
         needsSnapshot == ~cold /\ cursor[c] = NoCursor
     IN /\ phase' = [phase EXCEPT ![c] = IF needsSnapshot THEN "resync" ELSE "live"]
        /\ inbox' = [inbox EXCEPT ![c] =
             IF cold THEN <<HeadFrame(epoch, HeadSeq)>>
             ELSE IF needsSnapshot THEN <<>>
             ELSE Since(cursor[c][1], cursor[c][2])]
  /\ UNCHANGED <<server, view, cursor, lossy, faults>>

----------------------------------------------------------------------------
\* The client's rules for one frame (onFrame in subscribeWithResume).

Deliver(c, f) ==
  /\ view' = [view EXCEPT ![c] = Append(@, f.event)]
  /\ cursor' = [cursor EXCEPT ![c] = <<f.e, f.s>>]
  /\ inbox' = [inbox EXCEPT ![c] = Tail(@)]
  /\ UNCHANGED <<phase, lossy>>

Discard(c) ==
  /\ inbox' = [inbox EXCEPT ![c] = Tail(@)]
  /\ UNCHANGED <<view, cursor, phase, lossy>>

\* Drop the socket and refetch the snapshot.
StartResync(c) ==
  /\ phase' = [phase EXCEPT ![c] = "resync"]
  /\ inbox' = [inbox EXCEPT ![c] = <<>>]
  /\ lossy' = [lossy EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<view, cursor>>

Receive(c) ==
  /\ phase[c] = "live" /\ inbox[c] /= <<>>
  /\ LET f == Head(inbox[c])
         sameEpoch == f.e = cursor[c][1] \/ Rule = "ignore_epoch"
         repeat == sameEpoch /\ f.s <= cursor[c][2]
         deliver == \/ sameEpoch /\ f.s = cursor[c][2] + 1
                    \/ Rule = "skip_gap" /\ sameEpoch /\ f.s > cursor[c][2] + 1
                    \/ Rule = "keep_repeats" /\ repeat
     IN IF f.kind = "resync" THEN (IF Rule = "ignore_resync" THEN Discard(c) ELSE StartResync(c))
        ELSE IF f.kind = "head" THEN
          IF cursor[c] /= NoCursor THEN Discard(c)
          ELSE /\ cursor' = [cursor EXCEPT ![c] = <<f.e, f.s>>]
               /\ view' = [view EXCEPT ![c] = SubSeq(log, 1, IndexOf(f.e, f.s))]
               /\ inbox' = [inbox EXCEPT ![c] = Tail(@)]
               /\ UNCHANGED <<phase, lossy>>
        ELSE IF cursor[c] = NoCursor THEN StartResync(c)
        ELSE IF deliver THEN Deliver(c, f)
        ELSE IF repeat THEN Discard(c)
        ELSE StartResync(c)                    \* a skipped seq or another epoch: never deliver past it
  /\ UNCHANGED <<server, faults>>

\* The snapshot arrives: the current state and its cursor. The client then reconnects from it.
SnapshotDone(c) ==
  /\ phase[c] = "resync"
  /\ view' = [view EXCEPT ![c] = log]
  /\ cursor' = [cursor EXCEPT ![c] = IF Rule = "stale_resume" THEN @ ELSE <<epoch, HeadSeq>>]
  /\ phase' = [phase EXCEPT ![c] = IF Rule = "no_reopen" THEN "resync" ELSE "down"]
  /\ UNCHANGED <<server, inbox, lossy, faults>>

----------------------------------------------------------------------------
Next ==
  \/ \E p \in Producers : Submit(p) \/ Order(p)
  \/ Expire
  \/ \E socketsDrop \in BOOLEAN : Restart(socketsDrop)
  \/ \E c \in Clients : Lose(c) \/ Duplicate(c) \/ Drop(c) \/ Recycle(c)
                         \/ Reconnect(c) \/ Receive(c) \/ SnapshotDone(c)

Spec == Init /\ [][Next]_vars

\* Producers finish what they started, the computer orders it, and a surface keeps reading,
\* reconnecting and refetching. Socket faults are not fair: they are bounded by LimitFaults.
Fairness ==
  /\ \A p \in Producers : WF_vars(Submit(p)) /\ WF_vars(Order(p))
  /\ \A c \in Clients : WF_vars(Receive(c)) /\ WF_vars(Reconnect(c))
                         /\ WF_vars(SnapshotDone(c)) /\ WF_vars(Recycle(c))
LiveSpec == Spec /\ Fairness

Symmetry == Permutations(Producers) \cup Permutations(Clients)

----------------------------------------------------------------------------
Events == [p : Producers, n : 1..MaxEvents]
Frames == [kind : {"event"}, e : 1..MaxEpochs, s : 1..MaxEvents, event : Events]
          \cup [kind : {"head"}, e : 1..MaxEpochs, s : 0..MaxEvents, event : {"head"}] \cup {Resync}

TypeOK ==
  /\ pending \in [Producers -> Seq(1..MaxEvents)]
  /\ sent \in [Producers -> 0..MaxEvents]
  /\ log \in Seq(Events) /\ Len(log) <= MaxEvents
  /\ epoch \in 1..MaxEpochs
  /\ start \in [1..MaxEpochs -> 1..(MaxEvents + 1)]
  /\ dropped \in 0..HeadSeq
  /\ view \in [Clients -> Seq(Events)]
  /\ cursor \in [Clients -> ((1..MaxEpochs) \X (0..MaxEvents)) \cup {NoCursor}]
  /\ inbox \in [Clients -> Seq(Frames)]
  /\ phase \in [Clients -> {"cold", "live", "down", "resync"}]
  /\ lossy \in [Clients -> BOOLEAN]
  /\ faults \in 0..MaxFaults
  /\ \A c \in Clients : phase[c] /= "live" => inbox[c] = <<>> /\ ~lossy[c]

\* One order: a surface shows exactly the first n events, in order. Nothing skipped, nothing twice.
ViewIsPrefixOfOrder ==
  \A c \in Clients : Len(view[c]) <= Len(log) /\ view[c] = SubSeq(log, 1, Len(view[c]))

\* Linearizable fan-out: of any two surfaces, one shows a prefix of what the other shows.
SurfacesAgree ==
  \A c, d \in Clients :
    \A i \in 1..Len(view[c]) : i <= Len(view[d]) => view[c][i] = view[d][i]

\* The one order keeps each producer's events in the order it submitted them.
ProducerFifo ==
  \A i, j \in 1..Len(log) : (i < j /\ log[i].p = log[j].p) => log[i].n < log[j].n

\* A surface never shows an event, or holds a cursor to one, that the computer has not ordered.
NoPhantom ==
  \A c \in Clients :
    /\ \A i \in 1..Len(view[c]) : \E j \in 1..Len(log) : view[c][i] = log[j]
    /\ cursor[c][1] = epoch => cursor[c][2] <= HeadSeq

\* Never left behind: a surface whose socket is open, drained and lost nothing shows everything.
\* Without this the prefix invariants would pass for a client that delivers nothing.
CleanSocketCaughtUp ==
  \A c \in Clients : (phase[c] = "live" /\ inbox[c] = <<>> /\ ~lossy[c]) => view[c] = log

\* Opening on a rejected cursor must send the resync marker first. A valid
\* cursor must get exactly the remaining suffix, including an empty suffix at head.
ReplayMatchesCursor ==
  [][\A c \in Clients :
    /\ (phase[c] = "cold" /\ phase'[c] = "live") => inbox'[c] = <<HeadFrame(epoch, HeadSeq)>>
    /\ (phase[c] = "down" /\ cursor[c] = NoCursor) => phase'[c] /= "live"
    /\ (phase[c] = "down" /\ phase'[c] = "live") =>
      LET ce == cursor[c][1]
          cs == cursor[c][2]
      IN IF ce = epoch /\ cs \in dropped..HeadSeq
         THEN inbox'[c] = [i \in 1..(HeadSeq - cs) |-> Frame(epoch, cs + i, log[IndexOf(epoch, cs + i)])]
         ELSE inbox'[c] = <<Resync>>]_vars

\* A received discontinuity must leave the visible prefix and cursor intact
\* and request a snapshot. Detection is observable before another frame arrives.
GapRequiresResync ==
  [][\A c \in Clients :
    IF phase[c] = "live" /\ inbox[c] /= <<>> /\ Receive(c)
    THEN LET f == Head(inbox[c])
         IN (f.kind /= "head" /\ (f.kind = "resync" \/ f.e /= cursor[c][1] \/ f.s > cursor[c][2] + 1)) =>
              phase'[c] = "resync" /\ view'[c] = view[c] /\ cursor'[c] = cursor[c]
    ELSE TRUE]_vars

\* A surface never goes back in time.
MonotonicViews == [][\A c \in Clients : Len(view'[c]) >= Len(view[c])]_vars

\* Once faults stop, every surface is connected and shows everything.
EventuallyConsistent ==
  <>[](\A c \in Clients : phase[c] = "live" /\ view[c] = log /\ cursor[c] = <<epoch, HeadSeq>>)
=============================================================================
