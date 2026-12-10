------------------------------ MODULE DictationAdmission ------------------------------
EXTENDS FiniteSets, Naturals

CONSTANTS Owners, Tickets, PerOwner, PerGateway
VARIABLES issuedTo, leasedTo, consumed, claims, accepting

None == "none"
vars == <<issuedTo, leasedTo, consumed, claims, accepting>>
Active == {t \in Tickets : leasedTo[t] # None}
OwnedBy(o) == {t \in Active : leasedTo[t] = o}
Pending(t) == issuedTo[t] \in Owners /\ t \notin consumed

Init ==
  /\ issuedTo = [t \in Tickets |-> None]
  /\ leasedTo = [t \in Tickets |-> None]
  /\ consumed = {}
  /\ claims = [t \in Tickets |-> 0]
  /\ accepting = TRUE

Issue(t, o) ==
  /\ accepting /\ issuedTo[t] = None
  /\ issuedTo' = [issuedTo EXCEPT ![t] = o]
  /\ UNCHANGED <<leasedTo, consumed, claims, accepting>>

\* Redeeming a valid ticket consumes it even when the gateway is full.
\* Foreign or spent tickets leave state untouched.
Claim(t, o) ==
  /\ accepting /\ Pending(t) /\ issuedTo[t] = o
  /\ consumed' = consumed \cup {t}
  /\ IF Cardinality(Active) < PerGateway /\ Cardinality(OwnedBy(o)) < PerOwner
       THEN /\ leasedTo' = [leasedTo EXCEPT ![t] = o]
            /\ claims' = [claims EXCEPT ![t] = @ + 1]
       ELSE UNCHANGED <<leasedTo, claims>>
  /\ UNCHANGED <<issuedTo, accepting>>

\* Ticket TTL and bounded-store eviction both invalidate pending tickets.
Expire(t) ==
  /\ Pending(t)
  /\ consumed' = consumed \cup {t}
  /\ UNCHANGED <<issuedTo, leasedTo, claims, accepting>>

\* A finished, disconnected or timed-out socket frees capacity.
Release(t) ==
  /\ t \in Active
  /\ leasedTo' = [leasedTo EXCEPT ![t] = None]
  /\ UNCHANGED <<issuedTo, consumed, claims, accepting>>

Shutdown ==
  /\ accepting
  /\ accepting' = FALSE
  /\ consumed' = {t \in Tickets : issuedTo[t] # None}
  /\ leasedTo' = [t \in Tickets |-> None]
  /\ UNCHANGED <<issuedTo, claims>>

Next ==
  \/ \E t \in Tickets, o \in Owners : Issue(t, o) \/ Claim(t, o)
  \/ \E t \in Tickets : Expire(t) \/ Release(t)
  \/ Shutdown

Spec == Init /\ [][Next]_vars
TypeOK ==
  /\ issuedTo \in [Tickets -> Owners \cup {None}]
  /\ leasedTo \in [Tickets -> Owners \cup {None}]
  /\ consumed \subseteq Tickets
  /\ claims \in [Tickets -> 0..2]
  /\ accepting \in BOOLEAN
OwnerOnly == \A t \in Active : leasedTo[t] = issuedTo[t] /\ t \in consumed
SingleUse == \A t \in Tickets : claims[t] <= 1
Capacity == Cardinality(Active) <= PerGateway
            /\ \A o \in Owners : Cardinality(OwnedBy(o)) <= PerOwner
Drained == ~accepting => (Active = {} /\ \A t \in Tickets : ~Pending(t))
======================================================================================
