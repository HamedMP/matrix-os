---------------------------- MODULE MCStorePublish ----------------------------
(* Model-checking instance of StorePublish: 3 files, 4 findings (2 locked secrets, 1 of them unrewritable),
   2 automated checks, up to 2 rebuilds by an agent fix. *)
EXTENDS StorePublish

CONSTANTS a, b, c, f1, f2, f3, f4, rescan, capabilities

MCFiles == {a, b, c}
MCFindings == {f1, f2, f3, f4}
MCFileOf == [f \in MCFindings |-> CASE f = f1 -> a [] f = f2 -> a [] f = f3 -> b [] OTHER -> c]
MCLocked == {f2, f4}
MCUnrewritable == {f4}
MCChecks == {rescan, capabilities}
=============================================================================
