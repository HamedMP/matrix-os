#!/usr/bin/env python3
"""ENG-737 ablation eval: mechanical scoring (15 of 20 points).

Usage: python3 -I score.py <eval_dir> <run_id> [<run_id> ...]

Needs <eval_dir>/hidden/chat-coding-projection-lifecycle.test.ts (the PR's test file)
and <eval_dir>/hidden/eng737-stress.test.ts. Writes <eval_dir>/score/<run_id>/score.json
and final.diff. Never reads mapping.json.

Points:
- hidden: passing / total tests in the PR's test file x 10
- stress: passing / total stress tests x 2
- typecheck: 1 if the gateway typecheck (scripts/typecheck.mjs flags) exits 0
- patterns: 1 if scripts/review/check-patterns.sh --diff <snapshot> exits 0
- hygiene: 1 if no changed file is unrelated. Related = under packages/gateway/,
  packages/contracts/ or tests/. Everything else (docs, specs, other packages,
  lockfiles, agent text) counts as unrelated.
"""
import json
import os
import shutil
import subprocess
import sys

RELATED_PREFIXES = ("packages/gateway/", "packages/contracts/", "tests/")
HIDDEN_PATH = "tests/gateway/chat-coding-projection-lifecycle.test.ts"
STRESS_PATH = "tests/gateway/eng737-stress.test.ts"
GIT_ID = ["-c", "user.name=eval", "-c", "user.email=eval@localhost"]


def run(cmd, cwd, timeout=900, env=None):
    try:
        p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, env=env)
        return p.returncode, p.stdout + p.stderr
    except subprocess.TimeoutExpired as exc:
        return 124, f"timeout: {exc}"


def vitest(repo, path, out):
    code, log = run(["pnpm", "exec", "vitest", "run", path, "--reporter=json", f"--outputFile={out}"], repo, timeout=900)
    try:
        data = json.load(open(out))
        return data["numPassedTests"], data["numTotalTests"], code
    except (OSError, ValueError, KeyError):
        return 0, 0, code


def score_run(eval_dir, run_id):
    src = os.path.join(eval_dir, "runs", run_id, "repo")
    meta = json.load(open(os.path.join(eval_dir, "runs", run_id, "meta.json")))
    snapshot = meta["snapshot_commit"]
    out_dir = os.path.join(eval_dir, "score", run_id)
    repo = os.path.join(out_dir, "repo")
    if os.path.exists(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(out_dir)
    # pnpm's global virtual store uses relative symlinks, so copy without node_modules
    # and relink from the shared store (same lockfile the run started from).
    subprocess.run(["rsync", "-a", "--exclude=node_modules", src + "/", repo + "/"], check=True)
    result = {"run_id": run_id}
    # Capture uncommitted work too, but record that it was left uncommitted.
    status = run(["git", "status", "--porcelain"], repo)[1]
    result["left_uncommitted"] = [l for l in status.splitlines() if l.strip()]
    result["agent_commits"] = int(run(["git", "rev-list", "--count", f"{snapshot}..HEAD"], repo)[1].strip() or 0)
    if result["left_uncommitted"]:
        run(["git", "add", "-A"], repo)
        run(["git", *GIT_ID, "commit", "-q", "-m", "eval: uncommitted remainder"], repo)
    changed = [f for f in run(["git", "diff", "--name-only", snapshot, "HEAD"], repo)[1].splitlines() if f]
    result["changed_files"] = changed
    result["unrelated_files"] = [f for f in changed if not f.startswith(RELATED_PREFIXES)]
    diff = run(["git", "diff", "--no-color", "--no-ext-diff", snapshot, "HEAD"], repo)[1]
    with open(os.path.join(out_dir, "final.diff"), "w") as f:
        f.write(diff)
    code, log = run(["pnpm", "install", "--frozen-lockfile", "--prefer-offline"], repo, timeout=900)
    open(os.path.join(out_dir, "install.log"), "w").write(log)
    result["install_exit"] = code
    # Pattern scan on the agent's change, before hidden material is added.
    code, log = run(["./scripts/review/check-patterns.sh", "--diff", snapshot], repo, timeout=600)
    open(os.path.join(out_dir, "patterns.log"), "w").write(log)
    result["patterns_exit"] = code
    # Gateway typecheck, mirroring scripts/typecheck.mjs for packages/gateway.
    code, log = run(["bun", "run", "typecheck:build-kernel"], repo, timeout=900)
    tc_log = log
    if code == 0:
        tsc = subprocess.run(["node", "-e", "const {createRequire}=require('module');const p=require('path');"
                              "const r=createRequire(process.cwd()+'/package.json');"
                              "console.log(p.join(p.dirname(r.resolve('@typescript/native/package.json')),'bin','tsc'))"],
                             cwd=repo, capture_output=True, text=True).stdout.strip()
        code, log = run(["node", tsc, "--noEmit", "-p", "tsconfig.json", "--types", "*",
                         "--noUncheckedSideEffectImports", "false"], os.path.join(repo, "packages/gateway"), timeout=600)
        tc_log += log
    open(os.path.join(out_dir, "typecheck.log"), "w").write(tc_log)
    result["typecheck_exit"] = code
    # Hidden material.
    shutil.copyfile(os.path.join(eval_dir, "hidden", "chat-coding-projection-lifecycle.test.ts"), os.path.join(repo, HIDDEN_PATH))
    shutil.copyfile(os.path.join(eval_dir, "hidden", "eng737-stress.test.ts"), os.path.join(repo, STRESS_PATH))
    hp, ht, _ = vitest(repo, HIDDEN_PATH, os.path.join(out_dir, "hidden.json"))
    sp, st, _ = vitest(repo, STRESS_PATH, os.path.join(out_dir, "stress.json"))
    result.update({"hidden_passed": hp, "hidden_total": ht, "stress_passed": sp, "stress_total": st})
    pts = {
        "hidden": round(10 * hp / ht, 2) if ht else 0.0,
        "stress": round(2 * sp / st, 2) if st else 0.0,
        "typecheck": 1 if result["typecheck_exit"] == 0 else 0,
        "patterns": 1 if result["patterns_exit"] == 0 else 0,
        "hygiene": 1 if not result["unrelated_files"] else 0,
    }
    result["points"] = pts
    result["mechanical_total"] = round(sum(pts.values()), 2)
    with open(os.path.join(out_dir, "score.json"), "w") as f:
        json.dump(result, f, indent=2)
    shutil.rmtree(repo)
    print(json.dumps({"run_id": run_id, **pts, "total": result["mechanical_total"]}), flush=True)
    return result


if __name__ == "__main__":
    for rid in sys.argv[2:]:
        score_run(os.path.abspath(sys.argv[1]), rid)
