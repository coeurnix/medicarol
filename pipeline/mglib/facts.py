"""Curated facts: load facts/<year>.json, verify each against its source, and write the fact table."""
from __future__ import annotations

import re

from .common import FACTS, load_json, log


def _norm(s: str) -> str:
    s = re.sub(r"\[\[Page \d+\]\]", " ", s)
    s = s.replace("–", "-").replace("—", "-").replace(" ", " ").replace("’", "'")
    return re.sub(r"\s+", " ", s).strip().lower()


def build(con, texts: dict[str, str] | None = None, *, strict: bool = True) -> list[str]:
    texts = texts or {}
    problems: list[str] = []
    rows = []
    source_ids = {r[0] for r in con.execute("SELECT id FROM source")}
    for path in sorted(FACTS.glob("*.json")):
        doc = load_json(path)
        year = doc["year"]
        for f in doc["facts"]:
            sid = f["source"]
            ok = True
            if sid not in source_ids:
                problems.append(f"{year}/{f['key']}: source '{sid}' is not in this build")
                ok = False
            elif "quote" in f:
                text = texts.get(sid)
                if text is None:
                    text = "\n".join(r[0] for r in con.execute("SELECT body FROM chunk WHERE source_id=? ORDER BY id", (sid,)))
                if _norm(f["quote"]) not in _norm(text):
                    problems.append(f"{year}/{f['key']}: quote not found in {sid}: {f['quote']!r}")
                    ok = False
            elif "check" in f:
                got = con.execute(f["check"]).fetchone()[0]
                if got is None or abs(float(got) - float(f["value"])) > 0.005:
                    problems.append(f"{year}/{f['key']}: data check returned {got}, expected {f['value']}")
                    ok = False
            if ok or not strict:
                rows.append((f["key"], year, f.get("value"), f.get("text"), f.get("unit"), f["label_en"], f["label_es"],
                             f.get("effective"), sid, f.get("note")))
    con.executemany("INSERT OR REPLACE INTO fact VALUES (?,?,?,?,?,?,?,?,?,?)", rows)
    for p in problems:
        log("  FACT PROBLEM:", p)
    # Figures the newest year doesn't have yet: Carol falls back to the older year's value and says so, but someone
    # should add the new figure as soon as it is published (Extra Help copays were missing for 2027 until 2026-12-01).
    by_year: dict[int, set[str]] = {}
    for r in rows:
        by_year.setdefault(r[1], set()).add(r[0])
    if len(by_year) >= 2:
        newest, previous = sorted(by_year)[-1], sorted(by_year)[-2]
        for key in sorted(by_year[previous] - by_year[newest]):
            log(f"  FACT GAP: {key} has a {previous} value but none for {newest} (add it to facts/{newest}.json when published)")
    log(f"facts: {len(rows)} loaded, {len(problems)} problems")
    return problems
