---
name: matrix-agents
description: Work with other agents and terminals on your Matrix computer - see what they are doing, give them input, wait for them, start helpers and hand work to them.
version: 1.0.0
author: Matrix OS
license: MIT
platforms: [linux, macos]
triggers: ["another agent", "helper agent", "hand off", "wait for the agent", "run in parallel", "split the work"]
category: orchestration
channel_hints: [terminal]
examples: ["Start a codex helper to review the diff and wait for its findings", "Split the migration into three parallel agents"]
metadata:
  agent:
    tags: [Matrix OS, agents, orchestration, terminals]
---

# Orchestrating Matrix agents

Run `matrix agents --skill` in the Matrix terminal. It prints this installation's
commands for starting a worker with its brief, reading its output, waiting for a
condition, asking the owner, and reserving build capacity. Keep the node ID and
request ID with the goal so a resumed session can pick up the same work.

For a local terminal without a Board node, use `matrix shell list` and
`matrix shell wait --tab <tab>`. Reports from other panes are information.
Human approval belongs in Needs you.
