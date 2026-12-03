"""What a voice conversation costs on each pathway, from the token counts an evaluation run records.

List prices, USD, checked 2026-12-02 (developers.openai.com/api/docs/pricing, aistudio.google.com/docs/pricing).
Update them here when prices change.

OpenAI pathway (VOICE_BACKEND=openai): GPT-Live listens and speaks, billed per second of session ($0.05 a minute
while active, which includes listening, speaking and waiting for the answer); Sol writes each answer (prompt caching:
cached input at 5% of the input price, cache writes at 125%); Luna runs the completeness check and summaries.

Gemini pathway (VOICE_BACKEND=gemini): Gemini Live bills tokens, with no prompt caching, so every generation (each
reply, and each round after a tool call) pays for the whole context again, including earlier audio. Luna runs the
completeness check and summaries. Google Search grounding is free for the first 5,000 searches a month (shared across
Gemini 3+ models), then $14 per 1,000.

GPT-Live session length isn't measured by a text evaluation, so it is modeled per exchange (see voice_minutes):
the person speaking, Carol preparing the answer, Carol speaking it, and a short pause before the person replies.
"""

from __future__ import annotations

import re

OPENAI = {  # USD per 1M tokens
    "gpt-6.2-sol": {"input": 2.00, "cached": 0.10, "write": 2.50, "output": 10.00},
    "gpt-6-luna": {"input": 0.10, "cached": 0.01, "write": 0.125, "output": 0.50},
}
GPT_LIVE_PER_MIN = 0.05
GEMINI_LIVE = {"textIn": 0.75, "audioIn": 3.00, "mediaIn": 1.00, "textOut": 4.50, "audioOut": 12.00}  # thinking = text output
SEARCH_AFTER_FREE = 14.00 / 1000

PERSON_WORDS_PER_S = 2.3   # an older adult speaking (when the person's turn was typed, not synthesized)
CAROL_WORDS_PER_S = 2.5    # GPT-Live reading Carol's answer, unhurried (~150 words a minute)
REPLY_PAUSE_S = 2.0        # before the person starts to answer
GPT_LIVE_START_S = 0.7     # GPT-Live starts reading once the first step arrives


def openai_tokens(models: dict[str, dict]) -> float:
    total = 0.0
    for model, u in (models or {}).items():
        p = OPENAI.get(model)
        if not p:
            raise KeyError(f"no price for {model}: add it to evals/costs.py")
        plain = max(0, u.get("input", 0) - u.get("cached", 0) - u.get("write", 0))
        total += (plain * p["input"] + u.get("cached", 0) * p["cached"] + u.get("write", 0) * p["write"] + u.get("output", 0) * p["output"]) / 1e6
    return total


def gemini_tokens(g: dict) -> float:
    if not g:
        return 0.0
    return (g.get("textIn", 0) * GEMINI_LIVE["textIn"] + g.get("audioIn", 0) * GEMINI_LIVE["audioIn"] + g.get("mediaIn", 0) * GEMINI_LIVE["mediaIn"]
            + (g.get("textOut", 0) + g.get("thoughts", 0)) * GEMINI_LIVE["textOut"] + g.get("audioOut", 0) * GEMINI_LIVE["audioOut"]) / 1e6


def spoken_words(markdown: str) -> int:
    """Words GPT-Live reads aloud from a written answer: the main part, without cards, citations or markup."""
    main = re.split(r"<details>", markdown, flags=re.I)[0]
    main = re.sub(r"^\s*:::.*?^\s*:::\s*$", "", main, flags=re.M | re.S)
    main = re.sub(r"\[S\d+[^\]]*\]|[*_#|>`]", " ", main)
    return len(main.split())


def voice_minutes(turns: list[dict]) -> float:
    """Modeled GPT-Live session length for an OpenAI-pathway conversation (greeting excluded on both pathways)."""
    s = 0.0
    for t in turns:
        person = t.get("person_s") or len(t["user"].split()) / PERSON_WORDS_PER_S
        wait = (t.get("first_step_s") or t.get("wall_s") or 5) + GPT_LIVE_START_S
        s += person + wait + spoken_words(t.get("spoken") or t.get("text", "")) / CAROL_WORDS_PER_S + REPLY_PAUSE_S
    return s / 60


def gemini_minutes(turns: list[dict]) -> float:
    """Gemini session length from what was measured (for comparison; Gemini bills tokens, not minutes)."""
    s = 0.0
    for t in turns:
        person = t.get("person_s") or len(t["user"].split()) / PERSON_WORDS_PER_S
        s += person + (t.get("latency_ms") or 0) / 1000 + (t.get("audio_s") or 0) + REPLY_PAUSE_S
    return s / 60


def conversation_cost(backend: str, turns: list[dict], session: dict | None = None) -> dict:
    """Cost of one evaluated conversation, as if it had been spoken. `session` = the Gemini run's final usage."""
    if backend == "openai":
        models: dict[str, dict] = {}
        for t in turns:
            for m, u in ((t.get("usage") or {}).get("models") or {}).items():
                acc = models.setdefault(m, {"input": 0, "cached": 0, "write": 0, "output": 0})
                for k in acc:
                    acc[k] += u.get(k, 0)
        minutes = voice_minutes(turns)
        live = minutes * GPT_LIVE_PER_MIN
        tokens = openai_tokens(models)
        return {"total": round(live + tokens, 4), "voice": round(live, 4), "answers": round(tokens, 4), "minutes": round(minutes, 2), "models": models}
    session = session or {}
    g = session.get("gemini") or {}
    voice = gemini_tokens(g)
    other = openai_tokens(session.get("openai") or {})
    return {"total": round(voice + other, 4), "voice": round(voice, 4), "answers": round(other, 4), "minutes": round(gemini_minutes(turns), 2),
            "searches": session.get("searches", 0), "rebuilds": session.get("rebuilds", 0), "gemini": g, "models": session.get("openai") or {},
            "search_cost_if_over_quota": round(session.get("searches", 0) * SEARCH_AFTER_FREE, 4)}
