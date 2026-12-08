---------------------------- MODULE ConnectionRetry ----------------------------
(***************************************************************************)
(* Spec 2781 R18, quality bar §8 liveness / coyote time. Model of          *)
(* packages/ui/src/studio/computers/connection-machine.ts: after going     *)
(* offline the store retries in the background at most 5 times; only      *)
(* window focus or Reconnect (resume) restarts it; any success returns     *)
(* to connected. Time is abstracted to the order of events.                *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS MaxRetries, MaxResumes

VARIABLES phase, attempts, scheduled, resumes

vars == <<phase, attempts, scheduled, resumes>>

Init == phase = "connected" /\ attempts = 0 /\ scheduled = FALSE /\ resumes = 0

Lost == phase = "connected" /\ phase' = "offline" /\ attempts' = 0 /\ scheduled' = TRUE /\ UNCHANGED resumes

RetryFails ==
  /\ phase = "offline" /\ scheduled
  /\ attempts' = attempts + 1
  /\ scheduled' = (attempts + 1 < MaxRetries)
  /\ UNCHANGED <<phase, resumes>>

RetrySucceeds == phase = "offline" /\ scheduled /\ phase' = "connected" /\ attempts' = 0 /\ scheduled' = FALSE /\ UNCHANGED resumes

Resume ==
  /\ phase = "offline" /\ resumes < MaxResumes
  /\ attempts' = 0 /\ scheduled' = TRUE /\ resumes' = resumes + 1
  /\ UNCHANGED phase

Next == Lost \/ RetryFails \/ RetrySucceeds \/ Resume

Spec == Init /\ [][Next]_vars /\ WF_vars(RetryFails \/ RetrySucceeds)

TypeOK == phase \in {"connected", "offline"} /\ attempts \in 0..MaxRetries /\ scheduled \in BOOLEAN

(* Never more than 5 automatic retries between two resumes. *)
BoundedRetries == attempts <= MaxRetries

(* Retrying has stopped exactly when 5 retries failed. *)
StopsAfterMax == (phase = "offline" /\ ~scheduled) => attempts = MaxRetries

(* Liveness: an offline computer with a retry scheduled eventually reconnects or stops (no silent stall). *)
EventuallySettles == [](phase = "offline" /\ scheduled => <>(phase = "connected" \/ ~scheduled))
=============================================================================
