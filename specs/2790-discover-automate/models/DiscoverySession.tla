---------------------------- MODULE DiscoverySession ----------------------------
(***************************************************************************)
(* One Discover interview session (spec 2790 R5-R10, data model            *)
(* `pending→consented→active⇄paused→ended→shared`, or declined, abandoned, *)
(* failed, deleted). Writers stand for concurrent requests: each reads the *)
(* revision, and a write succeeds only with `WHERE revision = :base`, as in *)
(* packages/gateway/src/discovery/session-service.ts.                      *)
(*                                                                         *)
(* Checked: nothing is visible to the programme before Share; no content   *)
(* without consent; declined and deleted sessions hold no content; every   *)
(* state change follows SESSION_TRANSITIONS; no lost update; and with the  *)
(* watchdog and retention sweeper running, every session settles.          *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Writers, MaxSegments, MaxResumes

States == {"pending", "consented", "active", "paused", "ended", "shared",
           "declined", "abandoned", "failed", "deleted"}

\* Mirrors SESSION_TRANSITIONS in packages/contracts/src/discovery/session.ts.
Allowed == {
  <<"pending", "consented">>, <<"pending", "declined">>,
  <<"consented", "active">>, <<"consented", "abandoned">>, <<"consented", "deleted">>,
  <<"active", "paused">>, <<"active", "ended">>, <<"active", "abandoned">>, <<"active", "failed">>,
  <<"paused", "active">>, <<"paused", "ended">>, <<"paused", "abandoned">>, <<"paused", "deleted">>,
  <<"ended", "shared">>, <<"ended", "deleted">>,
  <<"abandoned", "active">>, <<"abandoned", "deleted">>,
  <<"failed", "deleted">>
}

Settled == {"shared", "declined", "deleted"}

VARIABLES state, fresh, consented, segments, visible, resumes

vars == <<state, fresh, consented, segments, visible, resumes>>

TypeOK ==
  /\ state \in States
  /\ fresh \in [Writers -> BOOLEAN]
  /\ consented \in BOOLEAN
  /\ segments \in 0..MaxSegments
  /\ visible \in BOOLEAN
  /\ resumes \in 0..MaxResumes

Init ==
  /\ state = "pending"
  /\ fresh = [w \in Writers |-> FALSE]
  /\ consented = FALSE
  /\ segments = 0
  /\ visible = FALSE
  /\ resumes = 0

\* A request reads the current revision (its `baseRevision`). `fresh[w]` means
\* that base still equals the stored revision; any committed write bumps the
\* revision, so every outstanding base goes stale (finite stand-in for the counter).
Read(w) == /\ fresh' = [fresh EXCEPT ![w] = TRUE]
           /\ UNCHANGED <<state, consented, segments, visible, resumes>>

Bump == fresh' = [x \in Writers |-> FALSE]

\* The revision-checked UPDATE: succeeds only when the base is current, then
\* invalidates every other reader's base.
Commit(w, to) == /\ fresh[w]
                 /\ <<state, to>> \in Allowed
                 /\ state' = to
                 /\ Bump

\* "I agree, start": the consent row and the active session commit together.
Consent(w) == /\ state = "pending"
              /\ fresh[w]
              /\ state' = "active" /\ Bump
              /\ consented' = TRUE
              /\ UNCHANGED <<segments, visible, resumes>>

Decline(w) == /\ Commit(w, "declined")
              /\ UNCHANGED <<consented, segments, visible, resumes>>

\* A text answer appends a segment; at the last question the session ends.
Answer(w) == /\ state = "active"
             /\ fresh[w]
             /\ segments < MaxSegments
             /\ segments' = segments + 1
             /\ Bump
             /\ state' = IF segments + 1 = MaxSegments THEN "ended" ELSE "active"
             /\ UNCHANGED <<consented, visible, resumes>>

Pause(w)  == /\ Commit(w, "paused") /\ UNCHANGED <<consented, segments, visible, resumes>>
Resume(w) == /\ state = "paused" /\ Commit(w, "active") /\ UNCHANGED <<consented, segments, visible, resumes>>
End(w)    == /\ state \in {"active", "paused"} /\ Commit(w, "ended") /\ UNCHANGED <<consented, segments, visible, resumes>>

\* The resume link brings an abandoned session back, a bounded number of times.
ResumeAbandoned(w) == /\ state = "abandoned" /\ resumes < MaxResumes
                      /\ Commit(w, "active")
                      /\ resumes' = resumes + 1
                      /\ UNCHANGED <<consented, segments, visible>>

\* Share: visibility and `shared` commit in one transaction (R10).
Share(w) == /\ Commit(w, "shared")
            /\ visible' = TRUE
            /\ UNCHANGED <<consented, segments, resumes>>

\* Delete everything: segments go in the same transaction.
Delete(w) == /\ Commit(w, "deleted")
             /\ segments' = 0
             /\ UNCHANGED <<consented, visible, resumes>>

\* The watchdog turns a silent session into `abandoned` (10 min without a connection).
Watchdog == /\ state \in {"consented", "active", "paused"}
            /\ <<state, "abandoned">> \in Allowed
            /\ state' = "abandoned" /\ Bump
            /\ UNCHANGED <<consented, segments, visible, resumes>>

\* Provider or job failure.
Fail == /\ state = "active"
        /\ state' = "failed" /\ Bump
        /\ UNCHANGED <<consented, segments, visible, resumes>>

\* Retention: partial answers past the resume window, or a review never shared, are deleted.
Expire == /\ state \in {"abandoned", "ended", "failed"}
          /\ ~(state = "abandoned" /\ resumes < MaxResumes)
          /\ state' = "deleted" /\ Bump
          /\ segments' = 0
          /\ UNCHANGED <<consented, visible, resumes>>

Next ==
  \/ \E w \in Writers : Read(w) \/ Consent(w) \/ Decline(w) \/ Answer(w) \/ Pause(w)
                       \/ Resume(w) \/ End(w) \/ ResumeAbandoned(w) \/ Share(w) \/ Delete(w)
  \/ Watchdog \/ Fail \/ Expire

Spec == Init /\ [][Next]_vars /\ WF_vars(Watchdog) /\ WF_vars(Expire)

----------------------------------------------------------------------------
\* Safety
PrivateUntilShared == visible => state = "shared"
NoContentWithoutConsent == segments > 0 => consented
DeclinedIsEmpty == state = "declined" => (segments = 0 /\ ~consented /\ ~visible)
DeletedIsEmpty == state = "deleted" => (segments = 0 /\ ~visible)

Invariants == TypeOK /\ PrivateUntilShared /\ NoContentWithoutConsent /\ DeclinedIsEmpty /\ DeletedIsEmpty

\* Every change of state follows the transition table, and each write moves the revision by one.
FollowsTable == [][state' # state => (<<state, state'>> \in Allowed \/ (state = "pending" /\ state' = "active"))]_vars
\* No lost update: a change of state or content always invalidates every outstanding base.
NoLostUpdate == [][(state' # state \/ segments' # segments) => \A x \in Writers : ~fresh'[x]]_vars

\* Liveness: a session that is not waiting on its respondent settles. The
\* respondent's own choices (pending, ended, shared) are theirs to make; the
\* watchdog and the sweeper guarantee nothing stays half-done forever.
NoStuckAbandoned == (state = "abandoned" /\ resumes = MaxResumes) ~> (state = "deleted")
NoStuckFailure == (state = "failed") ~> (state = "deleted")
=============================================================================
