"""Plans: CMS landscape files (premiums, deductibles, MOOP, stars, SNP) and PBP benefit details."""
from __future__ import annotations

import csv
import io
import re
from collections import defaultdict
import xml.etree.ElementTree as ET
import zipfile

from .common import STATE, log, money, now_iso, num
from .sources import artifact_path, artifacts

# Friendly names for PBP service category codes (used in decoded text and prior-authorization lists).
CATEGORY_NAMES = {
    "1a": "Inpatient hospital care", "1b": "Inpatient psychiatric care", "2": "Skilled nursing facility care",
    "3": "Cardiac and pulmonary rehabilitation", "4a": "Emergency care", "4b": "Urgently needed care",
    "4c": "Worldwide emergency and urgent coverage", "5a": "Partial hospitalization", "5b": "Intensive outpatient services",
    "6": "Home health care", "7a": "Primary care doctor visits", "7b": "Chiropractic care", "7c": "Occupational therapy",
    "7d": "Specialist visits", "7e": "Mental health specialty services", "7f": "Podiatry (foot care)",
    "7g": "Other health care professionals", "7h": "Psychiatric services", "7i": "Physical therapy and speech therapy",
    "7j": "Additional telehealth services", "7k": "Opioid treatment program", "8a": "Diagnostic tests, procedures and lab services",
    "8b": "Diagnostic and therapeutic radiology (imaging)", "9a": "Outpatient hospital services", "9b": "Ambulatory surgical center",
    "9c": "Outpatient substance use disorder services", "9d": "Outpatient blood services", "10a": "Ambulance",
    "10b": "Transportation to medical appointments", "11a": "Durable medical equipment", "11b": "Prosthetics and medical supplies",
    "11c": "Diabetes supplies, services and therapeutic shoes", "12": "Kidney dialysis", "13a": "Acupuncture",
    "13b": "Over-the-counter (OTC) items", "13c": "Meal benefit", "13d": "Other supplemental benefit", "13e": "Other supplemental benefit",
    "13f": "Other supplemental benefit", "13g": "Other supplemental benefit", "14a": "Medicare-covered preventive services",
    "14b": "Annual physical exam", "14c": "Other preventive and wellness benefits", "15": "Medicare Part B drugs",
    "16a": "Medicare-covered dental", "16b": "Preventive dental", "16c": "Comprehensive dental", "17a": "Eye exams",
    "17b": "Eyewear", "18a": "Hearing exams", "18b": "Hearing aids", "18c": "Hearing aid fitting and evaluation", "20": "Outpatient prescription drugs (Part B)",
}

# PBP file -> category key used by get_plan_details
PBP_FILES = {
    "pbp_Section_A": "plan_contacts", "pbp_Section_D": "plan_costs", "pbp_b1a_inpat_hosp": "inpatient_hospital",
    "pbp_b1b_inpat_hosp": "inpatient_psychiatric", "pbp_b2_snf": "skilled_nursing", "pbp_b3_cardiac_rehab": "rehabilitation",
    "pbp_b4_emerg_urgent": "emergency_urgent", "pbp_b5_partial_hosp": "partial_hospitalization", "pbp_b6_home_health": "home_health",
    "pbp_b7_health_prof": "doctor_visits", "pbp_b8_clin_diag_ther": "tests_lab_imaging", "pbp_b9_outpat_hosp": "outpatient_hospital_surgery",
    "pbp_b10_amb_trans": "ambulance_transportation", "pbp_b11_dme_prosth_orth_sup": "equipment_supplies", "pbp_b12_renal_dialysis": "dialysis",
    "pbp_b13_other_services": "other_extras", "pbp_b13i_b19b_services_vbid_ssbci": "chronic_illness_extras", "pbp_b14_preventive": "preventive_wellness",
    "pbp_b15_partb_rx_drugs": "part_b_drugs", "pbp_b16_dental": "dental", "pbp_b17_eye_exams_wear": "vision", "pbp_b18_hearing_exams_aids": "hearing",
    "pbp_Section_C_OON": "out_of_network", "pbp_Section_C_POS": "point_of_service",
}
SKIP_FIELDS = re.compile(r"^(pbp_a_hnumber|pbp_a_plan_identifier|segment_id|bid_id|version|pbp_a_ben_cov|pbp_a_plan_type|orgtype|pbp_a_bpt_.*|pbp_a_est_memb)$", re.I)


