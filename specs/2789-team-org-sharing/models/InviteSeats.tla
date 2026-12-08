----------------------------- MODULE InviteSeats -----------------------------
EXTENDS Integers, FiniteSets

CONSTANTS People, EmailRecipient, PreMembers, MaxUses, MaxAttempts, OrgRoom, RequireApproval
ASSUME EmailRecipient \in People /\ EmailRecipient \notin PreMembers

\* Clerk versions index the original source observations. Delivery may repeat or arrive in
\* any order. Matrix owns link reservations and extras. Clerk owns admissions and email state.
VARIABLES linkOpen, joins, tries, clerkMembers, memberVersions, memberMirror,
          clerkInvite, inviteMirror
vars == <<linkOpen, joins, tries, clerkMembers, memberVersions, memberMirror, clerkInvite, inviteMirror>>

Waiting == {"approval", "ready", "inFlight", "reading"}
Held == {p \in People : joins[p] \in Waiting \cup {"joined"}}
Joined == {p \in People : joins[p] = "joined"}
Positions == clerkMembers \cup Held \cup (IF clerkInvite = "pending" THEN {EmailRecipient} ELSE {})

Init ==
  /\ linkOpen = TRUE
  /\ joins = [p \in People |-> "none"]
  /\ tries = [p \in People |-> 0]
  /\ clerkMembers = PreMembers
  /\ memberVersions = [p \in People |-> IF p \in PreMembers THEN 1 ELSE 0]
  /\ memberMirror = [p \in People |-> 0]
  /\ clerkInvite = "pending"
  /\ inviteMirror = [version |-> 0, state |-> "unknown"]

Reserve(p) ==
  /\ linkOpen /\ p \notin clerkMembers /\ joins[p] = "none"
  /\ Cardinality(Held) < MaxUses /\ Cardinality(Positions \cup {p}) <= OrgRoom
  /\ joins' = [joins EXCEPT ![p] = IF RequireApproval THEN "approval" ELSE "ready"]
  /\ UNCHANGED <<linkOpen, tries, clerkMembers, memberVersions, memberMirror, clerkInvite, inviteMirror>>

Decide(p, approved) ==
  /\ joins[p] = "approval" /\ linkOpen
  /\ joins' = [joins EXCEPT ![p] = IF approved THEN "ready" ELSE "failed"]
  /\ UNCHANGED <<linkOpen, tries, clerkMembers, memberVersions, memberMirror, clerkInvite, inviteMirror>>

CallClerk(p) ==
  /\ linkOpen /\ joins[p] = "ready" /\ tries[p] < MaxAttempts
  /\ joins' = [joins EXCEPT ![p] = "inFlight"]
  /\ tries' = [tries EXCEPT ![p] = @ + 1]
  /\ UNCHANGED <<linkOpen, clerkMembers, memberVersions, memberMirror, clerkInvite, inviteMirror>>

\* Even after Matrix revokes the link, an already dispatched Clerk request may succeed.
ClerkAnswers(p, succeeds) ==
  /\ joins[p] = "inFlight"
  /\ clerkMembers' = IF succeeds THEN clerkMembers \cup {p} ELSE clerkMembers
  /\ memberVersions' = IF succeeds /\ p \notin clerkMembers THEN [memberVersions EXCEPT ![p] = 1] ELSE memberVersions
  /\ joins' = [joins EXCEPT ![p] = "reading"]
  /\ UNCHANGED <<linkOpen, tries, memberMirror, clerkInvite, inviteMirror>>

ReadClerk(p) ==
  /\ joins[p] = "reading" \/ (~linkOpen /\ joins[p] = "ready")
  /\ joins' = [joins EXCEPT ![p] = IF p \in clerkMembers THEN "joined"
                                   ELSE IF linkOpen /\ tries[p] < MaxAttempts THEN "ready" ELSE "failed"]
  /\ UNCHANGED <<linkOpen, tries, clerkMembers, memberVersions, memberMirror, clerkInvite, inviteMirror>>

