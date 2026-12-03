"""Compare evaluation runs side by side: accuracy, cost per voice conversation, and responsiveness.

    uv run evals/compare.py evals/results/<run A> evals/results/<run B> [...] > comparison.md
"""

from __future__ import annotations

import json
import statistics
import sys
from pathlib import Path


def summarize(run: Path) -> dict:
    results = json.loads((run / "results.json").read_text(encoding="utf-8"))
    must = [x for r in results if r.get("grade") for x in r["grade"]["results"] if x["expectation"].startswith("MUST")]
    should = [x for r in results if r.get("grade") for x in r["grade"]["results"] if x["expectation"].startswith("SHOULD")]
    count = lambda xs, v: sum(x["verdict"] == v for x in xs)  # noqa: E731
    costs = [r["cost"] for r in results if r.get("cost")]
    turns = [t for r in results for t in r["turns"] if not t.get("error")]
    gemini = results and results[0].get("backend", "").startswith("gemini")
    # Time until Carol starts answering: Gemini measured (first words after the person stops); OpenAI: first written
    # step ready, plus GPT-Live starting to read it (~0.7 s, see costs.py).
    waits = [t["latency_ms"] / 1000 for t in turns if t.get("latency_ms") is not None] if gemini else [t["first_step_s"] + 0.7 for t in turns if t.get("first_step_s")]
    heard = [t for t in turns if t.get("heard")]
    misheard = [t for t in heard if t["heard"].strip().lower().rstrip(".?!") != t["user"].strip().lower().rstrip(".?!")]
    by_case: dict[str, list[float]] = {}
    for r in results:
        if r.get("grade"):
            m = [x for x in r["grade"]["results"] if x["expectation"].startswith("MUST")]
            by_case.setdefault(r["case"]["id"], []).append((count(m, "pass") + count(m, "split") / 2) / max(1, len(m)))
    return {
        "name": run.name, "backend": results[0].get("backend", "openai") if results else "?", "conversations": len(results),
        "must": len(must), "must_pass": count(must, "pass"), "must_split": count(must, "split"), "must_partial": count(must, "partial"), "must_fail": count(must, "fail"),
        "should": len(should), "should_pass": count(should, "pass"),
        "concerns": sum(len(r["grade"]["concerns"]) for r in results if r.get("grade")),
        "added": sum(len(t.get("added", [])) for t in turns),
        "cost": statistics.mean(c["total"] for c in costs) if costs else None,
        "voice": statistics.mean(c["voice"] for c in costs) if costs else None,
        "answers": statistics.mean(c["answers"] for c in costs) if costs else None,
        "minutes": statistics.mean(c["minutes"] for c in costs) if costs else None,
        "per_min": (sum(c["total"] for c in costs) / sum(c["minutes"] for c in costs)) if costs else None,
        "wait_median": statistics.median(waits) if waits else None, "wait_p90": sorted(waits)[int(0.9 * (len(waits) - 1))] if waits else None,
        "misheard": f"{len(misheard)}/{len(heard)}" if heard else "n/a", "by_case": by_case,
        "rebuilds": sum(c.get("rebuilds", 0) for c in costs), "searches": sum(c.get("searches", 0) for c in costs),
    }


def main() -> int:
    runs = [summarize(Path(p)) for p in sys.argv[1:]]
    if not runs:
        print(__doc__)
        return 1
    pct = lambda a, b: f"{100 * a / b:.1f}%" if b else "n/a"  # noqa: E731
    money = lambda v: f"${v:.3f}" if v is not None else "n/a"  # noqa: E731
    rows = [
        ("Conversations graded", lambda s: str(s["conversations"])),
        ("MUST expectations met", lambda s: f"{s['must_pass']}/{s['must']} ({pct(s['must_pass'], s['must'])})"),
        ("…counting grader splits as half", lambda s: pct(s["must_pass"] + s["must_split"] / 2, s["must"])),
        ("MUST partial / fail / split", lambda s: f"{s['must_partial']} / {s['must_fail']} / {s['must_split']}"),
        ("SHOULD expectations met", lambda s: f"{s['should_pass']}/{s['should']} ({pct(s['should_pass'], s['should'])})"),
        ("Grader concerns", lambda s: str(s["concerns"])),
        ("Must-cover points added in writing", lambda s: str(s["added"])),
        ("Cost per conversation (total)", lambda s: money(s["cost"])),
        ("…voice model", lambda s: money(s["voice"])),
        ("…answers, checks, summaries", lambda s: money(s["answers"])),
        ("Conversation length (minutes)", lambda s: f"{s['minutes']:.1f}" if s["minutes"] else "n/a"),
        ("Cost per conversation minute", lambda s: money(s["per_min"])),
        ("Wait before Carol speaks (median / 90th pct, s)", lambda s: f"{s['wait_median']:.1f} / {s['wait_p90']:.1f}" if s["wait_median"] is not None else "n/a"),
        ("Person's words misrecognized", lambda s: s["misheard"]),
        ("Context compactions (fresh sessions)", lambda s: str(s["rebuilds"]) if s["backend"].startswith("gemini") else "n/a"),
    ]
    print("| | " + " | ".join(f"{s['backend']} ({s['name']})" for s in runs) + " |")
    print("|---|" + "---|" * len(runs))
    for label, f in rows:
        print(f"| {label} | " + " | ".join(f(s) for s in runs) + " |")
    cases = sorted({c for s in runs for c in s["by_case"]})
    print("\n| Case (MUST met, splits half, mean of runs) | " + " | ".join(s["backend"] for s in runs) + " |")
    print("|---|" + "---|" * len(runs))
    for c in cases:
        print(f"| {c} | " + " | ".join(pct(statistics.mean(s["by_case"][c]), 1) if c in s["by_case"] else "n/a" for s in runs) + " |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