def _xlsx_rows(data: bytes) -> list[list[str]]:
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    x = zipfile.ZipFile(io.BytesIO(data))
    ss = [''.join(t.text or '' for t in si.iter('{%s}t' % ns['m'])) for si in ET.fromstring(x.read('xl/sharedStrings.xml'))]
    sheet = ET.fromstring(x.read('xl/worksheets/sheet1.xml'))

    def col(ref: str) -> int:
        n = 0
        for ch in re.match(r"[A-Z]+", ref).group(0):
            n = n * 26 + ord(ch) - 64
        return n - 1
    out = []
    for r in sheet.find('m:sheetData', ns):
        vals = [''] * 11
        for c in r:
            i = col(c.get('r'))
            if i >= 11:
                continue
            v = c.find('m:v', ns)
            if v is None:
                continue
            vals[i] = ss[int(v.text)] if c.get('t') == 's' else v.text
        out.append(vals)
    return out


class PBPDictionary:
    """Field titles and code values from PBP_Benefits_<year>_dictionary.xlsx."""

    def __init__(self, rows: list[list[str]]):
        self.title: dict[str, str] = {}
        self.codes: dict[str, dict[str, str]] = {}
        self.ftype: dict[str, str] = {}
        current = None
        for r in rows[1:]:
            name = (r[1] or '').lower()
            if name:
                current = name
                if r[5]:
                    self.title.setdefault(name, r[5].strip())
                    self.ftype.setdefault(name, r[2])
            if current and r[8] != '':
                self.codes.setdefault(current, {})[r[8].strip()] = (r[9] or '').strip()

    def decode(self, field: str, value: str) -> str:
        field = field.lower()
        value = value.strip()
        codes = self.codes.get(field)
        if not codes:
            if re.fullmatch(r"\d+\.00", value):
                value = value[:-3]
            return value
        if value in codes:
            return codes[value]
        # Multi-select bitstrings: code '1 in N' means position N is '1'.
        if re.fullmatch(r"[01]+", value) and any(k.startswith("1 in ") for k in codes):
            picked = [codes.get(f"1 in {i + 1}", f"option {i + 1}") for i, ch in enumerate(value) if ch == "1"]
            return "; ".join(picked) if picked else "none"
        # Category lists like '1a;7c;8a1;'
        if ";" in value:
            parts = [p for p in value.split(";") if p]
            return "; ".join(CATEGORY_NAMES.get(re.sub(r"\d$", "", p) if p not in CATEGORY_NAMES else p, p) for p in parts)
        return value


