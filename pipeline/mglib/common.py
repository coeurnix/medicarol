"""Shared helpers for the MediCarol data pipeline (standard library only)."""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PIPELINE = ROOT / "pipeline"
DATA = ROOT / "data"
RAW = DATA / "raw"
WORK = DATA / "work"
BUILD = DATA / "build"
RELEASES = DATA / "releases"
MANIFESTS = DATA / "manifests"
MANUAL = DATA / "manual"
FACTS = ROOT / "facts"
BUILD_DB = BUILD / "medicareguide.sqlite"

USER_AGENT = "MediCarol-data-pipeline/0.1 (+https://github.com/coeurnix/medicarol)"
STATE = "OR"
STATE_SSA_PREFIX = "38"   # SSA state code for Oregon (geographic locator COUNTY_CODE prefix)
STATE_FIPS = "41"         # FIPS state code for Oregon

for d in (RAW, WORK, BUILD, RELEASES, MANIFESTS, MANUAL):
    d.mkdir(parents=True, exist_ok=True)


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def today() -> str:
    return dt.date.today().isoformat()


def log(*args) -> None:
    print(f"[{dt.datetime.now().strftime('%H:%M:%S')}]", *args, flush=True)


def load_json(path: Path | str):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path | str, obj) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False, sort_keys=False)
        f.write("\n")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------- HTTP

_last_request: dict[str, float] = {}


def _polite(host: str, min_interval: float = 0.5) -> None:
    """At most ~2 requests/second per host."""
    last = _last_request.get(host, 0.0)
    wait = min_interval - (time.time() - last)
    if wait > 0:
        time.sleep(wait)
    _last_request[host] = time.time()


def http_get(url: str, *, accept: str | None = None, retries: int = 3, timeout: int = 60) -> tuple[bytes, dict]:
    """GET a URL into memory (for pages and small files). Returns (body, headers)."""
    host = urllib.parse.urlparse(url).netloc
    headers = {"User-Agent": USER_AGENT}
    if accept:
        headers["Accept"] = accept
    err: Exception | None = None
    for attempt in range(retries):
        _polite(host)
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read(), {k.lower(): v for k, v in r.headers.items()} | {"final-url": r.geturl()}
        except urllib.error.HTTPError as e:
            if e.code in (403, 404, 410):
                raise
            err = e
        except Exception as e:  # noqa: BLE001 - network errors are retried
            err = e
        time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"GET failed after {retries} attempts: {url}: {err}")


def http_head(url: str) -> dict:
    host = urllib.parse.urlparse(url).netloc
    _polite(host)
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as r:
        return {k.lower(): v for k, v in r.headers.items()}


def download(url: str, dest: Path, *, expected_size: int | None = None) -> Path:
    """Stream a (possibly multi-gigabyte) file to disk, resuming partial downloads."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and expected_size and dest.stat().st_size == expected_size:
        return dest
    part = dest.with_suffix(dest.suffix + ".part")
    start = part.stat().st_size if part.exists() else 0
    headers = {"User-Agent": USER_AGENT}
    if start:
        headers["Range"] = f"bytes={start}-"
    host = urllib.parse.urlparse(url).netloc
    _polite(host)
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=120) as r:
        mode = "ab" if (start and r.status == 206) else "wb"
        total = int(r.headers.get("Content-Length") or 0) + (start if mode == "ab" else 0)
        done = start if mode == "ab" else 0
        last_report = time.time()
        with open(part, mode) as f:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
                done += len(chunk)
                if time.time() - last_report > 15:
                    log(f"  {dest.name}: {done / 1e6:,.0f} / {total / 1e6:,.0f} MB")
                    last_report = time.time()
    os.replace(part, dest)
    return dest


# ---------------------------------------------------------------- SQLite build database

def connect(path: Path = BUILD_DB) -> sqlite3.Connection:
    con = sqlite3.connect(path)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA synchronous=OFF")
    con.execute("PRAGMA foreign_keys=OFF")
    return con


def money(value: str | None) -> float | None:
    """Parse CMS money strings like '$1,234.50 ', '($12.80)', 'Not Applicable'."""
    if value is None:
        return None
    s = value.strip()
    if not s or s.lower() in ("not applicable", "n/a", "na", "-"):
        return None
    neg = s.startswith("(") and s.endswith(")")
    s = re.sub(r"[^0-9.\-]", "", s)
    if not s or s in ("-", "."):
        return None
    v = float(s)
    return -v if neg else v


def num(value: str | None) -> float | None:
    if value is None:
        return None
    s = value.strip()
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def yn(value: str | None) -> int | None:
    if value is None:
        return None
    s = value.strip().upper()
    if s in ("Y", "YES", "1", "TRUE"):
        return 1
    if s in ("N", "NO", "0", "FALSE"):
        return 0
    return None


def fail(msg: str) -> None:
    log("ERROR:", msg)
    sys.exit(1)
