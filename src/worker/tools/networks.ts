// check_provider_network: is a clinician listed in a Medicare Advantage plan's network? Asks the plan's own public
// provider directory (the FHIR "Provider Directory API" every Medicare Advantage organization must publish under
// CMS-9115-F, Da Vinci PDex Plan-Net). Only the provider's NPI and the plan's CMS id are sent, never anything about
// the person. Directories that were tested to work are listed below; plans from other organizations are reported as
// "can't check" with the plan's own directory link and phone number.
//
// Matching: the practitioner's roles (PractitionerRole) name the networks they belong to; the plan (InsurancePlan,
// found by its CMS contract-plan-segment id) names its networks. A shared network means the directory lists the
// clinician for that plan. Tested 2026-12-02 against Oregon 2027 plans (see docs/DECISIONS.md #31).

import type { ToolContext } from './context';
import { placeholders } from './context';

interface Directory {
  id: string;                 // also the citation source id
  name: string;
  parentOrgs: string[];       // plan.parent_org values served by this directory
  base: string;
  /** Path for the plan's InsurancePlan, by CMS ids (segment as 3 digits). */
  plan: (c: string, p: string, s: string, year: number) => string;
  docs: string;               // public documentation (the citation link)
  /** Whether the directory keeps separate listings per plan year (otherwise: current listings). */
  byYear: boolean;
}

export const DIRECTORIES: Directory[] = [
  {
    id: 'dir-uhc', name: 'UnitedHealthcare provider directory (public API)', parentOrgs: ['UnitedHealth Group, Inc.'],
    base: 'https://flex.optum.com/fhirpublic/R4', plan: (c, p, s) => `InsurancePlan?identifier=urn:cms:medicare-advantage-contract%7C${c}${p}${s}`,
    docs: 'https://www.uhc.com/legal/interoperability-apis', byYear: false,
  },
  {
    id: 'dir-humana', name: 'Humana provider directory (public API)', parentOrgs: ['Humana Inc.'],
    base: 'https://fhir.humana.com/api', plan: (c, p, s, year) => `InsurancePlan?identifier=${c}-${p}-${s}-${year}`,
    docs: 'https://developers.humana.com/provider-directory-api/doc', byYear: true,
  },
  {
    id: 'dir-devoted', name: 'Devoted Health provider directory (public API)', parentOrgs: ['Devoted Health, Inc.'],
    base: 'https://fhir.devoted.com/fhir', plan: (c, p, s) => `InsurancePlan?identifier=${c}-${p}-${s}`,
    docs: 'https://www.devoted.com/developers', byYear: false,
  },
];

/** Citation details for the directories (they aren't documents in the knowledge base). */
export const DIRECTORY_SOURCES = Object.fromEntries(DIRECTORIES.map((d) => [d.id, { title: d.name, publisher: d.name.split(' provider')[0]!, url: d.docs }]));

const NPI_SYSTEM = 'http://hl7.org/fhir/sid/us-npi';
const FETCH_MS = 12_000;
const TOTAL_MS = 28_000;
const CACHE_S = { provider: 6 * 3600, plan: 24 * 3600 };

type Res = Record<string, unknown> & { resourceType?: string; id?: string };
interface Bundle { entry?: { resource: Res }[]; link?: { relation: string; url: string }[] }

const lastId = (ref: string) => ref.replace(/\/+$/, '').split('/').pop() ?? ref;

/** Network ids a Plan-Net resource refers to (network field, plan.network, or the network-reference extension). */
export function networksOf(r: Res): Set<string> {
  const out = new Set<string>();
  const add = (ref: unknown) => { if (typeof ref === 'string' && ref) out.add(lastId(ref)); };
  for (const n of (r.network as { reference?: string }[] | undefined) ?? []) add(n.reference);
  for (const p of (r.plan as { network?: { reference?: string }[] }[] | undefined) ?? []) for (const n of p.network ?? []) add(n.reference);
  for (const e of (r.extension as { url?: string; valueReference?: { reference?: string } }[] | undefined) ?? []) {
    if (e.url?.includes('network-reference')) add(e.valueReference?.reference);
  }
  return out;
}

