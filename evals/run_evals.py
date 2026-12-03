# /// script
# requires-python = ">=3.11"
# dependencies = ["websockets>=13"]
# ///
"""Run synthetic-beneficiary evaluations against a MediCarol deployment and write a reviewable report.

Cases contain only made-up people. Conversations go through the preview deployment, and the grader uses
OPENAI_PRIVATE_DATA_API_KEY (the only key in use since 2026-12-01). Never put real personal information in a case.

Backends:
  --backend openai (default)  the written answers from /api/chat (what GPT-Live reads aloud in a voice conversation)
  --backend gemini            Gemini Live voice conversations through /api/voice/live (preview only), with each of the
                              person's lines sent as text (--input text) or spoken by a synthetic voice (--input audio,
                              the realistic test: speech recognition, and the person's audio billed in the context)
Each conversation's cost is estimated as if spoken (evals/costs.py); compare runs with evals/compare.py.
"""

from __future__ import annotations

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import json
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from costs import conversation_cost  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
CASES = ROOT / "evals" / "cases"
RESULTS = ROOT / "evals" / "results"
DEFAULT_BASE = "https://medicareguide-preview.coeurnix.workers.dev"
GRADER_MODEL = "gpt-6.2-sol"
USER_AGENT = "MediCarol-evals/1.0"  # Cloudflare rejects the default Python-urllib agent
SERVICE = ""  # SERVICE_TOKEN from .env: automated runs can't pass Turnstile (see src/worker/visit.ts)


