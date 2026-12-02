-- MedicareGuide public data schema (D1 / SQLite).
-- These tables are rebuilt by every data release (pipeline/mg.py release).
-- Application tables (usage counters) live in migrations/ and are never touched by releases.
-- The Worker checks data_release.schema_version against DATA_SCHEMA_VERSION in src/worker/db.ts.

DROP TABLE IF EXISTS data_release;
CREATE TABLE data_release (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  summary TEXT NOT NULL            -- JSON: counts and source versions
);

-- Provenance: every fact, chunk and data row points at a source.
DROP TABLE IF EXISTS source;
CREATE TABLE source (
  id TEXT PRIMARY KEY,             -- stable id, e.g. 'cms-landscape-2027' or 'mgov:/coverage/hospice-care'
  title TEXT NOT NULL,
  publisher TEXT NOT NULL,
  url TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  kind TEXT NOT NULL,              -- dataset | document | webpage | regulation | notice
  plan_year INTEGER,
  published TEXT,                  -- publisher's date when known (YYYY-MM-DD)
  retrieved TEXT NOT NULL,         -- when we downloaded it
  sha256 TEXT
);

-- Knowledge base: text chunks with full-text search.
DROP TABLE IF EXISTS chunk_fts;
DROP TABLE IF EXISTS chunk;
CREATE TABLE chunk (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,             -- document title
  section TEXT,                    -- heading path or page
  body TEXT NOT NULL,
  language TEXT NOT NULL,
  plan_year INTEGER,
  url TEXT                         -- deep link when available
);
CREATE INDEX chunk_source ON chunk(source_id);
CREATE VIRTUAL TABLE chunk_fts USING fts5(
  title, section, body,
  content='chunk', content_rowid='id',
  tokenize='porter unicode61 remove_diacritics 2'
);

-- Curated figures (premiums, deductibles, thresholds), validated against their sources.
DROP TABLE IF EXISTS fact;
CREATE TABLE fact (
  key TEXT NOT NULL,
  year INTEGER NOT NULL,
  value REAL,
  text TEXT,                       -- for non-numeric facts
  unit TEXT,                       -- usd | usd_month | usd_day | percent | count | date | text
  label_en TEXT NOT NULL,
  label_es TEXT NOT NULL,
  effective TEXT,                  -- date the figure takes effect
  source_id TEXT NOT NULL,
  note TEXT,
  PRIMARY KEY (key, year)
);

-- Geography
DROP TABLE IF EXISTS county;
CREATE TABLE county (
  fips TEXT PRIMARY KEY,           -- 5-digit FIPS (41039 = Lane)
  ssa_code TEXT,                   -- 5-digit SSA state/county code used by CMS files
  name TEXT NOT NULL,              -- 'Lane'
  state TEXT NOT NULL,
  pdp_region TEXT,
  ma_region TEXT
);
DROP TABLE IF EXISTS zip_county;
CREATE TABLE zip_county (
  zip TEXT NOT NULL,
  county_fips TEXT NOT NULL,
  share REAL NOT NULL,             -- share of the ZIP's land area in this county (0..1)
  PRIMARY KEY (zip, county_fips)
) WITHOUT ROWID;

