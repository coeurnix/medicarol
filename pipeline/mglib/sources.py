"""Discover and fetch dataset artifacts from registered authoritative sources."""
from __future__ import annotations

import json
import re
import urllib.parse
from pathlib import Path

from .common import (PIPELINE, RAW, WORK, download, http_get, http_head, load_json, log, now_iso,
                     save_json)

REGISTRY = PIPELINE / "sources.json"
STATE_FILE = WORK / "artifacts.json"


def registry() -> dict:
    return load_json(REGISTRY)


def documents_registry() -> dict:
    return load_json(PIPELINE / "documents.json")


def artifacts() -> dict:
    """Known artifacts: {dataset_id: {key: artifact}} where key is '<year>' or 'current'."""
    return load_json(STATE_FILE) if STATE_FILE.exists() else {}


def _datacms_catalog() -> dict:
    cache = WORK / "data.cms.gov-data.json"
    body, _ = http_get("https://data.cms.gov/data.json", timeout=180)
    cache.write_bytes(body)
    return json.loads(body)


def discover(years: list[int] | None = None) -> dict:
    """Find the newest artifact per dataset (and per plan year where applicable)."""
    reg = registry()
    years = years or reg["years"]
    found: dict = {}
    catalog = None
    for ds in reg["datasets"]:
        method = ds["discover"]["method"]
        pattern = re.compile(ds["discover"].get("pattern") or ds["discover"].get("file_pattern") or ".*")
        candidates: list[dict] = []
        if method == "static":
            candidates.append({"url": ds["discover"]["url"], "stamp": "static"})
        elif method == "page_links":
            pages = [ds["page"].format(year=y) for y in years] if "{year}" in ds["page"] else [ds["page"]]
            for page in pages:
                try:
                    html, _ = http_get(page)
                except Exception as e:  # noqa: BLE001
                    log(f"  {ds['id']}: could not read {page}: {e}")
                    continue
                for m in pattern.finditer(html.decode("utf-8", "replace")):
                    href = m.group(0)
                    base = ds["discover"].get("base") or page
                    candidates.append({"url": urllib.parse.urljoin(base, href), **m.groupdict()})
        elif method == "datacms_catalog":
            catalog = catalog or _datacms_catalog()
            for entry in catalog["dataset"]:
                if not entry.get("title", "").startswith(ds["discover"]["title_prefix"]):
                    continue
                for dist in entry.get("distribution", []):
                    url = dist.get("downloadURL") or ""
                    m = pattern.search(url)
                    if m:
                        candidates.append({"url": url, "modified": entry.get("modified"), **m.groupdict()})
        # Keep the newest artifact per year (or overall when the dataset has no year).
        best: dict = {}

        def sort_key(c: dict) -> str:
            s = c.get("stamp") or c.get("modified") or ""
            if ds["discover"].get("stamp_format") == "MMDDYYYY" and len(s) == 8:
                s = s[4:] + s[:4]
            return s
        for c in candidates:
            year = c.get("year")
            if year and int(year) not in years:
                continue
            key = year or "current"
            if key not in best or sort_key(c) > sort_key(best[key]):
                best[key] = c
        for key, c in best.items():
            c["filename"] = Path(urllib.parse.urlparse(c["url"]).path).name
        found[ds["id"]] = best
        log(f"discover {ds['id']}: " + ", ".join(f"{k}={v['filename']}" for k, v in sorted(best.items())) if best else f"discover {ds['id']}: NOTHING FOUND")
    return found


def fetch(found: dict) -> dict:
    """Download any artifact not already present with the same size. Records state in data/work/artifacts.json."""
    state = artifacts()
    superseded = {ds["id"]: ds.get("superseded_by") for ds in registry()["datasets"]}
    for ds_id, by_key in found.items():
        for key, art in by_key.items():
            newer = found.get(superseded.get(ds_id) or "", {}).get(key)
            if newer and (newer.get("stamp") or "") >= (art.get("stamp") or ""):
                log(f"  {ds_id}/{key}: skipped (superseded by {superseded[ds_id]} {newer['filename']})")
                state.get(ds_id, {}).pop(key, None)
                continue
            dest = RAW / ds_id / art["filename"]
            try:
                head = http_head(art["url"])
            except Exception as e:  # noqa: BLE001
                log(f"  HEAD failed for {art['url']}: {e}")
                head = {}
            size = int(head.get("content-length") or 0) or None
            if dest.exists() and size and dest.stat().st_size == size:
                status = "unchanged"
            else:
                log(f"fetch {ds_id}/{key}: {art['url']} ({(size or 0) / 1e6:,.0f} MB)")
                download(art["url"], dest, expected_size=size)
                status = "downloaded"
            prev = state.get(ds_id, {}).get(key)
            changed = not prev or prev.get("filename") != art["filename"] or prev.get("size") != dest.stat().st_size
            state.setdefault(ds_id, {})[key] = {
                **art,
                "path": str(dest.relative_to(RAW.parent.parent)).replace("\\", "/"),
                "size": dest.stat().st_size,
                "etag": head.get("etag"),
                "last_modified": head.get("last-modified"),
                "retrieved": (prev or {}).get("retrieved") if not changed else now_iso(),
                "changed_since_last_release": changed or (prev or {}).get("changed_since_last_release", False),
            }
            if not state[ds_id][key]["retrieved"]:
                state[ds_id][key]["retrieved"] = now_iso()
            log(f"  {ds_id}/{key}: {status}{' (NEW VERSION)' if changed and prev else ''}")
    save_json(STATE_FILE, state)
    return state


def artifact_path(ds_id: str, key: str | int) -> Path | None:
    art = artifacts().get(ds_id, {}).get(str(key))
    if not art:
        return None
    p = RAW.parent.parent / art["path"]
    return p if p.exists() else None