def _cost_text(row: dict, p: str) -> str | None:
    """Summarize copay/coinsurance for a PBP service prefix such as 'b7a'."""
    def find(pattern: str):
        for k, v in row.items():
            if v and v.strip() and re.fullmatch(pattern, k, re.I):
                return v.strip()
        return None
    copay_yn = find(rf"pbp_{p}_copay(_mc)?_yn")
    coins_yn = find(rf"pbp_{p}_coins(_mc)?_yn")
    cmin = num(find(rf"pbp_{p}_copay_amt_mc_min|pbp_{p}_copay_mc_amt_min|pbp_{p}_copay_mc_amt|pbp_{p}_med_copay_amt"))
    cmax = num(find(rf"pbp_{p}_copay_amt_mc_max|pbp_{p}_copay_mc_amt_max|pbp_{p}_med_copay_amt_max"))
    pmin = num(find(rf"pbp_{p}_coins_pct_mc_min|pbp_{p}_coins_mc_pct_min|pbp_{p}_coins_mc_pct|pbp_{p}_med_coins_pct"))
    pmax = num(find(rf"pbp_{p}_coins_pct_mc_max|pbp_{p}_coins_mc_pct_max|pbp_{p}_med_coins_pct_max"))
    parts = []
    if copay_yn in ("1", "3") and cmin is not None:
        parts.append(f"${cmin:,.0f} copay" if not cmax or cmax == cmin else f"${cmin:,.0f}–${cmax:,.0f} copay")
    if coins_yn in ("1", "3") and pmin is not None:
        parts.append(f"{pmin:g}% coinsurance" if not pmax or pmax == pmin else f"{pmin:g}%–{pmax:g}% coinsurance")
    if parts:
        return " or ".join(parts)
    if copay_yn == "2" and (coins_yn in (None, "2")):
        return "$0"
    return None


def _stay_text(row: dict, p: str) -> str | None:
    """Inpatient / SNF cost sharing with day intervals (tier 1 = preferred network tier)."""
    g = lambda k: (row.get(k) or '').strip()  # noqa: E731
    if g(f"pbp_{p}_mc_copay_cstshr_yn_t1") == "1" or g(f"pbp_{p}_mc_coins_cstshr_yn_t1") == "1":
        return "Same as Original Medicare cost sharing"
    parts = []
    per_stay = num(g(f"pbp_{p}_copay_mcs_amt_t1"))
    if per_stay:
        parts.append(f"${per_stay:,.0f} per stay")
    for n in (1, 2, 3):
        amt, b, e = num(g(f"pbp_{p}_copay_mcs_amt_int{n}_t1")), g(f"pbp_{p}_copay_mcs_bgnd_int{n}_t1"), g(f"pbp_{p}_copay_mcs_endd_int{n}_t1")
        if amt is not None and b:
            parts.append(f"${amt:,.0f} per day for days {b}–{e}" if e else f"${amt:,.0f} per day from day {b}")
    coins = num(g(f"pbp_{p}_coins_mcs_pct_t1"))
    if coins:
        parts.append(f"{coins:g}% coinsurance per stay")
    for n in (1, 2, 3):
        pct, b, e = num(g(f"pbp_{p}_coins_mcs_pct_int{n}_t1")), g(f"pbp_{p}_coins_mcs_bgnd_int{n}_t1"), g(f"pbp_{p}_coins_mcs_endd_int{n}_t1")
        if pct is not None and b:
            parts.append(f"{pct:g}% for days {b}–{e}" if e else f"{pct:g}% from day {b}")
    if parts:
        return "; ".join(parts)
    if g(f"pbp_{p}_copay_yn") == "2" and g(f"pbp_{p}_coins_yn") in ("", "2"):
        return "$0"
    return None


def _max_benefit(row: dict, prefixes: list[str]) -> str | None:
    amounts = []
    for k, v in row.items():
        if v and re.fullmatch(r"pbp_(%s)_(comb_)?maxplan(_[a-z]+)?_amt" % "|".join(prefixes), k, re.I):
            a = num(v)
            if a:
                amounts.append(a)
    return f"up to ${max(amounts):,.0f}" if amounts else None


def _offered(row: dict, prefixes: list[str]) -> bool:
    for k, v in row.items():
        if v and v.strip() == "1" and re.fullmatch(r"pbp_(%s)_(bendesc_yn|bendesc_otc|maxplan.*_yn|bendesc_[a-z]+_amo|bendesc_ehc)" % "|".join(prefixes), k, re.I):
            return True
        if v and re.fullmatch(r"pbp_(%s)_bendesc_ehc" % "|".join(prefixes), k, re.I) and "1" in v:
            return True
    return False


