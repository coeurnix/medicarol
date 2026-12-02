"""Part D: formularies, cost sharing, insulin, pharmacy networks and drug prices from the CMS public use files."""
from __future__ import annotations

import statistics
import zipfile
from pathlib import Path

from .common import log, num
from .sources import artifact_path, artifacts

# Pharmacy ZIP3 prefixes kept: Oregon plus nearby areas people commonly use across the border.
PHARMACY_ZIP3 = ("970", "971", "972", "973", "974", "975", "976", "977", "978", "979",
                 "986",   # Vancouver, WA
                 "993",   # Walla Walla / Tri-Cities, WA
                 "836",   # Payette / Fruitland, ID (Ontario area)
                 "960", "961")  # far northern California
DAYS = {"1": 30, "2": 90, "3": 0, "4": 60}
CHANNELS = [("retail_pref", "PREF"), ("retail_std", "NONPREF"), ("mail_pref", "MAIL_PREF"), ("mail_std", "MAIL_NONPREF")]


def _members(outer: zipfile.ZipFile, startswith: str) -> list[str]:
    return sorted(n for n in outer.namelist() if n.lower().startswith(startswith) and n.lower().endswith(".zip"))


def _lines(outer: zipfile.ZipFile, member: str):
    with zipfile.ZipFile(outer.open(member)) as inner:
        name = next(n for n in inner.namelist() if n.lower().endswith(".txt"))
        with inner.open(name) as fh:
            header = None
            for raw in fh:
                line = raw.decode("latin-1").rstrip("\r\n")
                if header is None:
                    header = line.split("|")
                    yield header
                    continue
                yield line


def _int(s: str) -> int:
    try:
        return int(float(s))
    except (TypeError, ValueError):
        return 0


def _plan_key(contract: str, plan: str, segment: str) -> str:
    return f"{contract}-{plan}-{int(segment or 0)}"


def choose_puf(year: int) -> tuple[Path | None, str | None, str | None]:
    """Use the newest of the monthly PUF and the quarterly SPUF for a year."""
    arts = artifacts()
    m = arts.get("cms-partd-puf", {}).get(str(year))
    q = arts.get("cms-partd-spuf", {}).get(str(year))
    best = max((a for a in (m, q) if a), key=lambda a: a.get("stamp") or "", default=None)
    if not best:
        return None, None, None
    ds = "cms-partd-puf" if best is m else "cms-partd-spuf"
    return artifact_path(ds, year), ds, best["stamp"]


