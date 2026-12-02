# Data sources

All counseling facts come from these sources, loaded into D1 by `pipeline/mg.py`. Each record keeps its source
id, URL, and published/retrieved dates; answers cite them as [S#]. Definitions live in `pipeline/sources.json`
(datasets) and `pipeline/documents.json` (documents).

## Datasets

| Id | What | Publisher | Refresh | License |
|---|---|---|---|---|
| `cms-landscape` | MA/PDP plan landscape: premiums, deductibles, MOOP, stars, service areas | CMS | Each fall (Sept–Oct), corrections into Nov | Public domain |
| `cms-pbp` | Plan Benefit Package files: detailed benefits, contacts | CMS | Each fall + quarterly | Public domain |
| `cms-partd-puf` | Monthly Prescription Drug Plan Formulary, Pharmacy Network, and Pricing PUF (formularies, tier costs, insulin, networks) | CMS (data.cms.gov) | Monthly | Public domain |
| `cms-partd-spuf` | Quarterly PUF with drug pricing | CMS | Quarterly | Public domain |
| `census-zcta-county` | ZIP (ZCTA) to county relationship | U.S. Census Bureau | Each decennial census | Public domain |
| `rxnorm-prescribe` | RxNorm Current Prescribable Content | NLM | Monthly (first Monday) | Free, no UMLS license needed; attribution required |
| `nppes` | NPI registry (clinicians, facilities, pharmacies) | CMS | Monthly full file, weekly updates | Public domain |
| `cms-taxonomy` | Provider taxonomy crosswalk | CMS | Yearly | Public domain |
| `cms-star-ratings` | Star ratings data | CMS | Each October | Public domain |

## Documents (knowledge base)

- **Medicare.gov** (English and Spanish), crawled from sitemaps: basics, health and drug plans, providers and
  services, coverage, selected publication PDFs ("Medicare & You", Medigap guide, Part D, appeals).
- **Oregon SHIBA**: website and Oregon Medicare guide (English and Spanish), MSP/LIS fact sheet, brochures.
- **Oregon Health Authority**: OHP and Medicare page.
- **Oregon administrative rules**: Medigap OARs 836-052-0138 and -0142 (open enrollment, guaranteed issue), via oregon.public.law. Its copy of -0143 (birthday rule) was outdated, so the birthday rule comes from the Division of Financial Regulation fact sheet instead (DECISIONS #28). Check these copies against the Secretary of State text when SHIBA publishes its yearly guide.
- **Federal Register**: Part A/B premiums and deductibles; appeals amount-in-controversy thresholds (2026, 2027).
- **SSA publications**: `ssa.gov` blocks automated downloads (HTTP 403). Place PDFs in `data/manual/` by hand
  (see `manual` in documents.json).

## Official figures

`facts/<year>.json` lists each number Carol may state (premiums, deductibles, thresholds, Oregon MSP/LIS limits)
with a verbatim quote from its source; `mg.py facts` refuses a fact whose quote isn't found in the document.
Figures derived from datasets (e.g., the Part D maximum deductible) use SQL checks instead of quotes.

## Recommended schedule

| When | Run |
|---|---|
| Weekly (Mon) | `npm run data -- update` — picks up monthly PUF, RxNorm, NPPES when new; validate; release to preview |
| Monthly | Review validation report; release to production |
| Late September–October | New plan year: add year to `sources.json`, `facts/<year>.json` from Federal Register notices (Part B usually early-mid November), refresh documents with `--refresh-docs` |
| After any CMS correction notice | `update` + release |

Every release records a D1 Time Travel bookmark; `npm run data -- rollback` restores the previous state.

## Known gaps

- No plan-specific provider networks exist in public bulk data. Carol never says a provider is in a network.
- Pharmacy "distance" is by ZIP area, not travel distance.
- Drug prices for the coming plan year are published by CMS only after open enrollment begins; until then
  estimates use the previous year's prices and say so.
- Oregon Medigap premiums by company are not bulk-published; Carol points to DFR's Medigap rate guide and SHIBA.