async function getJson(url: string, signal: AbortSignal, cacheSeconds: number): Promise<Bundle> {
  const cache = typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  const key = new Request(url, { method: 'GET' });
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return hit.json();
  const res = await fetch(url, { headers: { Accept: 'application/fhir+json, application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_MS)]) });
  if (!res.ok) throw new Error(`directory ${res.status}`);
  const body = await res.text();
  await cache?.put(key, new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${cacheSeconds}` } })).catch(() => {});
  return JSON.parse(body) as Bundle;
}

/** All pages of a search (directories page long role lists), up to a few pages. */
async function search(base: string, path: string, signal: AbortSignal, cacheSeconds: number, maxPages = 4): Promise<Res[]> {
  const out: Res[] = [];
  let url: string | undefined = `${base}/${path}`;
  for (let page = 0; url && page < maxPages; page++) {
    const b: Bundle = await getJson(url, signal, cacheSeconds);
    for (const e of b.entry ?? []) out.push(e.resource);
    url = b.link?.find((l) => l.relation === 'next')?.url;
    if (url && !url.startsWith(base)) url = undefined;   // only follow links on the same server
  }
  return out;
}

export interface ProviderListing { found: boolean; networks: Set<string>; locations: Map<string, Set<string>> }

/** The networks a clinician (or facility) is listed in, by NPI, with the location of each listing. */
export async function providerNetworks(dir: Directory, npi: string, signal: AbortSignal): Promise<ProviderListing> {
  const listing: ProviderListing = { found: false, networks: new Set(), locations: new Map() };
  const note = (r: Res) => {
    const nets = networksOf(r);
    const locs = ((r.location as { reference?: string }[] | undefined) ?? []).map((l) => l.reference).filter((x): x is string => !!x);
    for (const n of nets) {
      listing.networks.add(n);
      const set = listing.locations.get(n) ?? new Set<string>();
      for (const l of locs) set.add(l);
      listing.locations.set(n, set);
    }
  };
  const people = await search(dir.base, `Practitioner?identifier=${NPI_SYSTEM}%7C${npi}`, signal, CACHE_S.provider, 1);
  for (const p of people.filter((r) => r.resourceType === 'Practitioner')) {
    listing.found = true;
    for (const role of await search(dir.base, `PractitionerRole?practitioner=Practitioner/${p.id}&_count=200`, signal, CACHE_S.provider)) note(role);
  }
  if (!listing.found) {
    // Facilities and groups: Organization + OrganizationAffiliation.
    const orgs = await search(dir.base, `Organization?identifier=${NPI_SYSTEM}%7C${npi}`, signal, CACHE_S.provider, 1).catch(() => []);
    for (const o of orgs.filter((r) => r.resourceType === 'Organization')) {
      listing.found = true;
      for (const a of await search(dir.base, `OrganizationAffiliation?participating-organization=Organization/${o.id}&_count=200`, signal, CACHE_S.provider).catch(() => [])) note(a);
    }
  }
  return listing;
}

export async function planNetworks(dir: Directory, planKey: string, year: number, signal: AbortSignal): Promise<{ name?: string; networks: Set<string> } | null> {
  const [c, p, s] = planKey.split('-');
  const plans = await search(dir.base, dir.plan(c!, p!, String(Number(s ?? 0)).padStart(3, '0'), year), signal, CACHE_S.plan, 1);
  const ip = plans.find((r) => r.resourceType === 'InsurancePlan');
  return ip ? { name: ip.name as string | undefined, networks: networksOf(ip) } : null;
}

async function locationText(dir: Directory, refs: string[], signal: AbortSignal): Promise<string[]> {
  const out: string[] = [];
  for (const ref of refs.slice(0, 2)) {
    try {
      const b = await getJson(`${dir.base}/Location?_id=${encodeURIComponent(lastId(ref))}`, signal, CACHE_S.provider);
      const loc = b.entry?.[0]?.resource as { address?: { line?: string[]; city?: string; state?: string } } | undefined;
      if (loc?.address) out.push([...(loc.address.line ?? []), loc.address.city, loc.address.state].filter(Boolean).join(', '));
    } catch { /* address is optional */ }
  }
  return out;
}

interface PlanRow { plan_key: string; name: string; parent_org: string | null; phone: string | null; provider_directory: string | null; source_id: string }

export async function checkProviderNetwork(ctx: ToolContext, args: { npi: string; plan_keys: string[]; year?: number | null }) {
  const npi = String(args.npi ?? '').trim();
  if (!/^\d{10}$/.test(npi)) return { error: 'Give the 10-digit NPI from find_providers.' };
  const year = args.year ?? ctx.defaultYear;
  const keys = [...new Set((args.plan_keys ?? []).map((k) => k.trim()).filter(Boolean))].slice(0, 12);
  if (!keys.length) return { error: 'Give one or more plan keys from find_plans.' };
  const rows = (await ctx.env.DB.prepare(`SELECT plan_key, name, parent_org, phone, provider_directory, source_id FROM plan WHERE year = ? AND plan_key IN (${placeholders(keys.length)})`)
    .bind(year, ...keys).all<PlanRow>()).results;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TOTAL_MS);
  const results: Record<string, unknown>[] = [];
  try {
    const byDir = new Map<Directory, PlanRow[]>();
    for (const r of rows) {
      const dir = DIRECTORIES.find((d) => r.parent_org && d.parentOrgs.includes(r.parent_org));
      if (!dir) {
        results.push({ plan_key: r.plan_key, plan: r.name, status: 'cannot_check', reason: "MediCarol can't check this plan's directory yet.", provider_directory: r.provider_directory ?? undefined, plan_phone: r.phone ?? undefined });
        continue;
      }
      byDir.set(dir, [...(byDir.get(dir) ?? []), r]);
    }
    for (const k of keys) if (!rows.some((r) => r.plan_key === k)) results.push({ plan_key: k, status: 'unknown_plan', reason: `No ${year} plan with this key in Oregon.` });

    await Promise.all([...byDir.entries()].map(async ([dir, plans]) => {
      const cite = ctx.cite(dir.id);
      let listing: ProviderListing;
      try {
        listing = await providerNetworks(dir, npi, abort.signal);
      } catch {
        for (const r of plans) results.push({ plan_key: r.plan_key, plan: r.name, status: 'unavailable', reason: "The plan's directory didn't answer. Check the plan's directory or call.", provider_directory: r.provider_directory ?? undefined, plan_phone: r.phone ?? undefined, source: cite });
        return;
      }
      await Promise.all(plans.map(async (r) => {
        const base = {
          plan_key: r.plan_key, plan: r.name, provider_directory: r.provider_directory ?? undefined, plan_phone: r.phone ?? undefined, source: cite,
          directory_note: dir.byYear ? undefined : "The directory shows the plan's current listings, checked today.",
        };
        if (!listing.found) { results.push({ ...base, status: 'not_listed', detail: "This provider isn't in the plan's directory at all." }); return; }
        let plan: Awaited<ReturnType<typeof planNetworks>>;
        try { plan = await planNetworks(dir, r.plan_key, year, abort.signal); } catch {
          results.push({ ...base, status: 'unavailable', reason: "The plan's directory didn't answer. Check the plan's directory or call." });
          return;
        }
        if (!plan) { results.push({ ...base, status: 'unavailable', reason: "The plan isn't in its organization's directory yet. Check the plan's directory or call." }); return; }
        const shared = [...plan.networks].filter((n) => listing.networks.has(n));
        if (!shared.length) { results.push({ ...base, status: 'not_listed', detail: "The provider is in the organization's directory, but not listed for this plan's network." }); return; }
        const locRefs = [...new Set(shared.flatMap((n) => [...(listing.locations.get(n) ?? [])]))];
        results.push({ ...base, status: 'listed', listed_at: await locationText(dir, locRefs, abort.signal) });
      }));
    }));
  } finally {
    clearTimeout(timer);
  }
  return {
    npi,
    year,
    checked_on: ctx.today,
    results: keys.map((k) => results.find((r) => r.plan_key === k)).filter((r): r is Record<string, unknown> => !!r),
    how_to_read: 'listed = the plan\'s public directory lists this provider in the plan\'s network (at the addresses shown); not_listed = the directory does not list them for this plan; cannot_check/unavailable = unknown. Directories can be out of date and a provider can be in network at one office but not another: always tell the person to confirm with the plan (member services) and the provider\'s office before choosing a plan. Never say a provider is in network without this caveat.',
  };
}
