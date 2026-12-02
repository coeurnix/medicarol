"""Drug names from RxNorm Current Prescribable Content (no license required)."""
from __future__ import annotations

import io
import re
import zipfile

from .common import log
from .sources import artifact_path, artifacts

PRODUCT_TTYS = {"SCD", "SBD", "GPCK", "BPCK"}
UNIT = r"(?:MG|MCG|UNT|ML|MEQ|MG/ML|MCG/ML|UNT/ML|MG/HR|MCG/HR|%|MMOL|ACTUAT|MG/ACTUAT|MCG/ACTUAT|IU|BAU|PNU|CELLS)"


def _ingredients(name: str) -> str:
    # 'amlodipine 5 MG / benazepril hydrochloride 10 MG Oral Capsule' -> 'amlodipine; benazepril hydrochloride'
    head = re.split(r"\s+(?:Oral|Topical|Injectable|Ophthalmic|Otic|Nasal|Rectal|Vaginal|Transdermal|Inhal|Sublingual|Buccal|Chewable|Extended|Delayed|Prefilled|Auto-Injector|Pen|Cartridge|Metered|Dry|Powder|Solution|Suspension|Tablet|Capsule|Cream|Ointment|Gel|Patch|Spray|Kit|Pack)\b", name, maxsplit=1)[0]
    head = re.sub(r"^\{.*?\}\s*", "", head)
    parts = [re.sub(rf"\s+[\d.,]+\s*{UNIT}.*$", "", p.strip(), flags=re.I) for p in head.split(" / ")]
    return "; ".join(p for p in parts if p)


def _dose_form(name: str) -> str | None:
    m = re.search(rf"[\d.]+\s*{UNIT}\s+(.*?)(?:\s*\[.*\])?$", name)
    return m.group(1) if m else None


def build(con) -> None:
    path = artifact_path("rxnorm-prescribe", "current")
    if not path:
        raise SystemExit("rxnorm: artifact missing; run fetch")
    art = artifacts()["rxnorm-prescribe"]["current"]
    con.execute("INSERT OR REPLACE INTO source VALUES (?,?,?,?,?,?,?,?,?,?)", (
        "rxnorm-prescribe", f"RxNorm Current Prescribable Content ({art['filename']})", "U.S. National Library of Medicine",
        "https://www.nlm.nih.gov/research/umls/rxnorm/docs/rxnormfiles.html", "en", "dataset", None,
        f"{art['stamp'][4:8]}-{art['stamp'][0:2]}-{art['stamp'][2:4]}" if art.get("stamp") else None, art["retrieved"], None))
    names: dict[str, tuple[str, str]] = {}   # rxcui -> (tty, name)
    synonyms: dict[str, set[str]] = {}
    with zipfile.ZipFile(path) as z:
        conso = next(n for n in z.namelist() if n.endswith("RXNCONSO.RRF"))
        for line in io.TextIOWrapper(z.open(conso), encoding="utf-8"):
            f = line.split("|")
            rxcui, sab, tty, s, suppress = f[0], f[11], f[12], f[14], f[16]
            if sab != "RXNORM" or suppress not in ("N", ""):
                continue
            if tty in PRODUCT_TTYS:
                names[rxcui] = (tty, s)
            elif tty in ("PSN", "SY", "TMSY"):
                synonyms.setdefault(rxcui, set()).add(s)
        rel = next(n for n in z.namelist() if n.endswith("RXNREL.RRF"))
        brand_of: dict[str, str] = {}
        for line in io.TextIOWrapper(z.open(rel), encoding="utf-8"):
            f = line.split("|")
            a, rela, b = f[0], f[7], f[4]
            if rela not in ("tradename_of", "has_tradename"):
                continue
            ta, tb = names.get(a, ("", ""))[0], names.get(b, ("", ""))[0]
            if ta == "SBD" and tb == "SCD":
                brand_of[a] = b
            elif tb == "SBD" and ta == "SCD":
                brand_of[b] = a
            elif ta == "BPCK" and tb == "GPCK":
                brand_of[a] = b
            elif tb == "BPCK" and ta == "GPCK":
                brand_of[b] = a
    rows, fts = [], []
    for rxcui, (tty, name) in names.items():
        brand = None
        m = re.search(r"\[([^\]]+)\]\s*$", name)
        if tty in ("SBD", "BPCK") and m:
            brand = m.group(1)
        generic = brand_of.get(rxcui)
        ingredients = _ingredients(names[generic][1] if generic else re.sub(r"\s*\[.*\]$", "", name))
        syn = "; ".join(sorted(synonyms.get(rxcui, set())))
        rows.append((rxcui, name, tty, brand, generic, ingredients, _dose_form(name), syn or None))
        fts.append((rxcui, name, brand or "", ingredients, syn))
    con.executemany("INSERT INTO drug VALUES (?,?,?,?,?,?,?,?)", rows)
    con.executemany("INSERT INTO drug_fts (rxcui, name, brand, ingredients, synonyms) VALUES (?,?,?,?,?)", fts)
    log(f"rxnorm: {len(rows):,} prescribable products ({sum(1 for r in rows if r[3]):,} branded, {len(brand_of):,} brand->generic links)")