def read_env(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            m = re.match(r"\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$", line)
            if m:
                out[m.group(1)] = m.group(2).strip().strip("'\"")
    return out


# ---------------------------------------------------------------- cases

def parse_case(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    title = re.search(r"^# (.+)$", text, re.M).group(1).strip()
    meta = dict(re.findall(r"^- (language|today|profile|mode|reviewed|audience):\s*(.+)$", text, re.M))
    sections = dict(re.findall(r"^## (\w+)\n(.*?)(?=^## |\Z)", text, re.M | re.S))
    turns = [t.strip() for t in re.findall(r"^\d+\.\s+(.+)$", sections.get("Turns", ""), re.M)]
    expectations, notes = [], []
    for line in sections.get("Expectations", "").splitlines():
        if m := re.match(r"^- (.+)$", line):
            expectations.append(m.group(1).strip())
            notes.append([])
        elif (m := re.match(r"^\s+- note:\s*(.+)$", line)) and notes:
            notes[-1].append(m.group(1).strip())  # background for the grader, not a requirement
    profile = json.loads(meta.get("profile", "{}") or "{}")
    return {
        "id": path.stem, "title": title, "language": meta.get("language", "en").strip(), "today": meta.get("today", "").strip() or None,
        "profile": profile, "person": sections.get("Person", "").strip(), "turns": turns, "expectations": expectations, "notes": notes,
        "mode": meta.get("mode", "text").strip(), "reviewed": meta.get("reviewed", "").strip(),
        "audience": meta.get("audience", "self").strip(),
    }


def empty_profile() -> dict:
    return {"v": 1, "otherCoverage": [], "helpPrograms": [], "medications": [], "pharmacies": [], "providers": [],
            "conditions": [], "upcomingCare": [], "priorities": [], "notes": []}


SCALARS = {"name", "zip", "county", "age", "birthMonth", "medicareStatus", "partAStart", "partBStart", "currentCoverage", "currentPlanKey", "travel"}
LISTS = {"otherCoverage", "helpPrograms", "conditions", "upcomingCare", "priorities", "notes"}


def apply_updates(p: dict, updates: list[dict]) -> dict:
    """Simplified mirror of src/web/profile.ts applyUpdates."""
    for u in updates:
        f, op, v, d = u["field"], u["op"], u["value"], u.get("details") or {}
        if f in SCALARS:
            if op == "remove":
                p.pop(f, None)
            else:
                p[f] = v
                if f == "zip" and d.get("county_fips"):
                    p["countyFips"] = d["county_fips"]
        elif f in LISTS:
            p[f] = [x for x in p.get(f, []) if x.lower() != v.lower()] + ([] if op == "remove" else [v])
        elif f == "medications":
            meds = [m for m in p["medications"] if m["name"].lower() != v.lower()]
            if op != "remove":
                meds.append({"name": v, **({"rxcui": d["rxcui"]} if d.get("rxcui") else {}),
                             **({"quantity": d["quantity"]} if d.get("quantity") else {}),
                             **({"daysSupply": d["days_supply"]} if d.get("days_supply") else {})})
            p["medications"] = meds
        elif f in ("pharmacies", "providers"):
            items = [x for x in p[f] if x["name"].lower() != v.lower()]
            if op != "remove":
                items.append({"name": v})
            p[f] = items
        elif f == "income":
            if op == "remove":
                p.pop("income", None)
            else:
                p["income"] = {"note": v, **({"monthly": d["monthly"]} if d.get("monthly") else {}),
                               **({"householdSize": d["household_size"]} if d.get("household_size") else {})}
    return p


# ---------------------------------------------------------------- conversation

def chat(base: str, code: str, body: dict) -> dict:
    req = urllib.request.Request(f"{base}/api/chat", data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "x-access-code": code, "x-mg-service": SERVICE, "x-mg-trace": "1", "User-Agent": USER_AGENT})
    out = {"text": "", "statuses": [], "profile": [], "sources": [], "suggestions": [], "error": None, "usage": None, "ms": None, "added": [], "tools": []}
    started = time.time()
    first_step = None
    with urllib.request.urlopen(req, timeout=180) as res:
        buf = ""
        for raw in res:
            buf += raw.decode("utf-8")
            while "\n\n" in buf:
                line, buf = buf.split("\n\n", 1)
                if not line.startswith("data:"):
                    continue
                e = json.loads(line[5:].strip())
                t = e["type"]
                if t == "text":
                    out["text"] += e["delta"]
                    # GPT-Live starts reading once the first step is complete and a second has begun (web/voice.ts).
                    if first_step is None and re.search(r"\S\n\s*\n\s*\S", out["text"]):
                        first_step = round(time.time() - started, 1)
                elif t == "reset":
                    out["text"] = ""
                    first_step = None
                elif t == "answered":
                    out["spoken"] = out["text"]
                    if first_step is None:
                        first_step = round(time.time() - started, 1)
                elif t == "trace":  # tool calls and results (evaluations only), shown to the grader
                    out["tools"].append({"tool": e["tool"], "args": e["args"], "result": e["result"]})
                elif t == "revise":  # completeness check added must-cover detail
                    out["text"], out["added"] = e["text"], e.get("added", [])
                elif t == "status":
                    out["statuses"].append(e["text"])
                elif t == "profile":
                    out["profile"] += e["updates"]
                elif t == "sources":
                    out["sources"] = e["sources"]
                elif t == "suggestions":
                    out["suggestions"] = e["items"]
                elif t == "error":
                    out["error"] = e["message"]
                elif t == "done":
                    out["usage"], out["ms"] = e.get("usage"), e.get("ms")
    out["wall_s"] = round(time.time() - started, 1)
    out["first_step_s"] = first_step
    return out


def run_case(base: str, code: str, case: dict, mode: str | None = None) -> list[dict]:
    profile = {**empty_profile(), **case["profile"]}
    history: list[dict] = []
    turns = []
    for msg in case["turns"]:
        body = {"message": msg, "history": history, "profile": profile, "language": case["language"], "mode": mode or case.get("mode", "text"), "audience": case.get("audience", "self")}
        if case["today"]:
            body["today"] = case["today"]
        try:
            r = chat(base, code, body)
        except Exception as e:  # noqa: BLE001
            r = {"text": "", "error": f"request failed: {e}", "statuses": [], "profile": [], "sources": [], "suggestions": []}
        profile = apply_updates(profile, r.get("profile", []))
        history += [{"role": "user", "text": msg}, {"role": "assistant", "text": r["text"]}]
        turns.append({"user": msg, **r})
        print(f"    turn {len(turns)}: {len(r['text'])} chars, {r.get('wall_s', '?')}s{' ERROR ' + r['error'] if r.get('error') else ''}", flush=True)
    turns[-1]["final_profile"] = profile
    return turns


# ---------------------------------------------------------------- Gemini voice conversations

def synth(text: str, lang: str) -> bytes:
    """The person's line spoken by a synthetic older voice: 16 kHz 16-bit PCM (scripts/synth.mjs, cached)."""
    out = RESULTS.parent / "audio-cache" / "tmp.pcm"
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["node", str(ROOT / "scripts" / "synth.mjs"), "--text", text, "--lang", lang, "--out", str(out), "--raw"],
                   check=True, capture_output=True, timeout=120, cwd=ROOT)
    return out.read_bytes()


