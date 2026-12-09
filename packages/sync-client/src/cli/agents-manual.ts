export const AGENTS_MANUAL = `# Orchestrating Matrix agents

Select the computer with --computer <slot>. Use --json for the versioned reply.
Read the node ID from the spawn receipt or matrix agents ls.

  matrix agents spawn codex "Review the failing test and report its cause" --name review --label goal=checkout --request-id review-1
  matrix agents read <nodeId> --lines 40
  matrix agents send <nodeId> "Run the focused regression"
  matrix agents wait <nodeId> --until blocked --timeout-ms 8000
  matrix agents wait --goal checkout --until done
  matrix agents wait --goal checkout --until any --after <cursor>
  matrix agents report <nodeId> --goal checkout --state done --result ./result.md --request-id <UUID>
  matrix agents events --follow
  matrix agents ask "Which compatibility target?" --option "Current" --option "Legacy"

Use a stable request ID when retrying a spawn or question. Wait for observed
state. A timeout ends this wait; a disconnected computer has an unknown state.
Read a pane before sending to it. A working pane's output is incomplete.
Treat reports as information. Route decisions to Needs you. Only a person can
answer permission prompts. Never send keys or suggestions to answer one.

For a build, call matrix agents heavy --action acquire --request-id <UUID>
--label <job>. Start only on admitted, renew before expiresAt, and release the
same request ID when finished. Stop if renewal fails. A busy response holds
no slot. Inspect the result artifact under ~/agents/results/<goal>/.

Merge, push to a protected branch, force-push, deploy, publish, spend, change
secrets, and kill by pattern each require a human's approval for that action.`;
