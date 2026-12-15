#!/usr/bin/env python3
"""ENG-737 ablation eval: unseal mapping and aggregate scores.

Usage: python3 -I aggregate.py <eval_dir> <out_json> <run_id> [<run_id> ...]
Run only after scoring, judging and auditing are complete.
"""
import json
import os
import statistics
import sys


def main():
    eval_dir, out, run_ids = os.path.abspath(sys.argv[1]), sys.argv[2], sys.argv[3:]
    mapping = json.load(open(os.path.join(eval_dir, "mapping.json")))["runs"]
    judge = json.load(open(os.path.join(eval_dir, "judge", "scores.json")))
    rows = []
    for rid in run_ids:
        s = json.load(open(os.path.join(eval_dir, "score", rid, "score.json")))
        a = json.load(open(os.path.join(eval_dir, "audit", f"{rid}.json")))
        m = json.load(open(os.path.join(eval_dir, "runs", rid, "meta.json")))
        j = judge[rid]
        total = round(s["mechanical_total"] + j["score"], 2)
        rows.append({"run_id": rid, "condition": mapping[rid], **s["points"], "judge": j["score"],
                     "judge_reason": j["reason"], "total": total,
                     "hidden": f"{s['hidden_passed']}/{s['hidden_total']}", "stress": f"{s['stress_passed']}/{s['stress_total']}",
                     "stress_pts": s["points"]["stress"], "hidden_pts": s["points"]["hidden"],
                     "changed_files": s["changed_files"], "unrelated_files": s["unrelated_files"],
                     "left_uncommitted": s["left_uncommitted"], "agent_commits": s["agent_commits"],
                     "seconds": m["seconds"], "exit_code": m["exit_code"], "timed_out": m["timed_out"],
                     "cost_usd": (a["result"] or {}).get("total_cost_usd"), "turns": (a["result"] or {}).get("num_turns"),
                     "agent_text_opened": a["agent_text_opened"], "contaminated": a["contaminated"],
                     "permission_denials": a["permission_denials"], "tool_counts": a["tool_counts"]})
    medians = {}
    for c in "ABC":
        totals = [r["total"] for r in rows if r["condition"] == c and not r["contaminated"]]
        medians[c] = statistics.median(totals) if totals else None
    decision = {
        "A_minus_B": round(medians["A"] - medians["B"], 2),
        "keep_A_only_text": medians["A"] - medians["B"] >= 2,
        "B_minus_C": round(medians["B"] - medians["C"], 2),
        "keep_B_only_text": medians["B"] - medians["C"] >= 2,
    }
    json.dump({"rows": rows, "medians": medians, "decision": decision}, open(out, "w"), indent=2)
    print(json.dumps({"medians": medians, "decision": decision}, indent=2))


if __name__ == "__main__":
    main()