def build(con, years: list[int], plan_keys: dict[int, set[str]]) -> None:
    for year in years:
        keys = plan_keys.get(year, set())
        path, ds, stamp = choose_puf(year)
        if not path or not keys:
            log(f"partd {year}: no PUF or no plans; skipping")
            continue
        art = artifacts()[ds][str(year)]
        source_id = f"{ds}-{year}"
        con.execute("INSERT OR REPLACE INTO source VALUES (?,?,?,?,?,?,?,?,?,?)", (
            source_id, f"CMS {year} Part D formulary and pharmacy network public use file ({art['filename']})",
            "Centers for Medicare & Medicaid Services", art["url"], "en", "dataset", year,
            f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}" if stamp and len(stamp) == 8 else None, art["retrieved"], None))
        contracts_plans = {k.rsplit("-", 1)[0] for k in keys}
        with zipfile.ZipFile(path) as outer:
            # Plan information: formulary id per plan.
            formularies: dict[str, str] = {}
            it = _lines(outer, _members(outer, "plan information")[0])
            h = {c: i for i, c in enumerate(next(it))}
            for line in it:
                f = line.split("|")
                key = _plan_key(f[h["CONTRACT_ID"]], f[h["PLAN_ID"]], f[h["SEGMENT_ID"]])
                if key in keys:
                    formularies[key] = f[h["FORMULARY_ID"]]
                    if f[h["PLAN_SUPPRESSED_YN"]] == "Y":
                        log(f"  note: {key} pharmacy data suppressed in Plan Finder")
            con.executemany("UPDATE plan SET formulary_id=? WHERE year=? AND plan_key=?", [(fid, year, k) for k, fid in formularies.items()])
            wanted_formularies = set(formularies.values())

            # Basic formulary
            rows = []
            it = _lines(outer, _members(outer, "basic drugs formulary")[0])
            h = {c: i for i, c in enumerate(next(it))}
            isel = h.get("SELECTED_DRUG_YN")
            for line in it:
                f = line.split("|")
                if f[h["FORMULARY_ID"]] not in wanted_formularies:
                    continue
                ql = None
                if f[h["QUANTITY_LIMIT_YN"]] == "Y":
                    amt, days = f[h["QUANTITY_LIMIT_AMOUNT"]].strip(), f[h["QUANTITY_LIMIT_DAYS"]].strip()
                    ql = f"{amt} per {days} days" if amt and days else "yes"
                rows.append((year, f[h["FORMULARY_ID"]], f[h["RXCUI"]], _int(f[h["TIER_LEVEL_VALUE"]]), ql,
                             1 if f[h["PRIOR_AUTHORIZATION_YN"]] == "Y" else 0, 1 if f[h["STEP_THERAPY_YN"]] == "Y" else 0,
                             1 if isel is not None and f[isel] == "Y" else 0, f[h["NDC"]]))
            con.executemany("INSERT OR REPLACE INTO formulary_drug VALUES (?,?,?,?,?,?,?,?,?)", rows)
            log(f"partd {year}: {len(wanted_formularies)} formularies, {len(rows):,} formulary rows")

            # Beneficiary cost sharing
            rows = []
            it = _lines(outer, _members(outer, "beneficiary cost")[0])
            h = {c: i for i, c in enumerate(next(it))}
            for line in it:
                f = line.split("|")
                key = _plan_key(f[h["CONTRACT_ID"]], f[h["PLAN_ID"]], f[h["SEGMENT_ID"]])
                if key not in keys:
                    continue
                for channel, suffix in CHANNELS:
                    rows.append((year, key, _int(f[h["COVERAGE_LEVEL"]]), _int(f[h["TIER"]]), DAYS.get(f[h["DAYS_SUPPLY"]], 0), channel,
                                 _int(f[h[f"COST_TYPE_{suffix}"]]), num(f[h[f"COST_AMT_{suffix}"]]), num(f[h[f"COST_MIN_AMT_{suffix}"]]),
                                 num(f[h[f"COST_MAX_AMT_{suffix}"]]), 1 if f[h["TIER_SPECIALTY_YN"]] == "Y" else 0,
                                 1 if f[h["DED_APPLIES_YN"]] == "Y" else 0))
            con.executemany("INSERT OR REPLACE INTO tier_cost VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", rows)

            # Insulin cost sharing (Inflation Reduction Act caps)
            rows = []
            it = _lines(outer, _members(outer, "insulin beneficiary cost")[0])
            h = {c.upper(): i for i, c in enumerate(next(it))}
            for line in it:
                f = line.split("|")
                key = _plan_key(f[h["CONTRACT_ID"]], f[h["PLAN_ID"]], f[h["SEGMENT_ID"]])
                if key not in keys:
                    continue
                for channel, suffix in [("retail_pref", "PREF"), ("retail_std", "NONPREF"), ("mail_pref", "MAIL_PREF"), ("mail_std", "MAIL_NONPREF")]:
                    rows.append((year, key, _int(f[h["TIER"]]), DAYS.get(f[h["DAYS_SUPPLY"]], 0), channel,
                                 num(f[h[f"COPAY_AMT_{suffix}_INSLN"]]), num(f[h[f"COIN_AMT_{suffix}_INSLN"]])))
            con.executemany("INSERT OR REPLACE INTO insulin_cost VALUES (?,?,?,?,?,?,?)", rows)

            # Excluded drugs covered as a supplemental benefit; indication-based coverage
            rows = []
            for prefix, kind in (("excluded drugs", "excluded-covered"), ("indication based", "indication-limited")):
                ms = _members(outer, prefix)
                if not ms:
                    continue
                it = _lines(outer, ms[0])
                h = {c: i for i, c in enumerate(next(it))}
                for line in it:
                    f = line.split("|")
                    cp = f"{f[h['CONTRACT_ID']]}-{f[h['PLAN_ID']]}"
                    if cp not in contracts_plans:
                        continue
                    tier = _int(f[h["TIER"]]) if "TIER" in h and f[h["TIER"]].strip() not in ("", ".") else None
                    detail = f[h["DISEASE"]].strip() if "DISEASE" in h else None
                    rows.append((year, cp, f[h["RXCUI"]], kind, tier, detail))
            con.executemany("INSERT OR IGNORE INTO plan_extra_drug VALUES (?,?,?,?,?,?)", rows)

            # Pharmacy networks (very large: stream and filter)
            n_rows = 0
            batch = []
            for member in _members(outer, "pharmacy networks"):
                it = _lines(outer, member)
                h = {c: i for i, c in enumerate(next(it))}
                ic, ip, iseg, inum, izip = h["CONTRACT_ID"], h["PLAN_ID"], h["SEGMENT_ID"], h["PHARMACY_NUMBER"], h["PHARMACY_ZIPCODE"]
                ipr, ipm, ir, im = h["PREFERRED_STATUS_RETAIL"], h["PREFERRED_STATUS_MAIL"], h["PHARMACY_RETAIL"], h["PHARMACY_MAIL"]
                for line in it:
                    if line[:5] not in _contracts_cache(contracts_plans):
                        continue
                    f = line.split("|")
                    key = _plan_key(f[ic], f[ip], f[iseg])
                    if key not in keys:
                        continue
                    mail = f[im] == "Y"
                    if not mail and not f[izip].startswith(PHARMACY_ZIP3):
                        continue
                    npi = f[inum][-10:]
                    batch.append((year, key, npi, 1 if f[ir] == "Y" else 0, 1 if mail else 0, 1 if f[ipr] == "Y" else 0, 1 if f[ipm] == "Y" else 0))
                    if len(batch) >= 50000:
                        con.executemany("INSERT OR REPLACE INTO plan_pharmacy VALUES (?,?,?,?,?,?,?)", batch)
                        n_rows += len(batch)
                        batch = []
                log(f"  {member}: {n_rows + len(batch):,} network rows so far")
            con.executemany("INSERT OR REPLACE INTO plan_pharmacy VALUES (?,?,?,?,?,?,?)", batch)
            n_rows += len(batch)
            log(f"partd {year}: {n_rows:,} plan-pharmacy rows")
        con.commit()

    _build_prices(con, years, plan_keys)


_cc: dict[int, set[str]] = {}


def _contracts_cache(contracts_plans: set[str]) -> set[str]:
    k = id(contracts_plans)
    if k not in _cc:
        _cc[k] = {cp[:5] for cp in contracts_plans}
    return _cc[k]


def _build_prices(con, years: list[int], plan_keys: dict[int, set[str]]) -> None:
    """Unit costs from the quarterly pricing file. Uses each year's own file when available,
    otherwise the most recent earlier year (flagged as an estimate by price_year < plan year)."""
    spufs = artifacts().get("cms-partd-spuf", {})
    price_years = sorted(int(y) for y in spufs)
    done = set()
    for year in years:
        candidates = [y for y in price_years if y <= year]
        if not candidates:
            continue
        py = candidates[-1]
        if py in done:
            continue
        done.add(py)
        path = artifact_path("cms-partd-spuf", py)
        art = spufs[str(py)]
        source_id = f"cms-partd-spuf-{py}"
        con.execute("INSERT OR REPLACE INTO source VALUES (?,?,?,?,?,?,?,?,?,?)", (
            source_id, f"CMS {py} Part D quarterly public use file with drug pricing ({art['filename']})",
            "Centers for Medicare & Medicaid Services", art["url"], "en", "dataset", py, None, art["retrieved"], None))
        keys = plan_keys.get(py) or set()
        # NDC -> RxCUI per plan from that year's formulary (the pricing file is keyed by proxy NDC).
        ndc_to_rxcui: dict[tuple[str, str], str] = {}
        plan_formulary: dict[str, str] = {}
        with zipfile.ZipFile(path) as outer:
            it = _lines(outer, _members(outer, "plan information")[0])
            h = {c: i for i, c in enumerate(next(it))}
            for line in it:
                f = line.split("|")
                key = _plan_key(f[h["CONTRACT_ID"]], f[h["PLAN_ID"]], f[h["SEGMENT_ID"]])
                if key in keys:
                    plan_formulary[key] = f[h["FORMULARY_ID"]]
            wanted = set(plan_formulary.values())
            it = _lines(outer, _members(outer, "basic drugs formulary")[0])
            h = {c: i for i, c in enumerate(next(it))}
            for line in it:
                f = line.split("|")
                if f[h["FORMULARY_ID"]] in wanted:
                    ndc_to_rxcui[(f[h["FORMULARY_ID"]], f[h["NDC"]])] = f[h["RXCUI"]]
            costs: dict[tuple[str, int], list[float]] = {}
            plan_rows = []
            contracts = {k[:5] for k in keys}
            member = _members(outer, "pricing file")[0]
            it = _lines(outer, member)
            h = {c: i for i, c in enumerate(next(it))}
            n = 0
            for line in it:
                if line[:5] not in contracts:
                    continue
                f = line.split("|")
                key = _plan_key(f[h["CONTRACT_ID"]], f[h["PLAN_ID"]], f[h["SEGMENT_ID"]])
                fid = plan_formulary.get(key)
                if not fid:
                    continue
                rx = ndc_to_rxcui.get((fid, f[h["NDC"]]))
                if not rx:
                    continue
                days = _int(f[h["DAYS_SUPPLY"]]) or 30
                cost = float(f[h["UNIT_COST"]] or 0)
                if cost <= 0:
                    continue
                costs.setdefault((rx, days), []).append(cost)
                if days in (30, 90):
                    plan_rows.append((py, key, rx, days, round(cost, 4)))
                n += 1
            log(f"prices {py}: {n:,} plan-drug price rows for {len(keys)} plans")
        agg = []
        for (rx, days), vals in costs.items():
            vals.sort()
            q = statistics.quantiles(vals, n=4) if len(vals) >= 4 else [vals[0], statistics.median(vals), vals[-1]]
            agg.append((py, rx, days, round(statistics.median(vals), 4), round(q[0], 4), round(q[-1], 4), len(vals), source_id))
        con.executemany("INSERT OR REPLACE INTO drug_price VALUES (?,?,?,?,?,?,?,?)", agg)
        # Keep 90-day plan prices only where they differ from the 30-day unit price.
        p30 = {(k, rx): c for (_, k, rx, d, c) in plan_rows if d == 30}
        slim = [r for r in plan_rows if r[3] == 30 or abs(r[4] - p30.get((r[1], r[2]), -1)) > 0.01 * r[4]]
        con.executemany("INSERT OR REPLACE INTO plan_drug_price VALUES (?,?,?,?,?)", slim)
        log(f"prices {py}: {len(agg):,} drug price summaries, {len(slim):,} plan-specific prices")
        con.commit()
