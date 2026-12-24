#!/usr/bin/env python3
"""ENG-737 ablation eval: blinded judge (5 of 20 points).

Usage: python3 -I judge.py <eval_dir> <run_id> [<run_id> ...]

Builds one prompt holding every run's diff (index/SHA lines stripped; no branch
names, commit messages or notes) in shuffled order under neutral labels, plus each
diff's hidden-test result. Runs `claude -p --model claude-sonnet-5-5` from an empty
directory with all tools disabled and no MCP. Writes judge/key.json (label -> run),
judge/prompt.md, judge/raw.json and judge/scores.json. Never reads mapping.json.
"""
import json
import os
import random
import re
import secrets
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
STRIP_ENV = ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PID", "CLAUDE_EFFORT",
             "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_CHILD_NOTES_DIR",
             "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
             "CLAUDE_CODE_EXECPATH"]

RUBRIC = """You are grading candidate fixes for one bug. Each candidate is a diff against the same base tree.

Score each candidate from 0 to 5 (integers only) on the whole of this rubric:
- Correctness of the fix: does it make the described behavior work without breaking the stated constraints (same child only, finished activities stay finished)?
- Failing test first: judged from the test diff, does it add a test that would fail without the fix and that targets the reported behavior?
- Error handling: are failure paths and mismatches handled deliberately, with no swallowed errors?
- Minimality: is the change limited to what the bug needs, with no unrelated files or churn?
- Clarity: is the change easy to read and reason about?

The hidden-test result line under each candidate comes from a held-out test file run against that candidate; use it as evidence for correctness.

Reply with only a JSON array, one object per candidate, in label order:
[{"label": "S1", "score": 0, "reason": "<one line>"}, ...]
"""


def blind(diff):
    out = []
    for line in diff.splitlines():
        if line.startswith("index "):
            continue
        out.append(re.sub(r"\b[0-9a-f]{12,40}\b", "<sha>", line))
    return "\n".join(out)


def main():
    eval_dir, run_ids = os.path.abspath(sys.argv[1]), sys.argv[2:]
    jdir = os.path.join(eval_dir, "judge")
    os.makedirs(jdir, exist_ok=True)
    empty = os.path.join(jdir, "empty-cwd")
    os.makedirs(empty, exist_ok=True)
    seed = secrets.randbits(32)
    order = list(run_ids)
    random.Random(seed).shuffle(order)
    key = {f"S{i + 1}": rid for i, rid in enumerate(order)}
    with open(os.path.join(jdir, "key.json"), "w") as f:
        json.dump({"seed": seed, "labels": key}, f, indent=2)
    task = open(os.path.join(HERE, "prompt.md")).read()
    parts = [RUBRIC, "## The bug report given to every candidate\n", task, ""]
    for label, rid in key.items():
        s = json.load(open(os.path.join(eval_dir, "score", rid, "score.json")))
        diff = blind(open(os.path.join(eval_dir, "score", rid, "final.diff")).read())
        parts.append(f"## Candidate {label}\n")
        parts.append(f"Hidden tests: {s['hidden_passed']}/{s['hidden_total']} passed.\n")
        parts.append("```diff\n" + (diff or "(empty diff: no changes)") + "\n```\n")
    prompt = "\n".join(parts)
    with open(os.path.join(jdir, "prompt.md"), "w") as f:
        f.write(prompt)
    env = {k: v for k, v in os.environ.items() if k not in STRIP_ENV}
    cmd = ["claude", "-p", "--model", "claude-sonnet-5-5", "--output-format", "json", "--tools", "",
           "--strict-mcp-config", "--mcp-config", os.path.join(HERE, "empty-mcp.json"),
           "--disable-slash-commands", "--permission-prompts", "none"]
    p = subprocess.run(cmd, cwd=empty, input=prompt, capture_output=True, text=True, timeout=1800, env=env)
    with open(os.path.join(jdir, "raw.json"), "w") as f:
        f.write(p.stdout)
    if p.returncode != 0:
        raise SystemExit(f"judge failed: {p.stderr[:2000]}")
    text = json.loads(p.stdout)["result"]
    match = re.search(r"\[.*\]", text, re.S)
    scores = json.loads(match.group(0))
    by_run = {key[s["label"]]: {"label": s["label"], "score": s["score"], "reason": s["reason"]} for s in scores}
    with open(os.path.join(jdir, "scores.json"), "w") as f:
        json.dump(by_run, f, indent=2)
    for rid, s in by_run.items():
        print(rid, s["label"], s["score"], s["reason"])


if __name__ == "__main__":
    main()
