---------------------------- MODULE TerminalAttach ----------------------------
(***************************************************************************)
(* Spec 2772 / quality bar §9 (WS-1): herdr-core attach with DATA/CREDIT    *)
(* flow control and reconnect-from-cursor.                                 *)
(*                                                                         *)
(* A program writes output units into the core's history. The core sends  *)
(* them on one attach channel only while it holds credit. The viewer       *)
(* renders each unit and only then returns its credit (the adapter calls   *)
(* `consumed()` after `onData` returns). A channel can drop at any time:   *)
(* frames and credits in flight are lost. The viewer re-attaches from its  *)
(* cursor (the last unit it rendered) with a fresh credit window, and the  *)
(* core replays history from that cursor.                                  *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS MaxSeq,    \* output units the program writes
          Window,    \* credit window per attach
          MaxDrops   \* channel drops the environment may cause

VARIABLES produced,  \* units in the core's history (1..produced)
          sent,      \* highest unit the core put on the current channel
          inflight,  \* units on the wire, core -> viewer, in order
          credit,    \* units the core may still send on this channel
          credits,   \* CREDIT frames on the wire, viewer -> core
          rendered,  \* the viewer's cursor: highest unit rendered
          connected,
          drops

vars == <<produced, sent, inflight, credit, credits, rendered, connected, drops>>

Init ==
  /\ produced = 0 /\ sent = 0 /\ inflight = <<>>
  /\ credit = Window /\ credits = 0
  /\ rendered = 0 /\ connected = TRUE /\ drops = 0

Produce ==
  /\ produced < MaxSeq
  /\ produced' = produced + 1
  /\ UNCHANGED <<sent, inflight, credit, credits, rendered, connected, drops>>

Send ==
  /\ connected /\ credit > 0 /\ sent < produced
  /\ inflight' = Append(inflight, sent + 1)
  /\ sent' = sent + 1
  /\ credit' = credit - 1
  /\ UNCHANGED <<produced, credits, rendered, connected, drops>>

\* The viewer renders the next unit, then returns its credit.
Render ==
  /\ connected /\ inflight /= <<>>
  /\ rendered' = Head(inflight)
  /\ inflight' = Tail(inflight)
  /\ credits' = credits + 1
  /\ UNCHANGED <<produced, sent, credit, connected, drops>>

ReturnCredit ==
  /\ connected /\ credits > 0
  /\ credit' = credit + 1
  /\ credits' = credits - 1
  /\ UNCHANGED <<produced, sent, inflight, rendered, connected, drops>>

\* The line drops: everything in flight is lost.
Drop ==
  /\ connected /\ drops < MaxDrops
  /\ connected' = FALSE
  /\ inflight' = <<>> /\ credits' = 0 /\ credit' = 0
  /\ drops' = drops + 1
  /\ UNCHANGED <<produced, sent, rendered>>

\* Re-attach from the viewer's cursor with a fresh window; the core replays from there.
Reattach ==
  /\ ~connected
  /\ connected' = TRUE
  /\ sent' = rendered
  /\ credit' = Window
  /\ UNCHANGED <<produced, inflight, credits, rendered, drops>>

Next == Produce \/ Send \/ Render \/ ReturnCredit \/ Drop \/ Reattach

Spec == Init /\ [][Next]_vars
          /\ WF_vars(Produce) /\ WF_vars(Send) /\ WF_vars(Render)
          /\ WF_vars(ReturnCredit) /\ WF_vars(Reattach)

TypeOK ==
  /\ produced \in 0..MaxSeq /\ sent \in 0..MaxSeq /\ rendered \in 0..MaxSeq
  /\ credit \in 0..Window /\ credits \in 0..Window
  /\ connected \in BOOLEAN /\ drops \in 0..MaxDrops

\* Credit never negative, and while connected the window is conserved:
\* units in flight + credits in flight + credit held = Window.
CreditNeverNegative == credit >= 0
BoundedBuffers == connected => Len(inflight) + credits + credit = Window

\* No loss, no duplication: what is on the wire is exactly the units after the
\* viewer's cursor, in order, so each render is the next unit.
NoGapNoDuplicate == \A i \in 1..Len(inflight) : inflight[i] = rendered + i
RenderedNeverAhead == rendered <= sent /\ sent <= produced

\* Resume converges: once drops stop, the viewer renders everything written.
\* (The finished state has no step left; TLC's deadlock check is off and this
\* liveness property catches a real stall instead.)
Converges == <>[](rendered = MaxSeq)
==============================================================================
