// Tool definitions (JSON schema for the model) and dispatch.

import { PROFILE_FIELDS, REPLY_KINDS, type ProfileUpdate, type QuickReply } from '../../shared/types';
import type { ToolContext } from './context';
import { checkDrugCoverage, estimateDrugCosts, findDrug } from './drugs';
import { FACT_KEYS_HINT, getMedicareFacts, searchKnowledge } from './knowledge';
import { BRIEF_IDS, getTopicBrief } from '../agent/briefs';
import { checkProviderNetwork } from './networks';
import { findPharmacies, findProviders, screenAssistance } from './people';
import { findPlans, getPlanDetails, lookupLocation } from './plans';

type Schema = Record<string, unknown>;
const str = (description: string): Schema => ({ type: 'string', description });
const nstr = (description: string): Schema => ({ type: ['string', 'null'], description });
const nint = (description: string): Schema => ({ type: ['integer', 'null'], description });
const nnum = (description: string): Schema => ({ type: ['number', 'null'], description });
const strArr = (description: string, items: Schema = { type: 'string' }): Schema => ({ type: 'array', items, description });
const nstrArr = (description: string, items: Schema = { type: 'string' }): Schema => ({ type: ['array', 'null'], items, description });
const obj = (properties: Record<string, Schema>): Schema => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

const fn = (name: string, description: string, parameters: Schema) => ({ type: 'function', name, description, parameters, strict: true });

export const SUGGEST_REPLIES = fn('suggest_replies', 'Offer 2-5 replies the person can tap, following the Quick replies rules. Call once, after writing your answer. If your answer asked a question, the replies are answers to it.',
  obj({ items: strArr('Replies', obj({
    label: str("Short button text in the person's language (under 6 words)"),
    kind: { type: 'string', enum: [...REPLY_KINDS], description: 'send = sends the reply; text/zip/number/money/list = opens an input; multi = checkboxes from options; email = opens the form to email the conversation' },
    message: nstr('What is sent. For input kinds include {value}. Null = the label'),
    prompt: nstr('Input label for input kinds, e.g. "Your ZIP code"; else null'),
    options: nstrArr('Options for multi; else null'),
  })) }));