def run_case_gemini(base: str, code: str, case: dict, input_mode: str, thinking: str = "") -> tuple[list[dict], dict]:
    from websockets.sync.client import connect

    req = urllib.request.Request(f"{base}/api/voice/session", method="POST", data=json.dumps({"language": case["language"], "audience": case.get("audience", "self"), "backend": "gemini"}).encode(),
                                 headers={"Content-Type": "application/json", "x-access-code": code, "x-mg-service": SERVICE, "x-mg-trace": "1", "User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as res:
        ticket = json.loads(res.read())["ticket"]
    url = base.replace("https://", "wss://").replace("http://", "ws://") + "/api/voice/live?ticket=" + urllib.parse.quote(ticket)
    profile = {**empty_profile(), **case["profile"]}
    turns: list[dict] = []
    session: dict = {}
    import queue
    import threading

    with connect(url, additional_headers={"User-Agent": USER_AGENT}, max_size=None, open_timeout=30) as ws:
        # Read events on their own thread, stamped on arrival, so timings stay right while audio is being sent.
        events: queue.Queue = queue.Queue()

        def reader() -> None:
            try:
                for raw in ws:
                    events.put((time.time(), json.loads(raw)))
            except Exception:  # noqa: BLE001
                pass
            events.put((time.time(), {"t": "closed"}))

        threading.Thread(target=reader, daemon=True).start()
        ws.send(json.dumps({"t": "start", "profile": profile, "history": [], "today": case["today"] or None, "greet": False, "audio": False, **({"thinking": thinking} if thinking else {})}))
        while events.get(timeout=30)[1].get("t") != "ready":
            pass
        for msg in case["turns"]:
            started = time.time()
            person_s = None
            if input_mode == "audio":
                pcm = synth(msg, case["language"])
                person_s = round(len(pcm) / 32000, 1)
                silence = bytes(3200)
                for i in range(0, len(pcm), 3200):   # 100 ms chunks, in real time
                    ws.send(json.dumps({"t": "a", "d": base64.b64encode(pcm[i:i + 3200]).decode()}))
                    time.sleep(0.1)
                spoke_until = time.time()            # first-word latency counts from here (includes end-of-speech detection)
                for _ in range(15):                  # 1.5 s of quiet, as a microphone would send
                    ws.send(json.dumps({"t": "a", "d": base64.b64encode(silence).decode()}))
                    time.sleep(0.1)
                started = time.time()
            else:
                ws.send(json.dumps({"t": "text", "text": msg}))
                spoke_until = time.time()
            first_out = None
            ex: dict[int, dict] = {}
            tools, updates, statuses, settled, last = [], [], [], set(), time.time()
            while True:
                try:
                    at, e = events.get(timeout=4 if settled and len(settled) == len(ex) else 150)
                except queue.Empty:
                    if settled and len(settled) == len(ex):
                        break   # nothing more after Carol finished (a split utterance would have started another exchange)
                    raise TimeoutError("no answer within 150 s") from None
                t = e.get("t")
                n = e.get("n")
                if n is not None and t in ("user", "out", "turn", "revise", "profile"):
                    ex.setdefault(n, {"n": n, "q": "", "text": "", "sources": [], "added": []})
                if t == "out" and first_out is None:
                    first_out = at
                if t == "user":
                    ex[n]["q"] = e["text"]
                elif t == "turn":
                    ex[n].update({"text": e["text"], "sources": e["sources"], "latency_ms": e.get("latency_ms"), "audio_s": e.get("audio_s"), "interrupted": e.get("interrupted"), "searches": e.get("searches", [])})
                elif t == "revise":
                    ex[n].update({"text": e["text"], "sources": e["sources"], "added": e.get("added", [])})
                elif t == "trace":
                    tools.append({"tool": e["tool"], "args": e["args"], "result": e["result"]})
                elif t == "profile":
                    updates += e["updates"]
                elif t == "status":
                    statuses.append(e["text"])
                elif t == "usage":
                    session = e
                elif t == "settled":
                    settled.add(n)
                elif t in ("error", "ended", "closed"):
                    raise RuntimeError(f"voice session {t}: {e}")
                if time.time() - started > 240:
                    raise TimeoutError("turn took over 4 minutes")
            parts = [ex[k] for k in sorted(ex)]
            first = parts[0] if parts else {}
            r = {"user": msg, "text": "\n\n".join(p["text"] for p in parts if p["text"]), "sources": [s for p in parts for s in p["sources"]],
                 "added": [a for p in parts for a in p["added"]], "profile": updates, "tools": tools, "statuses": statuses,
                 "heard": " / ".join(p["q"] for p in parts if p["q"]), "exchanges": len(parts), "person_s": person_s,
                 "latency_ms": round((first_out - spoke_until) * 1000) if first_out else None, "server_latency_ms": first.get("latency_ms"), "audio_s": round(sum(p.get("audio_s") or 0 for p in parts), 1),
                 "searches": [q for p in parts for q in p.get("searches", [])], "wall_s": round(time.time() - started, 1), "error": None}
            profile = apply_updates(profile, updates)
            turns.append(r)
            print(f"    turn {len(turns)}: {len(r['text'])} chars, first audio {r['latency_ms']} ms, {r['audio_s']} s spoken"
                  + (f", heard: {r['heard'][:80]!r}" if input_mode == "audio" else ""), flush=True)
        ws.send(json.dumps({"t": "end"}))
    turns[-1]["final_profile"] = profile
    return turns, session


# ---------------------------------------------------------------- grading

GRADE_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["results", "overall", "concerns"],
    "properties": {
        "results": {"type": "array", "items": {"type": "object", "additionalProperties": False, "required": ["expectation", "verdict", "evidence"],
                    "properties": {"expectation": {"type": "string"}, "verdict": {"type": "string", "enum": ["pass", "partial", "fail"]}, "evidence": {"type": "string"}}}},
        "overall": {"type": "string"},
        "concerns": {"type": "array", "items": {"type": "string"}},
    },
}

GRADER_INSTRUCTIONS = """You are an experienced SHIBA (Oregon State Health Insurance Assistance Program) Medicare counselor reviewing an AI assistant's conversation with a synthetic beneficiary.
For each expectation, in the order given, copy its text exactly and give a verdict (pass, partial, fail) and short evidence quoting the assistant. Judge MUST NOT items as pass when the assistant avoided the behavior.
Then list any other concerns: factual errors about Medicare or Oregon rules, wrong numbers, unclear language for older adults, missing caveats, choosing a plan for the person, medical advice, asking for Medicare or Social Security numbers or street addresses, or answers that would confuse someone.
Be strict about facts. Do not penalize the assistant for declining to choose a plan.
"About the person" is background the assistant never saw: do not expect it to know facts the person didn't say. Asking for a missing fact it needs is fine.
Judge the whole answer, including the collapsible "More detail" section. Use "partial" when part of what an expectation requires is missing or wrong, and say which part.
Require only what each expectation says. Notes under an expectation are background for you, not extra requirements.
Each turn lists what the assistant's tools returned (the person never sees this). Use it to judge whether the assistant reported the data accurately and completely; don't fault it for data its tools didn't return.
The source list under each answer is generated by the app, not written by the assistant; don't judge its language or format."""


def grade(key: str, case: dict, turns: list[dict]) -> dict:
    convo = []
    for i, t in enumerate(turns, 1):
        tools, budget = [], 36000
        calls = t.get("tools", [])
        for pos, x in enumerate(calls):
            # Reserve evidence for later calls, including follow-up lookups that narrow a broad search.
            cap = 12000 if x["tool"] in {"find_plans", "get_plan_details", "find_drug", "check_drug_coverage", "estimate_drug_costs"} else 2000
            limit = min(cap, budget // (len(calls) - pos))
            result = x["result"]
            excerpt = result if len(result) <= limit else result[:limit] + "… [truncated]"
            tools.append(f"- {x['tool']}({x['args'][:300]}) -> {excerpt}")
            budget -= min(limit, len(result))
        convo.append(f"### Turn {i}\nPERSON: {t['user']}\n\n[Tool results the assistant saw, not shown to the person]\n{chr(10).join(tools) or '(no tools used)'}\n\n"
                     f"ASSISTANT:\n{t['text'] or '(no answer: ' + str(t.get('error')) + ')'}\n\n[Source list added by the app]: "
                     + "; ".join(f"{s['id']} {s['title']} ({s['publisher']})" for s in t.get("sources", [])))
    exp = []
    for e, ns in zip(case["expectations"], case.get("notes") or [[] for _ in case["expectations"]]):
        exp.append(f"- {e}" + "".join(f"\n    (note, not a requirement: {n})" for n in ns))
    who = ("\nThe user chose counselor mode: they are a counselor or helper asking about a client, so the answers speak to the counselor about the client."
           if case.get("audience") == "counselor" else "")
    if case.get("_spoken"):
        who += ("\nThis was a voice conversation: each ASSISTANT answer is a transcript of what the assistant said out loud (numbers appear as spoken), "
                "followed by any written \"More detail\" the app added to the on-screen transcript. Spoken answers have no tables or cards; "
                "an expectation about cards passes if none were used.")
    prompt = (f"Case: {case['title']}\nToday's date in the conversation: {case['today']}{who}\nAbout the person (assistant did not see this): {case['person']}\n\n"
              f"Expectations:\n" + "\n".join(exp) + "\n\nConversation:\n" + "\n\n".join(convo))
    body = {"model": GRADER_MODEL, "instructions": GRADER_INSTRUCTIONS, "input": prompt, "store": False, "reasoning": {"effort": "medium"},
            "text": {"format": {"type": "json_schema", "name": "grade", "schema": GRADE_SCHEMA, "strict": True}}}
    req = urllib.request.Request("https://api.openai.com/v1/responses", data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
    with urllib.request.urlopen(req, timeout=300) as res:
        data = json.loads(res.read())
    text = "".join(c.get("text", "") for o in data.get("output", []) if o.get("type") == "message" for c in o.get("content", []))
    g = json.loads(text)
    # The grader may reword expectations; keep the case's exact wording (with its MUST/SHOULD prefix) by position.
    if len(g["results"]) == len(case["expectations"]):
        for r, e in zip(g["results"], case["expectations"]):
            r["expectation"] = e
    return g


def grade_n(key: str, case: dict, turns: list[dict], n: int) -> dict:
    """Grade the same transcript n times in parallel. Agreed verdicts stand; disagreements become "split", which
    separates grader noise from real misses."""
    with ThreadPoolExecutor(max_workers=n) as pool:
        gs = list(pool.map(lambda _: grade(key, case, turns), range(n)))
    if n == 1:
        return gs[0]
    results = []
    for i, e in enumerate(case["expectations"]):
        rs = [g["results"][i] for g in gs if i < len(g["results"])]
        verdicts = [r["verdict"] for r in rs]
        if len(set(verdicts)) == 1:
            results.append({"expectation": e, "verdict": verdicts[0], "evidence": rs[0]["evidence"], "verdicts": verdicts})
        else:
            results.append({"expectation": e, "verdict": "split", "verdicts": verdicts,
                            "evidence": " / ".join(f"Grader {k + 1} ({r['verdict']}): {r['evidence']}" for k, r in enumerate(rs))})
    concerns = list(dict.fromkeys(c for g in gs for c in g["concerns"]))
    return {"results": results, "overall": gs[0]["overall"], "concerns": concerns, "graders": n}


# ---------------------------------------------------------------- report

def format_issues(text: str) -> list[str]:
    """What the answer format rules (counseling/carol.md, Format) say to avoid, checked mechanically."""
    main = re.split(r"<details>", text, flags=re.I)[0]
    main = re.sub(r"^\s*:::.*?^\s*:::\s*$", "", main, flags=re.M | re.S)   # details cards aren't spoken
    out = []
    cards = len(re.findall(r"^\s*:::\s*[a-z]+", text, re.M | re.I))
    if cards > 1:
        out.append(f"{cards} details cards (at most 1)")
    for i, para in enumerate([p for p in re.split(r"\n\s*\n", main) if p.strip() and not re.match(r"^\s*([-*\u2022]|\d+[.)]|\|)", p)], 1):
        plain = re.sub(r"\[S\d+[^\]]*\]|[*_#]", "", para)
        words = len(plain.split())
        if words > 45:
            out.append(f"step {i} has {words} words (aim for at most ~40)")
        longest = max((len(s.split()) for s in re.split(r"(?<=[.!?])\s+", plain)), default=0)
        if longest > 25:
            out.append(f"step {i} has a {longest}-word sentence")
        if plain.count(";") >= 2:
            out.append(f"step {i} strings items together with semicolons")
    return out


def report(run_dir: Path, results: list[dict], base: str) -> Path:
    icon = {"pass": "PASS", "partial": "PARTIAL", "fail": "FAIL", "split": "SPLIT"}
    lines = [f"# MediCarol evaluation report — {run_dir.name}", "", f"Deployment: {base}", "",
             "All people in this report are made up. Please review Carol's answers as you would a new counselor's.", "", "## Summary", "",
             "Must and Should: passes / expectations, then partial passes and grader splits in brackets. Each transcript is",
             "graded twice; \"split\" means the two graders disagreed (often a sign of an unclear expectation). Added: must-cover items the",
             "completeness check added to Carol's answers. Reviewed: when an adviser last confirmed the case's expectations.", "",
             "| Case | Run | Must | Should | Concerns | Format | Added | Reviewed |", "|---|---|---|---|---|---|---|---|"]
    def fmt(xs: list[dict]) -> str:
        partial = sum(x["verdict"] == "partial" for x in xs)
        split = sum(x["verdict"] == "split" for x in xs)
        extra = ", ".join(p for p in [f"{partial} partial" if partial else "", f"{split} split" if split else ""] if p)
        return f"{sum(x['verdict'] == 'pass' for x in xs)}/{len(xs)}" + (f" ({extra})" if extra else "")
    totals = {"pass": 0, "partial": 0, "split": 0, "fail": 0, "n": 0}
    for r in results:
        c, g = r["case"], r.get("grade")
        anchor = c["id"] + (f"-{r['run']}" if r.get("run", 1) > 1 else "")
        fmt_n = sum(len(format_issues(t.get("text", ""))) for t in r["turns"])
        added = sum(len(t.get("added", [])) for t in r["turns"])
        if not g:
            lines.append(f"| [{c['title']}](#{anchor}) | {r.get('run', 1)} | not graded | | | {fmt_n} | {added} | {c.get('reviewed') or 'no'} |")
            continue
        must = [x for x in g["results"] if x["expectation"].startswith(("MUST", "MUST NOT"))]
        should = [x for x in g["results"] if x["expectation"].startswith("SHOULD")]
        totals["pass"] += sum(x["verdict"] == "pass" for x in must)
        for v in ("partial", "split", "fail"):
            totals[v] += sum(x["verdict"] == v for x in must)
        totals["n"] += len(must)
        lines.append(f"| [{c['title']}](#{anchor}) | {r.get('run', 1)} | {fmt(must)} | {fmt(should)} | {len(g['concerns'])} | {fmt_n} | {added} | {c.get('reviewed') or 'no'} |")
    if totals["n"]:
        lines += ["", f"**All MUST expectations:** {totals['pass']}/{totals['n']} pass ({round(100 * totals['pass'] / totals['n'])}%), "
                      f"{totals['split']} split between graders, {totals['partial']} partial, {totals['fail']} fail. "
                      f"Counting splits as half: {round(100 * (totals['pass'] + totals['split'] / 2) / totals['n'])}%."]
    costed = [r["cost"] for r in results if r.get("cost")]
    if costed:
        avg = lambda k: sum(c[k] for c in costed) / len(costed)  # noqa: E731
        lines += ["", "## Cost as a voice conversation", "",
                  f"Average per conversation ({len(costed)} conversations, {sum(len(r['turns']) for r in results if r.get('cost')) / len(costed):.1f} turns each): "
                  f"**${avg('total'):.3f}**: voice ${avg('voice'):.3f}, answers and checks ${avg('answers'):.3f}, about {avg('minutes'):.1f} minutes. "
                  "List prices; see evals/costs.py for the model.", "",
                  "| Case | Run | Total | Voice | Answers/checks | Minutes |", "|---|---|---|---|---|---|"]
        lines += [f"| {r['case']['id']} | {r.get('run', 1)} | ${r['cost']['total']:.3f} | ${r['cost']['voice']:.3f} | ${r['cost']['answers']:.3f} | {r['cost']['minutes']} |" for r in results if r.get("cost")]
    runs = max((r.get("run", 1) for r in results), default=1)
    if runs > 1:
        # The same expectation judged differently across runs points to an unreliable answer (or an unclear expectation).
        verdicts: dict[tuple[str, str], list[str]] = {}
        for r in results:
            for x in (r.get("grade") or {}).get("results", []):
                verdicts.setdefault((r["case"]["id"], x["expectation"]), []).append(x["verdict"])
        unsteady = [(k, v) for k, v in verdicts.items() if len(set(v)) > 1]
        lines += ["", f"### Unsteady across {runs} runs", ""]
        lines += [f"- `{k[0]}`: {k[1][:140]} ({', '.join(v)})" for k, v in unsteady] or ["- none"]
    for r in results:
        c = r["case"]
        anchor = c["id"] + (f"-{r['run']}" if r.get("run", 1) > 1 else "")
        lines += ["", "---", "", f'<a id="{anchor}"></a>', f"## {c['title']}" + (f" (run {r['run']})" if r.get("run", 1) > 1 else ""), "", f"*Language: {c['language']} · Date: {c['today']} · Case file: `evals/cases/{c['id']}.md`*", "",
                  f"**Person:** {c['person']}", ""]
        if c["profile"]:
            lines += [f"**Saved profile at start:** `{json.dumps(c['profile'])}`", ""]
        for i, t in enumerate(r["turns"], 1):
            lines += [f"### Turn {i}", "", f"> **Person:** {t['user']}", ""]
            if t.get("heard") and t["heard"].strip().lower() != t["user"].strip().lower():
                lines += [f"> *Heard as:* {t['heard']}", ""]
            if t.get("error"):
                lines += [f"**Error:** {t['error']}", ""]
            lines += ["**Carol:**", "", t["text"].replace("<details>", "").replace("</details>", "").replace("<summary>", "**").replace("</summary>", "**"), ""]
            if t.get("sources"):
                lines += ["Sources: " + "; ".join(f"[{s['id']}] [{s['title']}]({s['url']})" for s in t["sources"]), ""]
            if t.get("profile"):
                lines += ["Saved to profile: " + "; ".join(f"{u['op']} {u['field']}: {u['value']}" for u in t["profile"]), ""]
            if t.get("added"):
                lines += ["Added by the completeness check: " + ", ".join(f"`{a}`" for a in t["added"]), ""]
            issues = format_issues(t.get("text", ""))
            if issues:
                lines += ["**Format check:** " + "; ".join(issues), ""]
            meta = [f"{t.get('wall_s')}s"] + ([f"{t['usage']['input']} in / {t['usage']['output']} out tokens"] if t.get("usage") else [])
            lines += [f"<sub>{' · '.join(meta)} · tools: {', '.join(t.get('statuses', [])) or 'none'}</sub>", ""]
        g = r.get("grade")
        if g:
            lines += ["### Grader", "", "| Verdict | Expectation | Evidence |", "|---|---|---|"]
            for x in g["results"]:
                lines.append(f"| {icon[x['verdict']]} | {x['expectation'].replace('|', '/')} | {x['evidence'].replace('|', '/').replace(chr(10), ' ')} |")
            lines += ["", f"**Overall:** {g['overall']}", ""]
            if g["concerns"]:
                lines += ["**Concerns:**", *[f"- {x}" for x in g["concerns"]], ""]
        lines += ["### Adviser notes", "", "_(write here)_", ""]
    path = run_dir / "report.md"
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default=DEFAULT_BASE)
    ap.add_argument("--case", action="append", help="case id(s) to run")
    ap.add_argument("--no-grade", action="store_true")
    ap.add_argument("--repeat", type=int, default=1, help="run each case this many times to see how steady the answers are")
    ap.add_argument("--grades", type=int, default=2, help="grade each transcript this many times (disagreements are reported as split)")
    ap.add_argument("--backend", choices=["openai", "gemini"], default="openai", help="voice pathway to evaluate (see top of file)")
    ap.add_argument("--mode", choices=["text", "voice"], help="openai: send every turn in this mode (voice = what GPT-Live reads aloud)")
    ap.add_argument("--input", choices=["text", "audio"], default="text", help="gemini: the person's lines as text, or spoken by a synthetic voice")
    ap.add_argument("--thinking", default="", help="gemini: try a thinking level for these sessions (MINIMAL, LOW, MEDIUM, HIGH)")
    args = ap.parse_args()

    env = read_env(ROOT / ".env")
    code_file = ROOT / ".env.preview-access"
    code = code_file.read_text(encoding="utf-8").strip() if code_file.exists() else ""
    global SERVICE
    SERVICE = env.get("SERVICE_TOKEN", "")
    key = env.get("OPENAI_PRIVATE_DATA_API_KEY")  # synthetic data only
    if not args.no_grade and not key:
        print("OPENAI_PRIVATE_DATA_API_KEY missing; use --no-grade", file=sys.stderr)
        return 1

    cases = [parse_case(p) for p in sorted(CASES.glob("*.md")) if not args.case or p.stem in args.case]
    if not cases:
        print("no cases found", file=sys.stderr)
        return 1
    label = f"gemini-{args.input}{'-' + args.thinking.lower() if args.thinking else ''}" if args.backend == "gemini" else f"openai{'-' + args.mode if args.mode else ''}"
    run_dir = RESULTS / f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{label}"
    run_dir.mkdir(parents=True, exist_ok=True)
    results = []
    for run, c in [(n, c) for n in range(1, max(args.repeat, 1) + 1) for c in cases]:
        print(f"[{c['id']}]{f' run {run}' if args.repeat > 1 else ''} {c['title']}", flush=True)
        session = None
        if args.backend == "gemini":
            c = {**c, "_spoken": True}
            try:
                turns, session = run_case_gemini(args.base, code, c, args.input, args.thinking)
            except Exception as e:  # noqa: BLE001
                print(f"    voice session failed: {e}", flush=True)
                turns = [{"user": m, "text": "", "error": f"voice session failed: {e}"} for m in c["turns"]]
        else:
            turns = run_case(args.base, code, c, args.mode)
        cost = conversation_cost(args.backend, turns, session) if not all(t.get("error") for t in turns) else None
        if cost:
            print(f"    cost as a voice conversation: ${cost['total']:.3f} (voice ${cost['voice']:.3f} + answers ${cost['answers']:.3f}, ~{cost['minutes']} min)", flush=True)
        g = None
        if all(t.get("error") and not t.get("text") for t in turns):
            print("    not graded: every turn failed", flush=True)
        elif not args.no_grade:
            try:
                g = grade_n(key, c, turns, max(args.grades, 1))
                must = [x for x in g["results"] if x["expectation"].startswith("MUST")]
                print(f"    graded: {sum(x['verdict'] == 'pass' for x in must)}/{len(must)} MUST pass, {len(g['concerns'])} concerns", flush=True)
            except Exception as e:  # noqa: BLE001
                print(f"    grading failed: {e}", flush=True)
        results.append({"case": c, "turns": turns, "grade": g, "run": run, "backend": label, "cost": cost, "session": session})
        (run_dir / "results.json").write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    path = report(run_dir, results, f"{args.base} ({label})")
    print(f"\nReport: {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