-- Plans (one row per contract-plan-segment per year)
DROP TABLE IF EXISTS plan;
CREATE TABLE plan (
  year INTEGER NOT NULL,
  plan_key TEXT NOT NULL,          -- 'H1234-001-0'
  contract_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  segment_id TEXT NOT NULL,
  name TEXT NOT NULL,
  org_name TEXT,                   -- marketing name, e.g. 'PacificSource Medicare'
  parent_org TEXT,
  category TEXT NOT NULL,          -- PDP | MA | MAPD | Cost | MMP | PACE
  plan_type TEXT,                  -- 'HMO', 'HMO-POS', 'Local PPO', 'Regional PPO', 'PFFS', 'PDP', ...
  snp_type TEXT,                   -- 'D-SNP' | 'C-SNP' | 'I-SNP' | NULL
  snp_detail TEXT,                 -- D-SNP integration status / C-SNP condition
  dsnp_zero_cost_share INTEGER,
  has_part_d INTEGER NOT NULL,
  drug_benefit_type TEXT,
  premium_total REAL,              -- monthly consolidated premium (C + D), before any Part B premium
  premium_part_c REAL,
  premium_part_d REAL,
  premium_part_d_lis REAL,         -- premium for someone with full Extra Help
  lis_benchmark INTEGER,           -- PDP premium at/below regional benchmark ($0 with full Extra Help)
  drug_deductible REAL,
  drug_oop_threshold REAL,
  moop_in REAL,                    -- in-network maximum out-of-pocket
  moop_combined REAL,              -- in + out of network (PPO)
  star_overall REAL,
  star_part_c REAL,
  star_part_d REAL,
  formulary_id TEXT,
  sanctioned INTEGER,
  enrollment_limited INTEGER,
  national_pdp INTEGER,
  source_id TEXT NOT NULL,
  phone TEXT,                      -- prospective-member phone (from PBP Section A)
  tty TEXT,
  website TEXT,
  provider_directory TEXT,         -- plan's own provider directory URL
  formulary_url TEXT,
  pharmacy_directory TEXT,
  PRIMARY KEY (year, plan_key)
) WITHOUT ROWID;
DROP TABLE IF EXISTS plan_county;
CREATE TABLE plan_county (
  year INTEGER NOT NULL,
  county_fips TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  PRIMARY KEY (year, county_fips, plan_key)
) WITHOUT ROWID;

-- Plan benefits: curated comparison items, and full decoded text per service category.
DROP TABLE IF EXISTS plan_benefit;
CREATE TABLE plan_benefit (
  year INTEGER NOT NULL,
  plan_key TEXT NOT NULL,
  item TEXT NOT NULL,              -- pcp | specialist | er | urgent | inpatient | snf | ambulance | ...
  summary TEXT NOT NULL,           -- short human-readable cost sharing, e.g. '$0 copay' or '20% coinsurance'
  PRIMARY KEY (year, plan_key, item)
) WITHOUT ROWID;
DROP TABLE IF EXISTS plan_benefit_text;
CREATE TABLE plan_benefit_text (
  year INTEGER NOT NULL,
  plan_key TEXT NOT NULL,
  category TEXT NOT NULL,          -- e.g. 'dental', 'vision', 'hearing', 'inpatient', 'transportation'
  text TEXT NOT NULL,              -- decoded PBP fields, one 'Question: answer' per line
  PRIMARY KEY (year, plan_key, category)
) WITHOUT ROWID;

-- Drugs (RxNorm prescribable content)
DROP TABLE IF EXISTS drug_fts;
DROP TABLE IF EXISTS drug;
CREATE TABLE drug (
  rxcui TEXT PRIMARY KEY,
  name TEXT NOT NULL,              -- full RxNorm name, e.g. 'atorvastatin 20 MG Oral Tablet'
  tty TEXT NOT NULL,               -- SCD | SBD | GPCK | BPCK
  brand TEXT,                      -- brand name for SBD/BPCK
  generic_rxcui TEXT,              -- SCD for a branded product
  ingredients TEXT,                -- 'atorvastatin'
  dose_form TEXT,
  synonyms TEXT                    -- other names/abbreviations (search only)
) WITHOUT ROWID;
CREATE VIRTUAL TABLE drug_fts USING fts5(
  rxcui UNINDEXED, name, brand, ingredients, synonyms,
  tokenize='unicode61 remove_diacritics 2'
);

