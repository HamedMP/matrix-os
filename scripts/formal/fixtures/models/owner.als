// Toolchain self-test for scripts/formal/check-models.sh: every file has exactly one owner.
sig User {}
sig File { owner: one User }
assert EveryFileOwned { all f: File | one f.owner }
check EveryFileOwned for 4
run SomeFiles { some File } for 3