CURATED = [
    ("pcp", "pbp_b7_health_prof", "b7a", "cost"), ("specialist", "pbp_b7_health_prof", "b7d", "cost"),
    ("mental_health", "pbp_b7_health_prof", "b7e", "cost"), ("physical_therapy", "pbp_b7_health_prof", "b7i", "cost"),
    ("er", "pbp_b4_emerg_urgent", "b4a", "cost"), ("urgent_care", "pbp_b4_emerg_urgent", "b4b", "cost"),
    ("lab_tests", "pbp_b8_clin_diag_ther", "b8a", "cost"), ("imaging", "pbp_b8_clin_diag_ther", "b8b", "cost"),
    ("outpatient_hospital", "pbp_b9_outpat_hosp", "b9a", "cost"), ("surgery_center", "pbp_b9_outpat_hosp", "b9b", "cost"),
    ("ambulance", "pbp_b10_amb_trans", "b10a", "cost"), ("home_health", "pbp_b6_home_health", "b6", "cost"),
    ("medical_equipment", "pbp_b11_dme_prosth_orth_sup", "b11a", "cost"), ("dialysis", "pbp_b12_renal_dialysis", "b12", "cost"),
    ("part_b_drugs", "pbp_b15_partb_rx_drugs", "b15", "cost"),
    ("inpatient", "pbp_b1a_inpat_hosp", "b1a", "stay"), ("skilled_nursing", "pbp_b2_snf", "b2", "stay"),
    ("dental", "pbp_b16_dental", "b16b|b16c", "extra"), ("vision_eyewear", "pbp_b17_eye_exams_wear", "b17b", "extra"),
    ("hearing_aids", "pbp_b18_hearing_exams_aids", "b18b", "extra"), ("otc", "pbp_b13_other_services", "b13b", "extra"),
    ("transportation", "pbp_b10_amb_trans", "b10b", "extra"), ("meals", "pbp_b13_other_services", "b13c", "extra"),
]


