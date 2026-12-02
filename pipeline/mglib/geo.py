"""Counties and ZIP -> county mapping for the configured state."""
from __future__ import annotations

import io
import re
import zipfile

from .common import STATE, STATE_FIPS, STATE_SSA_PREFIX, log, now_iso
from .sources import artifact_path


def _norm_county(name: str) -> str:
    name = re.sub(r"\s+(County|Parish|Borough|Census Area)$", "", name.strip(), flags=re.I)
    return re.sub(r"[^a-z]", "", name.lower())


def build(con, puf_year: int) -> None:
    census = artifact_path("census-zcta-county", "current")
    puf = artifact_path("cms-partd-puf", puf_year)
    if not census or not puf:
        raise SystemExit("geo: missing census or Part D PUF artifact; run `fetch` first")

    # SSA county codes and CMS regions from the Part D geographic locator file.
    ssa: dict[str, dict] = {}
    with zipfile.ZipFile(puf) as outer:
        inner_name = next(n for n in outer.namelist() if n.lower().startswith("geographic locator"))
        with zipfile.ZipFile(outer.open(inner_name)) as inner:
            txt = inner.read(inner.namelist()[0]).decode("latin-1")
    for line in txt.splitlines()[1:]:
        f = line.split("|")
        if len(f) < 7 or not f[0].startswith(STATE_SSA_PREFIX):
            continue
        ssa[_norm_county(f[2])] = {"ssa": f[0], "name": f[2].strip(), "ma_region": f[4].strip(), "pdp_region": f[6].strip()}

    counties: dict[str, str] = {}
    zip_area: dict[str, dict[str, float]] = {}
    with open(census, encoding="utf-8-sig") as fh:
        header = fh.readline().rstrip("\n").split("|")
        ix = {h: i for i, h in enumerate(header)}
        for line in fh:
            f = line.rstrip("\n").split("|")
            cfips = f[ix["GEOID_COUNTY_20"]]
            if not cfips.startswith(STATE_FIPS):
                continue
            counties[cfips] = f[ix["NAMELSAD_COUNTY_20"]]
            z = f[ix["GEOID_ZCTA5_20"]]
            if not z:
                continue
            zip_area.setdefault(z, {})[cfips] = float(f[ix["AREALAND_PART"]] or 0)

    rows = []
    for fips, namelsad in sorted(counties.items()):
        s = ssa.get(_norm_county(namelsad))
        if not s:
            log(f"  WARNING: no SSA code for {namelsad}")
        rows.append((fips, s and s["ssa"], re.sub(r"\s+County$", "", namelsad), STATE, s and s["pdp_region"], s and s["ma_region"]))
    con.executemany("INSERT INTO county VALUES (?,?,?,?,?,?)", rows)

    zrows = []
    for z, parts in zip_area.items():
        total = sum(parts.values()) or 1.0
        for cfips, area in parts.items():
            zrows.append((z, cfips, round(area / total, 4)))
    con.executemany("INSERT INTO zip_county VALUES (?,?,?)", zrows)
    con.execute("INSERT OR REPLACE INTO source VALUES (?,?,?,?,?,?,?,?,?,?)", (
        "census-zcta-county-2020", "2020 ZIP Code Tabulation Area to County Relationship File", "U.S. Census Bureau",
        "https://www.census.gov/geographies/reference-files/time-series/geo/relationship-files.2020.html", "en", "dataset", None, "2020", now_iso(), None))
    log(f"geo: {len(rows)} counties, {len(zip_area)} ZIP codes ({len(zrows)} ZIP-county pairs)")
