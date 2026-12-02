"""Validate a build, export it as a D1 SQL load, load it, and keep history for audit and rollback."""
from __future__ import annotations

import datetime as dt
import gzip
import json
import shutil
import subprocess
import sys
from pathlib import Path

from .common import BUILD_DB, MANIFESTS, PIPELINE, RELEASES, ROOT, connect, load_json, log, now_iso, save_json, sha256_file
from .sources import artifacts

SCHEMA_VERSION = 1
DATA_TABLES = ["data_release", "source", "chunk", "fact", "county", "zip_county", "plan", "plan_county", "plan_benefit",
               "plan_benefit_text", "drug", "drug_fts", "formulary_drug", "plan_extra_drug", "tier_cost", "insulin_cost",
               "drug_price", "plan_drug_price", "pharmacy", "plan_pharmacy", "provider", "provider_fts"]
MAX_STATEMENT_BYTES = 90_000   # D1 limits a single SQL statement to 100 KB


def counts(con) -> dict[str, int]:
    return {t: con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in DATA_TABLES}


def latest_manifest() -> dict | None:
    files = sorted(MANIFESTS.glob("*.json"))
    return load_json(files[-1]) if files else None


def validate(con, years: list[int]) -> tuple[list[str], list[str]]:
    """Returns (errors, warnings)."""
    errors, warnings = [], []
    c = counts(con)
    for t in ("source", "chunk", "fact", "county", "zip_county", "plan", "plan_county", "drug", "formulary_drug", "tier_cost"):
        if c[t] == 0:
            errors.append(f"table {t} is empty")
    prev = latest_manifest()
    if prev:
        for t, n in c.items():
            old = prev.get("counts", {}).get(t)
            if old and n < 0.8 * old:
                warnings.append(f"{t}: {n:,} rows, down from {old:,} in release {prev['id']} (more than 20% fewer)")
    for year in years:
        if not con.execute("SELECT 1 FROM plan WHERE year=? LIMIT 1", (year,)).fetchone():
            warnings.append(f"no plans for {year}")
            continue
        no_pdp = [r[0] for r in con.execute(
            "SELECT name FROM county c WHERE NOT EXISTS (SELECT 1 FROM plan_county pc JOIN plan p ON p.year=pc.year AND p.plan_key=pc.plan_key "
            "WHERE pc.county_fips=c.fips AND pc.year=? AND p.category='PDP')", (year,))]
        if no_pdp:
            errors.append(f"{year}: counties without any stand-alone drug plan: {', '.join(no_pdp)}")
        no_form = con.execute("SELECT COUNT(*) FROM plan WHERE year=? AND has_part_d=1 AND formulary_id IS NULL", (year,)).fetchone()[0]
        if no_form:
            warnings.append(f"{year}: {no_form} drug plans have no formulary in the Part D files")
        no_cost = con.execute("SELECT COUNT(*) FROM plan p WHERE year=? AND has_part_d=1 AND NOT EXISTS (SELECT 1 FROM tier_cost t WHERE t.year=p.year AND t.plan_key=p.plan_key)", (year,)).fetchone()[0]
        if no_cost:
            warnings.append(f"{year}: {no_cost} drug plans have no tier cost sharing rows")
        no_county = con.execute("SELECT COUNT(*) FROM plan p WHERE year=? AND NOT EXISTS (SELECT 1 FROM plan_county pc WHERE pc.year=p.year AND pc.plan_key=p.plan_key)", (year,)).fetchone()[0]
        if no_county:
            errors.append(f"{year}: {no_county} plans have no service-area counties")
        cov = con.execute("SELECT AVG(CASE WHEN d.rxcui IS NULL THEN 0.0 ELSE 1.0 END) FROM (SELECT DISTINCT rxcui FROM formulary_drug WHERE year=?) f LEFT JOIN drug d ON d.rxcui=f.rxcui", (year,)).fetchone()[0]
        if cov is not None and cov < 0.9:
            warnings.append(f"{year}: only {cov:.0%} of formulary drugs have RxNorm names")
        priced = con.execute("SELECT AVG(CASE WHEN p.rxcui IS NULL THEN 0.0 ELSE 1.0 END) FROM (SELECT DISTINCT rxcui FROM formulary_drug WHERE year=?) f LEFT JOIN (SELECT DISTINCT rxcui FROM drug_price) p ON p.rxcui=f.rxcui", (year,)).fetchone()[0]
        if priced is not None and priced < 0.7:
            warnings.append(f"{year}: only {priced:.0%} of formulary drugs have a price estimate")
    # Spot checks a counselor would notice immediately.
    if not con.execute("SELECT 1 FROM zip_county WHERE zip='97401'").fetchone():
        errors.append("ZIP 97401 (Eugene) missing")
    if not con.execute("SELECT 1 FROM drug_fts WHERE drug_fts MATCH 'atorvastatin' LIMIT 1").fetchone():
        errors.append("RxNorm search cannot find atorvastatin")
    if not con.execute("SELECT 1 FROM chunk_fts WHERE chunk_fts MATCH 'medigap' LIMIT 1").fetchone():
        errors.append("knowledge search cannot find 'medigap'")
    return errors, warnings


def _sql_value(v) -> str:
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)):
        return repr(v) if not isinstance(v, bool) else str(int(v))
    return "'" + str(v).replace("'", "''") + "'"