export const TOOL_DEFINITIONS = [
  fn('get_topic_brief', 'Verified reference notes for one counseling topic (see "Topic briefs" in your instructions), with citations and current amounts. Call first when a question touches the topic.',
    obj({ topic: { type: 'string', enum: BRIEF_IDS, description: 'Topic id' }, year: nint('Plan year for amounts (default: the plan year in focus)') })),
  fn('search_knowledge', 'Search the MediCarol knowledge base (Medicare.gov, CMS, Federal Register, Oregon SHIBA, Oregon Health Authority, Oregon rules). Use for rules, rights, coverage, enrollment, appeals and explanations. Write focused keyword queries; English queries usually find the most. Call several times with different queries when needed.',
    obj({ query: str('Keywords, e.g. "Part B late enrollment penalty employer coverage"'), language: nstr('"en", "es", or null for both'), year: nint('Plan year to prefer, if relevant'), limit: nint('Max passages (default 6)') })),
  fn('get_medicare_facts', `Official figures by year (premiums, deductibles, thresholds, Oregon program limits). Keys include: ${FACT_KEYS_HINT}. Use null keys to get all.`,
    obj({ year: nint('Year (default: the plan year in focus)'), keys: nstrArr('Fact keys, or null for all') })),
  fn('lookup_location', 'Find the Oregon county (or counties) for a ZIP code. Needed before finding plans.',
    obj({ zip: str('5-digit ZIP code') })),
  fn('find_plans', 'List Medicare plans available in a county for a year, cheapest premium first unless sorted otherwise. kinds: MA (Medicare Advantage without drugs), MAPD (Medicare Advantage with drugs), PDP (stand-alone drug plans).',
    obj({
      county_fips: str('5-digit county FIPS code from lookup_location'), year: nint('Plan year'),
      kinds: nstrArr('Any of MA, MAPD, PDP (default all)'), include_snp: nstrArr('Special needs plan types to include: D-SNP, C-SNP, I-SNP (default none)'),
      snp_only: { type: ['boolean', 'null'], description: 'True to list only the requested special needs types (all SNPs if include_snp is empty). Otherwise include general enrollment plans.' },
      plan_types: nstrArr('Filter by type words, e.g. ["HMO"], ["PPO"]'), max_monthly_premium: nnum('Maximum monthly premium'),
      organization: nstr('Company name filter'), sort: nstr('premium | moop | stars'), limit: nint('Max plans (default 25)'),
    })),
  fn('get_plan_details', 'Full details for one plan: costs, max out-of-pocket, star ratings, counties, benefit summary, contacts (phone, provider directory, drug list), and optional detailed benefit categories.',
    obj({ plan_key: str('Plan key like H1234-001-0 or S5678-012-0'), year: nint('Plan year'),
      categories: nstrArr('Up to 4 detail categories, e.g. ["dental","vision","hearing","doctor_visits","inpatient_hospital","skilled_nursing","other_extras","ambulance_transportation","out_of_network","plan_costs"]') })),
  fn('find_drug', 'Match a medicine name (brand or generic, with strength and form if known) to RxNorm products. Returns rxcui codes needed for coverage and cost tools.',
    obj({ name: str('e.g. "Eliquis 5 mg", "metformin 500 mg tablet"'), limit: nint('Max matches') })),
  fn('check_drug_coverage', 'Check whether drugs are on each plan\'s drug list, with tier, prior authorization, step therapy and quantity limits.',
    obj({ plan_keys: strArr('Plan keys'), rxcuis: strArr('RxNorm codes from find_drug'), year: nint('Plan year') })),
  fn('estimate_drug_costs', 'Estimate yearly out-of-pocket drug costs plus premiums for up to 10 plans, simulating the deductible, cost sharing, and the yearly out-of-pocket cap. Returns plans sorted by estimated total.',
    obj({
      plan_keys: strArr('Plan keys (drug plans or MA plans with drug coverage)'),
      drugs: strArr('Drugs', obj({ rxcui: str('RxNorm code'), quantity: { type: 'number', description: 'Units per fill, e.g. 30 tablets' }, days_supply: { type: 'integer', description: '30, 60 or 90' } })),
      year: nint('Plan year'), pharmacy: nstr('standard (default) | preferred | mail'),
      start_month: nint('Month to start (1-12). Default: January for next year, current month for this year'),
      extra_help: nstr('none (default) | full'),
    })),
  fn('check_provider_network', "Check whether a doctor, clinician or facility (by NPI from find_providers) is listed in the network of specific Medicare Advantage plans, using each plan's own public provider directory. Works for UnitedHealthcare, Humana and Devoted plans; other plans come back as cannot_check with the plan's directory link and phone.",
    obj({ npi: str('10-digit NPI from find_providers'), plan_keys: strArr('Plan keys from find_plans (up to 12)'), year: nint('Plan year') })),
  fn('find_pharmacies', 'Find pharmacies near a ZIP code, optionally with network status for a plan.',
    obj({ zip: str('ZIP code'), plan_key: nstr('Plan key to check network status'), year: nint('Plan year'), name: nstr('Pharmacy name filter, e.g. "Walgreens"'), limit: nint('Max results') })),
  fn('find_providers', 'Look up Oregon doctors, clinics and hospitals in the public NPPES registry (identity, specialty, address). Does NOT show plan networks.',
    obj({ name: str('Provider or facility name'), city: nstr('City'), specialty: nstr('Specialty words'), limit: nint('Max results') })),
  fn('screen_assistance', 'Rough screen for Oregon Medicare Savings Programs (QMB, SMB/SLMB, QI/SMF) and Extra Help, using official limits. Only use with information the person chose to share.',
    obj({ monthly_income: nnum('Monthly income before taxes'), household_size: nint('1 or 2 (married couple)'), resources: nnum('Savings and resources, if shared'),
      has_medicaid_or_ohp: { type: ['boolean', 'null'] }, has_ssi: { type: ['boolean', 'null'] } })),
  fn('note_profile_facts', 'Save facts the person told you or confirmed, so they never have to repeat them. The person sees and can undo each one. Never save guesses, other people\'s names (doctors and pharmacies are fine), Medicare/Social Security numbers, or street addresses. name = what the person likes to be called (first name or nickname), only if they offered it.',
    obj({ updates: strArr('Profile changes', obj({
      field: { type: 'string', enum: [...PROFILE_FIELDS], description: 'Profile field' },
      op: { type: 'string', enum: ['set', 'add', 'remove'] },
      value: str('Value. For medications: the name as said; for providers/pharmacies: the name; for income: a short note.'),
      details: { type: ['object', 'null'], description: 'Optional structured details', properties: {
        rxcui: { type: ['string', 'null'] }, matched: { type: ['string', 'null'] }, quantity: { type: ['number', 'null'] }, days_supply: { type: ['integer', 'null'] },
        frequency: { type: ['string', 'null'] }, npi: { type: ['string', 'null'] }, specialty: { type: ['string', 'null'] }, important: { type: ['boolean', 'null'] },
        zip: { type: ['string', 'null'] }, county_fips: { type: ['string', 'null'] }, monthly: { type: ['number', 'null'] }, household_size: { type: ['integer', 'null'] }, resources: { type: ['number', 'null'] },
      }, required: ['rxcui', 'matched', 'quantity', 'days_supply', 'frequency', 'npi', 'specialty', 'important', 'zip', 'county_fips', 'monthly', 'household_size', 'resources'], additionalProperties: false },
    })) })),
  SUGGEST_REPLIES,
];