def build(con, years: list[int]) -> dict[int, set[str]]:
    """Load plans for each year. Returns {year: set(plan_key)}."""
    keys_by_year: dict[int, set[str]] = {}
    county_by_name = {name.lower(): fips for fips, name in con.execute("SELECT fips, name FROM county")}
    all_counties = list(county_by_name.values())
    for year in years:
        path = artifact_path("cms-landscape", year)
        if not path:
            log(f"plans: no landscape file for {year}; skipping")
            continue
        art = artifacts()["cms-landscape"][str(year)]
        source_id = f"cms-landscape-{year}"
        con.execute("INSERT OR REPLACE INTO source VALUES (?,?,?,?,?,?,?,?,?,?)", (
            source_id, f"CMS {year} Medicare Advantage and Part D Landscape ({art['filename']})", "Centers for Medicare & Medicaid Services",
            art["url"], "en", "dataset", year, None, art["retrieved"], None))
        with zipfile.ZipFile(path) as z:
            csv_name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
            reader = csv.DictReader(io.TextIOWrapper(z.open(csv_name), encoding="utf-8-sig", errors="replace"))
            plans: dict[str, dict] = {}
            counties: dict[str, set[str]] = {}
            for raw in reader:
                r = defaultdict(str, raw)   # older files lack some columns
                if r["State Territory Abbreviation"] != STATE:
                    continue
                key = f"{r['Contract ID']}-{r['Plan ID']}-{int(r['Segment ID'] or 0)}"
                cat = r["Contract Category Type"]
                snp = {"Dual-Eligible": "D-SNP", "Chronic or Disabling Condition": "C-SNP", "Institutional": "I-SNP"}.get(r["SNP Type"])
                category = "PDP" if cat == "PDP" else ("MAPD" if r["Part D Coverage Indicator"] == "Yes" else "MA")
                detail = None
                if snp == "D-SNP":
                    detail = r["Dual Eligible SNP (D-SNP) Integration Status"]
                elif snp == "C-SNP":
                    detail = r["Chronic or Disabling Condition SNP (C-SNP) Condition Type"]
                plans[key] = dict(
                    year=year, plan_key=key, contract_id=r["Contract ID"], plan_id=r["Plan ID"], segment_id=str(int(r["Segment ID"] or 0)),
                    name=r["Plan Name"].strip(), org_name=r["Organization Marketing Name"].strip(), parent_org=r["Parent Organization Name"].strip(),
                    category=category, plan_type=r["Plan Type"].strip(), snp_type=snp, snp_detail=detail,
                    dsnp_zero_cost_share=1 if r["Medicare Zero-Dollar Cost Sharing D-SNP"] == "Yes" else (0 if r["Medicare Zero-Dollar Cost Sharing D-SNP"] == "No" else None),
                    has_part_d=1 if r["Part D Coverage Indicator"] == "Yes" else 0, drug_benefit_type=None if r["Drug Benefit Type"] == "Not Applicable" else r["Drug Benefit Type"],
                    premium_total=money(r["Monthly Consolidated Premium (Part C + D)"]) if category != "PDP" else money(r["Part D Total Premium"]),
                    premium_part_c=money(r["Part C Premium"]), premium_part_d=money(r["Part D Total Premium"]),
                    premium_part_d_lis=money(r["Part D Low Income Beneficiary Premium Amount"]),
                    lis_benchmark=1 if r["Part D Basic Premium At or Below Regional Benchmark"] == "Yes" else (0 if r["Part D Basic Premium At or Below Regional Benchmark"] == "No" else None),
                    drug_deductible=money(r["Annual Part D Deductible Amount"]), drug_oop_threshold=money(r["Part D Out-of-Pocket (OOP) Threshold"]),
                    moop_in=money(r["In-Network Maximum Out-of-Pocket (MOOP) Amount"]), moop_combined=None,
                    star_overall=num(r["Overall Star Rating"]), star_part_c=num(r["Part C Summary Star Rating"]), star_part_d=num(r["Part D Summary Star Rating"]),
                    formulary_id=None, sanctioned=1 if r["Sanctioned Plan"] == "Yes" else 0,
                    enrollment_limited=1 if r["Enrollment Capacity Limit Accepted"] == "Yes" else 0,
                    national_pdp=1 if r["National PDP"] == "Yes" else 0, source_id=source_id,
                    phone=None, tty=None, website=None, provider_directory=None, formulary_url=None, pharmacy_directory=None,
                )
                cname = r["County Name"].strip()
                cset = counties.setdefault(key, set())
                if cname == "All Counties":
                    cset.update(all_counties)
                elif cname.lower() in county_by_name:
                    cset.add(county_by_name[cname.lower()])
                else:
                    log(f"  WARNING: unknown county '{cname}' for {key}")
        for p in plans.values():
            if p["premium_total"] is None and p["category"] != "PDP":
                p["premium_total"] = (p["premium_part_c"] or 0) + (p["premium_part_d"] or 0)
        _apply_pbp(con, year, plans)
        cols = list(next(iter(plans.values())).keys())
        con.executemany(f"INSERT INTO plan ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})", [tuple(p[c] for c in cols) for p in plans.values()])
        con.executemany("INSERT OR IGNORE INTO plan_county VALUES (?,?,?)", [(year, c, k) for k, cs in counties.items() for c in cs])
        keys_by_year[year] = set(plans)
        log(f"plans {year}: {len(plans)} plans in {STATE}; {sum(len(c) for c in counties.values())} plan-county rows")
    return keys_by_year


