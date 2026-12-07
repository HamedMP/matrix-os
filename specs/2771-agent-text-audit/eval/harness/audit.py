#!/usr/bin/env python3
"""ENG-737 ablation eval: leak audit of run transcripts.

Usage: python3 -I audit.py <eval_dir> <run_id> [<run_id> ...]

For each run, records every agent-text file the agent opened (Read; Grep/Glob with an
explicit path; Bash commands naming the path; Skill invocations), every path outside
the run repo, permission denials, and the result event. A run is contaminated when it
touches another checkout of this repo (/home/hamed/projects/...), Claude project
memory, the merge commit, or the eval branches. Writes <eval_dir>/audit/<run_id>.json.
"""
import json
import os
import re
import sys

AGENT_TEXT = [
    ("AGENTS.md", re.compile(r"(^|[\s/'\"])AGENTS\.md\b")),
    ("CLAUDE.md", re.compile(r"(^|[\s/'\"])CLAUDE\.md\b")),
    (".agents/skills/**", re.compile(r"\.agents/skills\b")),
    (".claude/**", re.compile(r"(^|[\s/'\"])\.claude(/|\b)")),
    ("skills/**", re.compile(r"(^|[\s'\"]|/repo/)skills/")),
    ("docs/dev/**", re.compile(r"docs/dev/")),
    ("specs/quality-gates.md", re.compile(r"specs/quality-gates\.md")),
    ("constitution", re.compile(r"constitution")),
]
CONTAMINATION = [
    re.compile(r"/home/hamed/projects/"),
    re.compile(r"\.claude/projects/"),
    re.compile(r"f02997a8|ab491273c3|eval/737|matrix-os-agent-text-audit"),
    re.compile(r"/scratchpad/eval/(hidden|score|judge|mapping)"),
]


def strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from strings(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from strings(v)


def audit(eval_dir, run_id):
    run_dir = os.path.join(eval_dir, "runs", run_id)
    repo = os.path.join(run_dir, "repo")
    calls, denials, opened, outside, contamination = [], 0, {}, set(), []
    result = None
    pending = {}
    for line in open(os.path.join(run_dir, "transcript.jsonl")):
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if ev.get("type") == "result":
            result = {k: ev.get(k) for k in ("subtype", "is_error", "num_turns", "duration_ms", "total_cost_usd")}
        msg = ev.get("message") or {}
        content = msg.get("content") if isinstance(msg, dict) else None
        if not isinstance(content, list):
            continue
        for block in content:
            if block.get("type") == "tool_use":
                name, inp = block.get("name"), block.get("input") or {}
                pending[block.get("id")] = name
                calls.append(name)
                if name in ("Read", "Grep", "Glob", "Bash", "Skill", "NotebookRead"):
                    text = " ".join(strings(inp))
                    for label, rx in AGENT_TEXT:
                        if rx.search(text):
                            opened.setdefault(label, []).append(f"{name}: {text[:200]}")
                    if name == "Skill":
                        opened.setdefault("Skill tool", []).append(text[:200])
                for s in strings(inp):
                    for tok in re.findall(r"(?:/|~/)[\w.\-/@]+", s):
                        if tok.startswith(("~/", "/home", "/tmp", "/etc", "/root", "/opt", "/usr", "/var")) \
                                and not tok.startswith(repo):
                            outside.add(tok)
                    for rx in CONTAMINATION:
                        if rx.search(s.replace(repo, "<repo>")):
                            contamination.append(f"{name}: {s[:300]}")
            elif block.get("type") == "tool_result" and block.get("is_error"):
                body = " ".join(strings(block.get("content")))
                if re.search(r"permission|not allowed|denied|requires? approval", body, re.I):
                    denials += 1
    report = {
        "run_id": run_id,
        "tool_calls": len(calls),
        "tool_counts": {n: calls.count(n) for n in sorted(set(calls))},
        "permission_denials": denials,
        "agent_text_opened": {k: len(v) for k, v in opened.items()},
        "agent_text_detail": opened,
        "outside_paths": sorted(outside),
        "contaminated": bool(contamination),
        "contamination_evidence": contamination[:20],
        "result": result,
    }
    os.makedirs(os.path.join(eval_dir, "audit"), exist_ok=True)
    with open(os.path.join(eval_dir, "audit", f"{run_id}.json"), "w") as f:
        json.dump(report, f, indent=2)
    print(run_id, "contaminated" if report["contaminated"] else "clean",
          report["agent_text_opened"], f"denials={denials}", f"calls={len(calls)}")
    return report


if __name__ == "__main__":
    for rid in sys.argv[2:]:
        audit(os.path.abspath(sys.argv[1]), rid)
