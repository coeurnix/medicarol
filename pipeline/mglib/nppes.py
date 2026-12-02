"""Clinicians, facilities and pharmacies from the NPPES downloadable file (state subset)."""
from __future__ import annotations

import csv
import io
import zipfile

from .common import STATE, log
from .sources import artifact_path, artifacts


def _taxonomy_names() -> dict[str, str]:
    path = artifact_path("cms-taxonomy", "current")
    names: dict[str, str] = {}
    if not path:
        log("  WARNING: taxonomy crosswalk missing; specialties will be codes")
        return names
    with open(path, encoding="utf-8-sig", errors="replace") as fh:
        r = csv.DictReader(fh)
        cols = r.fieldnames or []
        code_col = next(c for c in cols if "TAXONOMY CODE" in c.upper())
        desc_col = next(c for c in cols if "TAXONOMY DESCRIPTION" in c.upper())
        spec_col = next((c for c in cols if "SUPPLIER TYPE DESCRIPTION" in c.upper()), None)
        for row in r:
            code = (row.get(code_col) or "").strip()
            desc = (row.get(desc_col) or "").strip() or (row.get(spec_col) or "").strip()
            if code and desc and code not in names:
                names[code] = desc.split("/")[-1].strip() if desc.count("/") >= 2 else desc
    return names


def _title(s: str) -> str:
    return " ".join(w if (w.isupper() and len(w) <= 3 and w not in ("THE", "AND", "OF")) else w.capitalize() for w in s.split())


def build(con) -> None:
    path = artifact_path("nppes", "current")
    if not path:
        raise SystemExit("nppes: artifact missing; run fetch")
    art = artifacts()["nppes"]["current"]
    con.execute("INSERT OR REPLACE INTO source VALUES (?,?,?,?,?,?,?,?,?,?)", (
        "nppes", f"NPPES National Provider Identifier file ({art['filename']})", "Centers for Medicare & Medicaid Services",
        "https://download.cms.gov/nppes/NPI_Files.html", "en", "dataset", None, None, art["retrieved"], None))
    tax = _taxonomy_names()
    pharmacy_npis = {r[0] for r in con.execute("SELECT DISTINCT npi FROM plan_pharmacy")}
    providers, fts, pharmacies = [], [], []
    state_tag = f'"{STATE}"'
    with zipfile.ZipFile(path) as z:
        main = next(n for n in z.namelist() if n.startswith("npidata_pfile") and "fileheader" not in n)
        fh = io.TextIOWrapper(z.open(main), encoding="utf-8", errors="replace", newline="")
        header = next(csv.reader([fh.readline()]))
        ix = {c: i for i, c in enumerate(header)}
        I = lambda name: ix[name]  # noqa: E731
        c_npi, c_type, c_org, c_last, c_first, c_mid, c_cred = I("NPI"), I("Entity Type Code"), I("Provider Organization Name (Legal Business Name)"), I("Provider Last Name (Legal Name)"), I("Provider First Name"), I("Provider Middle Name"), I("Provider Credential Text")
        c_dba, c_dba_type = I("Provider Other Organization Name"), I("Provider Other Organization Name Type Code")
        c_a1, c_a2, c_city, c_state, c_zip, c_phone = (I("Provider First Line Business Practice Location Address"), I("Provider Second Line Business Practice Location Address"),
                                                      I("Provider Business Practice Location Address City Name"), I("Provider Business Practice Location Address State Name"),
                                                      I("Provider Business Practice Location Address Postal Code"), I("Provider Business Practice Location Address Telephone Number"))
        c_deact = I("NPI Deactivation Date")
        c_react = ix.get("NPI Reactivation Date")
        tax_cols = [(ix[f"Healthcare Provider Taxonomy Code_{n}"], ix[f"Healthcare Provider Primary Taxonomy Switch_{n}"]) for n in range(1, 16)]
        n = 0
        for line in fh:
            n += 1
            if n % 2_000_000 == 0:
                log(f"  nppes: {n:,} rows scanned")
            npi = line[1:11]
            is_pharmacy = npi in pharmacy_npis
            if not is_pharmacy and state_tag not in line:
                continue
            f = next(csv.reader([line]))
            if len(f) < len(header) - 5:
                continue
            if f[c_deact] and not (c_react is not None and f[c_react]):
                continue
            kind = int(f[c_type] or 0)
            if kind == 2:
                name = f[c_dba] if f[c_dba] and f[c_dba_type] == "3" else f[c_org]
            else:
                name = " ".join(p for p in (f[c_first], f[c_mid][:1] + "." if f[c_mid] else "", f[c_last]) if p)
            name = _title(name)
            code = next((f[tc] for tc, sw in tax_cols if f[sw] == "Y" and f[tc]), None) or f[tax_cols[0][0]]
            specialty = tax.get(code, code)
            addr = _title(" ".join(p for p in (f[c_a1], f[c_a2]) if p))
            city = _title(f[c_city])
            zip5 = f[c_zip][:5]
            phone = f[c_phone]
            if len(phone) == 10:
                phone = f"({phone[:3]}) {phone[3:6]}-{phone[6:]}"
            if is_pharmacy:
                pharmacies.append((npi, name, addr, city, zip5, phone))
            if f[c_state] == STATE and kind in (1, 2):
                providers.append((npi, kind, name, f[c_cred] or None, specialty, addr, city, zip5, phone))
                fts.append((npi, name, specialty or "", city))
    con.executemany("INSERT OR REPLACE INTO pharmacy VALUES (?,?,?,?,?,?)", pharmacies)
    con.executemany("INSERT OR REPLACE INTO provider VALUES (?,?,?,?,?,?,?,?,?)", providers)
    con.executemany("INSERT INTO provider_fts (npi, name, specialty, city) VALUES (?,?,?,?)", fts)
    missing = len(pharmacy_npis) - len(pharmacies)
    log(f"nppes: {len(providers):,} {STATE} providers; {len(pharmacies):,} network pharmacies named ({missing:,} pharmacy NPIs not found)")
