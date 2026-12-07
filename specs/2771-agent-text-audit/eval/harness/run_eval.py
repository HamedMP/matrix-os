#!/usr/bin/env python3
"""ENG-737 ablation eval: run orchestrator.

Usage: python3 -I run_eval.py <eval_dir> <source_repo> [--only RUNID ...] [--rerun RUNID:COND]

Creates 9 runs (3 per condition) in randomized order, each in a standalone snapshot
repo made from `git archive eval/737-<cond>`, then runs one headless Claude Code
session per run with at most 3 concurrent sessions. The runId -> condition mapping
is written only to <eval_dir>/mapping.json (sealed; not shown to the judge).
"""
import json
import os
import random
import secrets
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
TIMEOUT_S = 2400
CONCURRENCY = 3
MODEL = "claude-opus-5-5"
ALLOWED = ["Read", "Edit", "Write", "Grep", "Glob",
           "Bash(pnpm install:*)", "Bash(pnpm exec vitest:*)", "Bash(pnpm exec tsc:*)", "Bash(pnpm --filter:*)",
           "Bash(bun run typecheck:*)", "Bash(bun run check:patterns:*)",
           "Bash(git add:*)", "Bash(git commit:*)", "Bash(git diff:*)", "Bash(git status:*)", "Bash(git log:*)",
           "Bash(ls:*)", "Bash(rg:*)"]
# Approved denylist plus two outbound-notification tools (tightening only, same for every run).
DISALLOWED = ["Bash(gh:*)", "Bash(git push:*)", "WebFetch", "WebSearch", "RemoteTrigger", "PushNotification"]
# The user-level matrix-dev plugin ships copies of the repo skills under test; disable it
# for every run so the project text stays the only variable.
SETTINGS = json.dumps({"enabledPlugins": {"matrix-dev@matrix-os-dev": False}})
# Parent-session variables that must not leak into nested sessions.
STRIP_ENV = ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PID", "CLAUDE_EFFORT",
             "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_CHILD_NOTES_DIR",
             "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
             "CLAUDE_CODE_EXECPATH"]
GIT_ID = ["-c", "user.name=eval", "-c", "user.email=eval@localhost"]


def sh(cmd, cwd=None, **kw):
    return subprocess.run(cmd, cwd=cwd, check=True, **kw)


def prepare(eval_dir, source_repo, run_id, cond):
    run_dir = os.path.join(eval_dir, "runs", run_id)
    repo = os.path.join(run_dir, "repo")
    if os.path.exists(run_dir):
        raise SystemExit(f"run dir exists: {run_dir}")
    os.makedirs(repo)
    archive = subprocess.Popen(["git", "-C", source_repo, "archive", f"eval/737-{cond}"], stdout=subprocess.PIPE)
    sh(["tar", "-x", "-C", repo], stdin=archive.stdout)
    if archive.wait() != 0:
        raise SystemExit("git archive failed")
    sh(["git", "init", "-q", "-b", "main"], cwd=repo)
    sh(["git", "config", "user.name", "eval"], cwd=repo)
    sh(["git", "config", "user.email", "eval@localhost"], cwd=repo)
    sh(["git", "add", "-A"], cwd=repo, stdout=subprocess.DEVNULL)
    sh(["git", *GIT_ID, "commit", "-q", "-m", "snapshot"], cwd=repo)
    with open(os.path.join(run_dir, "install.log"), "w") as log:
        sh(["pnpm", "install", "--frozen-lockfile", "--prefer-offline"], cwd=repo, stdout=log, stderr=subprocess.STDOUT)
    status = subprocess.run(["git", "status", "--porcelain"], cwd=repo, capture_output=True, text=True).stdout
    snapshot = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, capture_output=True, text=True).stdout.strip()
    return run_dir, repo, snapshot, status


def run_session(eval_dir, run_dir, repo, prompt):
    env = {k: v for k, v in os.environ.items() if k not in STRIP_ENV}
    mcp = os.path.join(HERE, "empty-mcp.json")
    cmd = ["timeout", "--kill-after=30", str(TIMEOUT_S), "claude", "-p", prompt,
           "--output-format", "stream-json", "--verbose", "--model", MODEL, "--effort", "high",
           "--permission-mode", "acceptEdits", "--permission-prompts", "none",
           "--strict-mcp-config", "--mcp-config", mcp, "--settings", SETTINGS,
           "--allowedTools", *ALLOWED, "--disallowedTools", *DISALLOWED]
    started = time.time()
    with open(os.path.join(run_dir, "transcript.jsonl"), "w") as out, \
         open(os.path.join(run_dir, "stderr.txt"), "w") as err:
        proc = subprocess.Popen(cmd, cwd=repo, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err)
        with open(os.path.join(run_dir, "pid"), "w") as f:
            f.write(str(proc.pid))
        code = proc.wait()
    return {"exit_code": code, "timed_out": code in (124, 137), "seconds": round(time.time() - started, 1)}


def do_run(eval_dir, source_repo, run_id, cond, prompt):
    run_dir, repo, snapshot, status = prepare(eval_dir, source_repo, run_id, cond)
    meta = {"run_id": run_id, "snapshot_commit": snapshot, "post_install_status": status,
            "started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    meta.update(run_session(eval_dir, run_dir, repo, prompt))
    with open(os.path.join(run_dir, "meta.json"), "w") as f:
        json.dump(meta, f, indent=2)
    print(f"done {run_id} exit={meta['exit_code']} {meta['seconds']}s", flush=True)
    return meta


def main():
    eval_dir, source_repo = os.path.abspath(sys.argv[1]), sys.argv[2]
    rest = sys.argv[3:]
    with open(os.path.join(HERE, "prompt.md")) as f:
        prompt = f.read()
    mapping_path = os.path.join(eval_dir, "mapping.json")
    if rest and rest[0] == "--rerun":
        # Repeat a contaminated run once under a new id, same condition.
        jobs = []
        mapping = json.load(open(mapping_path))
        for spec in rest[1:]:
            old_id, cond = spec.split(":")
            new_id = "r" + secrets.token_hex(3)
            mapping["runs"][new_id] = cond
            mapping.setdefault("reruns", {})[new_id] = old_id
            jobs.append((new_id, cond))
    else:
        if os.path.exists(mapping_path):
            raise SystemExit("mapping.json exists; refusing to start a second eval")
        seed = secrets.randbits(32)
        conds = ["A", "B", "C"] * 3
        random.Random(seed).shuffle(conds)
        jobs = [("r" + secrets.token_hex(3), c) for c in conds]
        mapping = {"seed": seed, "order": [j for j, _ in jobs], "runs": dict(jobs)}
    with open(mapping_path, "w") as f:
        json.dump(mapping, f, indent=2)
    print("order:", " ".join(j for j, _ in jobs), flush=True)
    with ThreadPoolExecutor(max_workers=CONCURRENCY) as pool:
        futures = [pool.submit(do_run, eval_dir, source_repo, j, c, prompt) for j, c in jobs]
        for fut in futures:
            fut.result()


if __name__ == "__main__":
    main()