const FORBIDDEN = /\b(\d{3}-?\d{2}-?\d{4}|[1-9][A-Za-z][A-Za-z0-9]\d[A-Za-z][A-Za-z0-9]\d[A-Za-z]{2}\d{2})\b/; // SSN, MBI patterns

export async function runTool(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'get_topic_brief': return getTopicBrief(ctx, args as never);
    case 'search_knowledge': return searchKnowledge(ctx, args as never);
    case 'get_medicare_facts': return getMedicareFacts(ctx, args as never);
    case 'lookup_location': return lookupLocation(ctx, args as never);
    case 'find_plans': return findPlans(ctx, args as never);
    case 'get_plan_details': return getPlanDetails(ctx, args as never);
    case 'find_drug': return findDrug(ctx, args as never);
    case 'check_drug_coverage': return checkDrugCoverage(ctx, args as never);
    case 'estimate_drug_costs': return estimateDrugCosts(ctx, args as never);
    case 'find_pharmacies': return findPharmacies(ctx, args as never);
    case 'find_providers': return findProviders(ctx, args as never);
    case 'check_provider_network': return checkProviderNetwork(ctx, args as never);
    case 'screen_assistance': return screenAssistance(ctx, args as never);
    case 'note_profile_facts': {
      const updates = ((args.updates as ProfileUpdate[]) ?? []).filter((u) =>
        (PROFILE_FIELDS as readonly string[]).includes(u.field) && ['set', 'add', 'remove'].includes(u.op) && typeof u.value === 'string'
        && u.value.length <= 300 && !FORBIDDEN.test(u.value));
      for (const u of updates) {
        if (u.details) u.details = Object.fromEntries(Object.entries(u.details).filter(([, v]) => v !== null && v !== undefined)) as ProfileUpdate['details'];
      }
      ctx.profileUpdates.push(...updates);
      return { saved: updates.length, rejected: ((args.updates as unknown[]) ?? []).length - updates.length || undefined };
    }
    case 'suggest_replies':
      ctx.suggestions = parseReplies(args.items);
      return { ok: true };
    default:
      return { error: `Unknown tool ${name}` };
  }
}

/** Validate model-proposed quick replies. */
export function parseReplies(items: unknown): QuickReply[] {
  if (!Array.isArray(items)) return [];
  const out: QuickReply[] = [];
  for (const it of items as Record<string, unknown>[]) {
    const label = String(it?.label ?? '').trim().slice(0, 60);
    if (!label) continue;
    const kind = (REPLY_KINDS as readonly string[]).includes(it.kind as string) ? (it.kind as QuickReply['kind']) : 'send';
    const r: QuickReply = { label, kind };
    if (typeof it.message === 'string' && it.message.trim()) r.message = it.message.trim().slice(0, 300);
    if (typeof it.prompt === 'string' && it.prompt.trim()) r.prompt = it.prompt.trim().slice(0, 120);
    if (Array.isArray(it.options)) r.options = it.options.map((o) => String(o).trim().slice(0, 60)).filter(Boolean).slice(0, 10);
    if (kind === 'multi' && !r.options?.length) continue;
    if (kind === 'send' && r.message?.includes('{value}')) delete r.message;
    out.push(r);
  }
  return out.slice(0, 5);
}

const STATUS: Record<string, { en: string; es: string }> = {
  get_topic_brief: { en: 'Checking reference notes…', es: 'Consultando notas de referencia…' },
  search_knowledge: { en: 'Checking Medicare sources…', es: 'Consultando fuentes de Medicare…' },
  check_provider_network: { en: "Checking the plans' provider directories…", es: 'Revisando los directorios de proveedores de los planes…' },
  get_medicare_facts: { en: 'Looking up official amounts…', es: 'Buscando las cantidades oficiales…' },
  lookup_location: { en: 'Finding your county…', es: 'Buscando su condado…' },
  find_plans: { en: 'Looking at plans in your area…', es: 'Revisando planes en su zona…' },
  get_plan_details: { en: 'Reading plan details…', es: 'Leyendo los detalles del plan…' },
  find_drug: { en: 'Matching your medicines…', es: 'Identificando sus medicamentos…' },
  check_drug_coverage: { en: 'Checking drug lists…', es: 'Revisando las listas de medicamentos…' },
  estimate_drug_costs: { en: 'Estimating drug costs…', es: 'Calculando costos de medicamentos…' },
  find_pharmacies: { en: 'Finding pharmacies…', es: 'Buscando farmacias…' },
  find_providers: { en: 'Looking up providers…', es: 'Buscando proveedores…' },
  screen_assistance: { en: 'Checking help programs…', es: 'Revisando programas de ayuda…' },
};

export function statusFor(tool: string, lang: 'en' | 'es'): string | null {
  return STATUS[tool]?.[lang] ?? null;
}