def _apply_pbp(con, year: int, plans: dict[str, dict]) -> None:
    path = artifact_path("cms-pbp", year)
    if not path:
        log(f"  no PBP benefits file for {year}; plan details will be limited")
        return
    art = artifacts()["cms-pbp"][str(year)]
    source_id = f"cms-pbp-{year}"
    con.execute("INSERT OR REPLACE INTO source VALUES (?,?,?,?,?,?,?,?,?,?)", (
        source_id, f"CMS {year} Plan Benefit Package (PBP) benefits data", "Centers for Medicare & Medicaid Services",
        art["url"], "en", "dataset", year, None, art["retrieved"], None))
    bid_to_key = {f"{p['contract_id']}_{p['plan_id']}_{p['segment_id']}": k for k, p in plans.items()}
    with zipfile.ZipFile(path) as z:
        dict_name = next(n for n in z.namelist() if n.lower().endswith("dictionary.xlsx"))
        dic = PBPDictionary(_xlsx_rows(z.read(dict_name)))
        rows_by_file: dict[str, dict[str, dict]] = {}
        for fname in PBP_FILES:
            member = next((n for n in z.namelist() if n.lower() == f"{fname.lower()}.txt"), None)
            if not member:
                continue
            reader = csv.DictReader(io.TextIOWrapper(z.open(member), encoding="latin-1"), delimiter="\t")
            for r in reader:
                bid = r.get("bid_id") or f"{r.get('pbp_a_hnumber')}_{r.get('pbp_a_plan_identifier')}_{int(r.get('segment_id') or 0)}"
                parts = bid.split("_")
                if len(parts) == 3:
                    bid = f"{parts[0]}_{parts[1]}_{int(parts[2] or 0)}"
                key = bid_to_key.get(bid)
                if key:
                    rows_by_file.setdefault(fname, {})[key] = {k.lower(): (v or "") for k, v in r.items() if k}
    texts, items = [], []
    for fname, by_key in rows_by_file.items():
        category = PBP_FILES[fname]
        for key, row in by_key.items():
            lines = []
            for field, value in row.items():
                if not value.strip() or SKIP_FIELDS.match(field):
                    continue
                title = dic.title.get(field, field)
                lines.append(f"{title}: {dic.decode(field, value)}")
            if lines:
                texts.append((year, key, category, "\n".join(lines)))
    for item, fname, prefix, kind in CURATED:
        for key, row in rows_by_file.get(fname, {}).items():
            if kind == "cost":
                s = _cost_text(row, prefix)
            elif kind == "stay":
                s = _stay_text(row, prefix)
            else:
                prefixes = prefix.split("|")
                if not _offered(row, prefixes):
                    s = "Not covered"
                else:
                    s = "Covered" + (f" ({_max_benefit(row, prefixes)} per year or benefit period; see details)" if _max_benefit(row, prefixes) else "; see plan details for limits")
            if s:
                items.append((year, key, item, s))
    # Plan contacts and combined MOOP from Sections A and D.
    for key, row in rows_by_file.get("pbp_Section_A", {}).items():
        p = plans[key]
        p["phone"] = row.get("pbp_a_prombr_phone") or row.get("pbp_a_curmbr_phone") or None
        p["tty"] = row.get("pbp_a_ttytdd_prombr_phone") or None
        p["website"] = row.get("pbp_a_org_website") or None
        p["provider_directory"] = row.get("pbp_a_phys_web_addr") or None
        p["formulary_url"] = row.get("pbp_a_formulary_web_addr") or None
        p["pharmacy_directory"] = row.get("pbp_a_pharmacy_website") or None
    for key, row in rows_by_file.get("pbp_Section_D", {}).items():
        amt = num(row.get("pbp_d_comb_max_enr_amt"))
        if amt:
            plans[key]["moop_combined"] = amt
    con.executemany("INSERT OR REPLACE INTO plan_benefit_text VALUES (?,?,?,?)", texts)
    con.executemany("INSERT OR REPLACE INTO plan_benefit VALUES (?,?,?,?)", items)
    log(f"  PBP {year}: {len(texts)} benefit sections, {len(items)} curated items for {len({t[1] for t in texts})} plans")
