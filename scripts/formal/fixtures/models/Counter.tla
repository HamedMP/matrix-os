---- MODULE Counter ----
\* Toolchain self-test for scripts/formal/check-models.sh: a bounded counter.
EXTENDS Naturals
VARIABLE x
Init == x = 0
Next == x < 3 /\ x' = x + 1
Spec == Init /\ [][Next]_x
Bounded == x <= 3
====