-- Part D formularies and cost sharing
DROP TABLE IF EXISTS formulary_drug;
CREATE TABLE formulary_drug (
  year INTEGER NOT NULL,
  formulary_id TEXT NOT NULL,
  rxcui TEXT NOT NULL,
  tier INTEGER NOT NULL,
  quantity_limit TEXT,             -- e.g. '30 per 30 days' or NULL
  prior_auth INTEGER NOT NULL,
  step_therapy INTEGER NOT NULL,
  selected_drug INTEGER NOT NULL,  -- Medicare drug price negotiation program
  ndc TEXT,                        -- proxy NDC from the formulary file
  PRIMARY KEY (year, formulary_id, rxcui)
) WITHOUT ROWID;
DROP TABLE IF EXISTS plan_extra_drug;
CREATE TABLE plan_extra_drug (     -- excluded drugs covered as a supplemental benefit, and indication-based coverage
  year INTEGER NOT NULL,
  plan_key TEXT NOT NULL,          -- contract-plan (segment-independent), e.g. 'H1234-001'
  rxcui TEXT NOT NULL,
  kind TEXT NOT NULL,              -- 'excluded-covered' | 'indication-limited'
  tier INTEGER,
  detail TEXT,
  PRIMARY KEY (year, plan_key, rxcui, kind)
) WITHOUT ROWID;
DROP TABLE IF EXISTS tier_cost;
CREATE TABLE tier_cost (
  year INTEGER NOT NULL,
  plan_key TEXT NOT NULL,
  coverage_level INTEGER NOT NULL, -- 0 pre-deductible, 1 initial coverage, 3 catastrophic
  tier INTEGER NOT NULL,
  days_supply INTEGER NOT NULL,    -- 30 | 60 | 90 | 0 (other)
  channel TEXT NOT NULL,           -- retail_pref | retail_std | mail_pref | mail_std
  cost_type INTEGER NOT NULL,      -- 0 not offered, 1 copay, 2 coinsurance
  amount REAL,
  min_amount REAL,
  max_amount REAL,
  specialty INTEGER,
  deductible_applies INTEGER,
  PRIMARY KEY (year, plan_key, coverage_level, tier, days_supply, channel)
) WITHOUT ROWID;
DROP TABLE IF EXISTS insulin_cost;
CREATE TABLE insulin_cost (
  year INTEGER NOT NULL,
  plan_key TEXT NOT NULL,
  tier INTEGER NOT NULL,           -- 0 when the file leaves it blank (defined standard plans)
  days_supply INTEGER NOT NULL,
  channel TEXT NOT NULL,
  copay REAL,
  coinsurance REAL,
  PRIMARY KEY (year, plan_key, tier, days_supply, channel)
) WITHOUT ROWID;

-- Drug prices (estimates). Median unit cost per RxNorm concept across plans offered in the state.
DROP TABLE IF EXISTS drug_price;
CREATE TABLE drug_price (
  price_year INTEGER NOT NULL,     -- the plan year the prices come from
  rxcui TEXT NOT NULL,
  days_supply INTEGER NOT NULL,    -- 30 | 60 | 90
  unit_cost_median REAL NOT NULL,
  unit_cost_low REAL NOT NULL,     -- 25th percentile
  unit_cost_high REAL NOT NULL,    -- 75th percentile
  plans INTEGER NOT NULL,
  source_id TEXT NOT NULL,
  PRIMARY KEY (price_year, rxcui, days_supply)
) WITHOUT ROWID;
DROP TABLE IF EXISTS plan_drug_price;
CREATE TABLE plan_drug_price (
  price_year INTEGER NOT NULL,
  plan_key TEXT NOT NULL,
  rxcui TEXT NOT NULL,
  days_supply INTEGER NOT NULL,
  unit_cost REAL NOT NULL,
  PRIMARY KEY (price_year, plan_key, rxcui, days_supply)
) WITHOUT ROWID;

-- Pharmacies and networks
DROP TABLE IF EXISTS pharmacy;
CREATE TABLE pharmacy (
  npi TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT,
  city TEXT,
  zip TEXT,
  phone TEXT
) WITHOUT ROWID;
CREATE INDEX pharmacy_zip ON pharmacy(zip);
DROP TABLE IF EXISTS plan_pharmacy;
CREATE TABLE plan_pharmacy (
  year INTEGER NOT NULL,
  plan_key TEXT NOT NULL,
  npi TEXT NOT NULL,
  retail INTEGER NOT NULL,
  mail INTEGER NOT NULL,
  preferred_retail INTEGER NOT NULL,
  preferred_mail INTEGER NOT NULL,
  PRIMARY KEY (year, plan_key, npi)
) WITHOUT ROWID;
CREATE INDEX plan_pharmacy_npi ON plan_pharmacy(year, npi);

-- Clinicians and facilities (NPPES, state only). Network participation is NOT known from this data.
DROP TABLE IF EXISTS provider_fts;
DROP TABLE IF EXISTS provider;
CREATE TABLE provider (
  npi TEXT PRIMARY KEY,
  kind INTEGER NOT NULL,           -- 1 individual, 2 organization
  name TEXT NOT NULL,
  credential TEXT,
  specialty TEXT,
  address TEXT,
  city TEXT,
  zip TEXT,
  phone TEXT
) WITHOUT ROWID;
CREATE VIRTUAL TABLE provider_fts USING fts5(
  npi UNINDEXED, name, specialty, city,
  tokenize='unicode61 remove_diacritics 2'
);