RevokeLink ==
  /\ linkOpen
  /\ linkOpen' = FALSE
  /\ joins' = [p \in People |-> IF joins[p] = "approval" THEN "failed" ELSE joins[p]]
  /\ UNCHANGED <<tries, clerkMembers, memberVersions, memberMirror, clerkInvite, inviteMirror>>

ClerkEndsInvitation(accept) ==
  /\ clerkInvite = "pending"
  /\ clerkInvite' = IF accept THEN "accepted" ELSE "revoked"
  /\ clerkMembers' = IF accept THEN clerkMembers \cup {EmailRecipient} ELSE clerkMembers
  /\ memberVersions' = IF accept /\ EmailRecipient \notin clerkMembers
                         THEN [memberVersions EXCEPT ![EmailRecipient] = 1] ELSE memberVersions
  /\ UNCHANGED <<linkOpen, joins, tries, memberMirror, inviteMirror>>

ClerkUpdates(p) ==
  /\ memberVersions[p] = 1
  /\ memberVersions' = [memberVersions EXCEPT ![p] = 2]
  /\ UNCHANGED <<linkOpen, joins, tries, clerkMembers, memberMirror, clerkInvite, inviteMirror>>

DeliverMembership(p, version) ==
  /\ version \in 1..memberVersions[p]
  /\ memberMirror' = [memberMirror EXCEPT ![p] = IF version > @ THEN version ELSE @]
  /\ UNCHANGED <<linkOpen, joins, tries, clerkMembers, memberVersions, clerkInvite, inviteMirror>>

DeliverInvitation(version) ==
  /\ version \in 1..(IF clerkInvite = "pending" THEN 1 ELSE 2)
  /\ inviteMirror' = IF version > inviteMirror.version
                    THEN [version |-> version, state |-> IF version = 1 THEN "pending" ELSE clerkInvite]
                    ELSE inviteMirror
  /\ UNCHANGED <<linkOpen, joins, tries, clerkMembers, memberVersions, memberMirror, clerkInvite>>

Next ==
  \/ RevokeLink
  \/ \E accept \in BOOLEAN : ClerkEndsInvitation(accept)
  \/ \E p \in People :
       \/ Reserve(p) \/ CallClerk(p) \/ ReadClerk(p) \/ ClerkUpdates(p)
       \/ \E ok \in BOOLEAN : Decide(p, ok) \/ ClerkAnswers(p, ok)
       \/ \E v \in 1..2 : DeliverMembership(p, v)
  \/ \E v \in 1..2 : DeliverInvitation(v)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ linkOpen \in BOOLEAN
  /\ joins \in [People -> {"none", "approval", "ready", "inFlight", "reading", "joined", "failed"}]
  /\ tries \in [People -> 0..MaxAttempts]
  /\ memberVersions \in [People -> 0..2] /\ memberMirror \in [People -> 0..2]
  /\ clerkMembers \subseteq People
  /\ inviteMirror.version \in 0..2
  /\ clerkInvite \in {"pending", "accepted", "revoked"}

NoOverbooking == Cardinality(Held) <= MaxUses /\ Cardinality(Positions) <= OrgRoom
OnlyClerkMembers == Joined \subseteq clerkMembers /\ PreMembers \subseteq clerkMembers
MirrorOnlyClerkMembers ==
  \A p \in People : memberMirror[p] <= memberVersions[p] /\ (memberMirror[p] > 0 => p \in clerkMembers)
TerminalInvitationIsAuthoritative ==
  /\ (inviteMirror.version = 2 => inviteMirror.state = clerkInvite /\ clerkInvite # "pending")
  /\ (inviteMirror.version = 1 => inviteMirror.state = "pending")
  /\ (clerkInvite = "accepted" => EmailRecipient \in clerkMembers)

NoAutomaticRemoval == [][clerkMembers \subseteq clerkMembers']_vars
MirrorsNeverRewind == [][
  inviteMirror.version' >= inviteMirror.version
  /\ (\A p \in People : memberMirror'[p] >= memberMirror[p])
]_vars
RevokedLinksDispatchNothing == [][~linkOpen => tries' = tries]_vars
=============================================================================
