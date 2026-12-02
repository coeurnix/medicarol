# /// script
# requires-python = ">=3.12"
# dependencies = ["pypdf>=5"]
# ///
"""MediCarol data administration CLI.

Typical update:   npm run data -- update --env preview
Step by step:     npm run data -- discover | fetch | build | validate | release --env preview
Inspect:          npm run data -- status --env preview
Undo a load:      npm run data -- rollback --env preview --bookmark <bookmark>   (or --release <id>)

See docs/DATA_SOURCES.md for sources, schedules and licensing.
"""
from __future__ import annotations

import argparse
import sys
import time

from mglib import common, docs, facts, geo, nppes, partd, plans, release, rxnorm, sources


def cmd_discover(args):
    found = sources.discover()
    common.save_json(common.WORK / "discovered.json", found)
    return found


def cmd_fetch(args):
    found = common.load_json(common.WORK / "discovered.json") if (common.WORK / "discovered.json").exists() and not args.rediscover else cmd_discover(args)
    sources.fetch(found)


def cmd_build(args):
    years = args.years or sources.registry()["years"]
    t0 = time.time()
    common.BUILD_DB.unlink(missing_ok=True)
    con = common.connect()
    con.executescript((common.PIPELINE / "schema.sql").read_text(encoding="utf-8"))
    puf_year = max(y for y in years if partd.choose_puf(y)[0])
    geo.build(con, puf_year)
    keys = plans.build(con, years)
    con.commit()
    rxnorm.build(con)
    con.commit()
    if not args.skip_partd:
        partd.build(con, years, keys)
    if not args.skip_nppes:
        nppes.build(con)
    con.commit()
    texts = docs.build(con, refresh=args.refresh_docs, limit=args.doc_limit)
    con.commit()
    problems = facts.build(con, texts, strict=not args.lenient_facts)
    con.commit()
    con.execute("ANALYZE")
    con.close()
    common.log(f"build complete in {(time.time() - t0) / 60:.1f} min: {common.BUILD_DB}")
    if problems and not args.lenient_facts:
        common.log("Some facts failed validation and were left out. Fix facts/*.json or the sources, or rerun with --lenient-facts.")


def cmd_docs(args):
    """Rebuild only the knowledge documents (and facts), reusing cached downloads unless --refresh-docs."""
    con = common.connect()
    con.execute("DELETE FROM source WHERE id IN (SELECT DISTINCT source_id FROM chunk)")
    con.execute("DELETE FROM chunk")
    texts = docs.build(con, refresh=args.refresh_docs, limit=args.doc_limit)
    con.execute("DELETE FROM fact")
    problems = facts.build(con, texts, strict=True)
    con.commit()
    con.close()
    sys.exit(1 if problems else 0)


def cmd_facts(args):
    con = common.connect()
    con.execute("DELETE FROM fact")
    problems = facts.build(con, None, strict=True)
    con.commit()
    sys.exit(1 if problems else 0)


def cmd_validate(args):
    years = args.years or sources.registry()["years"]
    errors, warnings = release.validate(common.connect(), years)
    for w in warnings:
        common.log("WARNING:", w)
    for e in errors:
        common.log("ERROR:", e)
    common.log(f"{len(errors)} errors, {len(warnings)} warnings")
    sys.exit(1 if errors else 0)


def cmd_release(args):
    years = args.years or sources.registry()["years"]
    release.make_release(years, env=args.env, notes=args.notes or "")


def cmd_update(args):
    cmd_discover(args)
    sources.fetch(common.load_json(common.WORK / "discovered.json"))
    cmd_build(args)
    cmd_release(args)


def main():
    p = argparse.ArgumentParser(prog="mg", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("discover", help="find the newest version of every registered dataset")
    f = sub.add_parser("fetch", help="download new or changed artifacts")
    f.add_argument("--rediscover", action="store_true")
    for name in ("build", "update"):
        b = sub.add_parser(name, help="build the local SQLite database" if name == "build" else "discover + fetch + build + release")
        b.add_argument("--years", type=int, nargs="*")
        b.add_argument("--refresh-docs", action="store_true", help="re-download knowledge documents even if cached")
        b.add_argument("--doc-limit", type=int, help="limit pages per crawl (testing)")
        b.add_argument("--skip-partd", action="store_true")
        b.add_argument("--skip-nppes", action="store_true")
        b.add_argument("--lenient-facts", action="store_true")
        b.add_argument("--rediscover", action="store_true")
        if name == "update":
            b.add_argument("--env", choices=["preview", "production"])
            b.add_argument("--notes")
    dd = sub.add_parser("docs", help="rebuild only the knowledge documents and facts in the current build")
    dd.add_argument("--refresh-docs", action="store_true")
    dd.add_argument("--doc-limit", type=int)
    sub.add_parser("facts", help="re-validate facts/*.json against the current build")
    v = sub.add_parser("validate", help="run release checks on the current build")
    v.add_argument("--years", type=int, nargs="*")
    r = sub.add_parser("release", help="validate, export SQL, archive, and optionally load into D1")
    r.add_argument("--env", choices=["preview", "production"], help="load into this environment after exporting")
    r.add_argument("--years", type=int, nargs="*")
    r.add_argument("--notes")
    s = sub.add_parser("status", help="show the release loaded in D1 and recent releases")
    s.add_argument("--env", choices=["preview", "production"], default="preview")
    rb = sub.add_parser("rollback", help="restore a previous state")
    rb.add_argument("--env", choices=["preview", "production"], required=True)
    rb.add_argument("--release")
    rb.add_argument("--bookmark")
    args = p.parse_args()
    {"discover": cmd_discover, "fetch": cmd_fetch, "build": cmd_build, "docs": cmd_docs, "facts": cmd_facts, "validate": cmd_validate,
     "release": cmd_release, "update": cmd_update,
     "status": lambda a: release.status(a.env), "rollback": lambda a: release.rollback(a.env, a.release, a.bookmark)}[args.cmd](args)


if __name__ == "__main__":
    main()
