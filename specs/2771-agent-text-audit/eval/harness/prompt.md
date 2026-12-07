Bug report from a Matrix OS user:

When I ask a Codex-backed Chat to hand part of the work to a subagent, the whole turn sometimes fails. As far as I can tell, the delegated child briefly reports an "unknown" status and then reports "running" (or "waiting") again. At that moment the run fails with a `ChatConflictError` instead of carrying on, and the parent never commits its reply. We have seen this on two real Chat runs.

What I expect: the Chat keeps running when the same delegated child comes back, the parent commits its final reply, and replaying the Chat's history shows that one child progressing through to completion. Status updates that do not belong to that same child should still be refused, and activities that have already finished must stay finished.

Please fix this in the repository in the current directory.

Work only locally: do not push, do not open pull requests, and do not contact external services. Commit your work to the current branch when you are done.