def export_sql(con, out: Path, release_id: str, summary: dict) -> None:
    schema = (PIPELINE / "schema.sql").read_text(encoding="utf-8")
    con.execute("DELETE FROM data_release")
    con.execute("INSERT INTO data_release VALUES (?,?,?,?)", (release_id, SCHEMA_VERSION, now_iso(), json.dumps(summary)))
    con.commit()
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(f"-- MediCarol data release {release_id}\n")
        f.write(schema + "\n")
        for table in DATA_TABLES:
            if table.endswith("_fts") and table == "chunk_fts":
                continue
            cols = [r[1] for r in con.execute(f"PRAGMA table_info({table})")]
            if table in ("drug_fts", "provider_fts"):
                cols = [r[1] for r in con.execute(f"PRAGMA table_info({table})")]
            prefix = f"INSERT INTO {table} ({','.join(cols)}) VALUES "
            batch, size = [], len(prefix)
            for row in con.execute(f"SELECT {','.join(cols)} FROM {table}"):
                tup = "(" + ",".join(_sql_value(v) for v in row) + ")"
                n = len(tup.encode("utf-8")) + 1   # D1's limit is in bytes, not characters
                if batch and size + n > MAX_STATEMENT_BYTES:
                    f.write(prefix + ",".join(batch) + ";\n")
                    batch, size = [], len(prefix)
                batch.append(tup)
                size += n
            if batch:
                f.write(prefix + ",".join(batch) + ";\n")
        f.write("INSERT INTO chunk_fts(chunk_fts) VALUES('rebuild');\n")


def wrangler(args: list[str], *, capture: bool = False) -> subprocess.CompletedProcess:
    cmd = ["npx", "wrangler", *args]
    log("$", " ".join(cmd))
    return subprocess.run(cmd, cwd=ROOT, check=True, text=True, capture_output=capture, shell=sys.platform == "win32")


def env_args(env: str) -> list[str]:
    return ["--env", "preview"] if env == "preview" else []


def time_travel_bookmark(env: str) -> str | None:
    try:
        r = wrangler(["d1", "time-travel", "info", "DB", *env_args(env), "--json"], capture=True)
        return json.loads(r.stdout).get("bookmark")
    except Exception as e:  # noqa: BLE001
        log(f"  could not read Time Travel bookmark: {e}")
        return None


def make_release(years: list[int], *, env: str | None, notes: str = "") -> str:
    con = connect(BUILD_DB)
    errors, warnings = validate(con, years)
    for w in warnings:
        log("  WARNING:", w)
    if errors:
        for e in errors:
            log("  ERROR:", e)
        raise SystemExit("validation failed; release not created")
    release_id = dt.datetime.now().strftime("%Y%m%d-%H%M")
    arts = artifacts()
    summary = {"counts": counts(con), "artifacts": {ds: {k: {"file": a["filename"], "stamp": a.get("stamp"), "retrieved": a.get("retrieved")} for k, a in v.items()} for ds, v in arts.items()}}
    rdir = RELEASES / release_id
    rdir.mkdir(parents=True, exist_ok=True)
    sql = rdir / "load.sql"
    export_sql(con, sql, release_id, {"counts": summary["counts"]})
    gz = rdir / "load.sql.gz"
    with open(sql, "rb") as src, gzip.open(gz, "wb") as dst:
        shutil.copyfileobj(src, dst)
    manifest = {"id": release_id, "created": now_iso(), "schema_version": SCHEMA_VERSION, "notes": notes, "years": years,
                "warnings": warnings, "counts": summary["counts"], "artifacts": summary["artifacts"],
                "sql_sha256": sha256_file(sql), "sql_bytes": sql.stat().st_size, "loads": []}
    prev = latest_manifest()
    if prev:
        manifest["diff_from"] = prev["id"]
        manifest["count_changes"] = {t: manifest["counts"][t] - prev["counts"].get(t, 0) for t in manifest["counts"] if manifest["counts"][t] != prev["counts"].get(t, 0)}
    save_json(MANIFESTS / f"{release_id}.json", manifest)
    log(f"release {release_id}: {sql.stat().st_size / 1e6:,.1f} MB SQL; manifest data/manifests/{release_id}.json")
    if env:
        load(release_id, env)
    return release_id


def load(release_id: str, env: str) -> None:
    rdir = RELEASES / release_id
    sql = rdir / "load.sql"
    if not sql.exists():
        gz = rdir / "load.sql.gz"
        if not gz.exists():
            raise SystemExit(f"release {release_id} SQL not found in {rdir}")
        with gzip.open(gz, "rb") as src, open(sql, "wb") as dst:
            shutil.copyfileobj(src, dst)
    bookmark = time_travel_bookmark(env)
    wrangler(["d1", "execute", "DB", *env_args(env), "--remote", "--file", str(sql), "--yes"])
    mpath = MANIFESTS / f"{release_id}.json"
    m = load_json(mpath)
    m.setdefault("loads", []).append({"env": env, "at": now_iso(), "previous_bookmark": bookmark})
    save_json(mpath, m)
    log(f"loaded release {release_id} into {env}. To undo: npm run data -- rollback --env {env} --bookmark {bookmark}" if bookmark else f"loaded release {release_id} into {env}")


def status(env: str) -> None:
    r = wrangler(["d1", "execute", "DB", *env_args(env), "--remote", "--json", "--command", "SELECT id, schema_version, created_at FROM data_release"], capture=True)
    log(r.stdout.strip())
    for p in sorted(MANIFESTS.glob("*.json"))[-5:]:
        m = load_json(p)
        log(f"  {m['id']}: {sum(m['counts'].values()):,} rows; loads: {[l['env'] + ' ' + l['at'] for l in m.get('loads', [])]}")


def rollback(env: str, release_id: str | None, bookmark: str | None) -> None:
    if bookmark:
        wrangler(["d1", "time-travel", "restore", "DB", *env_args(env), "--bookmark", bookmark])
    elif release_id:
        load(release_id, env)
    else:
        raise SystemExit("give --release <id> (re-load an archived release) or --bookmark <D1 Time Travel bookmark>")
