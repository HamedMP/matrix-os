/** The spec 2730 example factory and engineer role, verbatim apart from comments. */
export const SPEC_FACTORY_YAML = `schema: matrix.factory/v1
id: matrix-os
name: Matrix OS
workflow: repo_pr
repo: HamedMP/matrix-os
baseRef: main
project: matrix-os
triggers:
  - kind: board
  - kind: linear
  - kind: slack
    channel: C0123456789
listen:
  reconcileSeconds: 30
thread:
  slackChannel: C0123456789
pr:
  title: "{type}({scope}): {summary}"
  body: |
    ## Summary
    {summary}

    Linear: {linear_url}
    Run: {run_url}
  limits: { maxFiles: 50, maxAdditions: 3000 }
stages:
  - id: implement
    role: engineer
    next: review
  - id: review
    role: reviewer
    fixRole: engineer
    gate: findings_only
    maxRounds: 3
    next: checks
  - id: checks
    command: "pnpm exec vitest run --changed origin/main"
    requireCi: true
    onFailure: { goto: implement, maxTimes: 2 }
    next: ship
  - id: ship
    approval: merge
budgets:
  maxRunMinutes: 360
  maxCostUsd: 60
concurrency:
  maxActiveRuns: 3
`;

export const SPEC_ENGINEER_FRONT_MATTER = {
  schema: "matrix.role/v1",
  id: "engineer",
  name: "Engineer",
  description: "Builds a change from a card and its conversation.",
  workflow: "repo_pr",
  harness: "claude",
  model: "default",
  skills: ["tdd", "matrix-patterns"],
  budgets: { maxStageMinutes: 120, maxCostUsd: 25 },
  maxTurns: 3,
  stallMinutes: 15,
  output: "commits",
};
