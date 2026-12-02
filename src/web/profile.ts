// Applying Carol's proposed profile updates, and describing the profile in plain words.

import type { Medication, Profile, ProfileUpdate } from '../shared/types';

const SCALARS = new Set(['name', 'zip', 'county', 'age', 'birthMonth', 'medicareStatus', 'partAStart', 'partBStart', 'currentCoverage', 'currentPlanKey', 'travel']);
const STRING_LISTS = new Set(['otherCoverage', 'helpPrograms', 'conditions', 'upcomingCare', 'priorities', 'notes']);

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function applyUpdates(p: Profile, updates: ProfileUpdate[]): Profile {
  const next: Profile = structuredClone(p);
  for (const u of updates) {
    const d = u.details ?? {};
    const f = u.field as string;
    if (SCALARS.has(f)) {
      const rec = next as unknown as Record<string, unknown>;
      if (u.op === 'remove') delete rec[f];
      else rec[f] = f === 'age' ? Number(u.value) || undefined : u.value;
      if (f === 'zip' && typeof d.county_fips === 'string') next.countyFips = d.county_fips;
      continue;
    }
    if (STRING_LISTS.has(f)) {
      const list = (next as unknown as Record<string, string[]>)[f] ?? [];
      const filtered = list.filter((x) => !same(x, u.value));
      (next as unknown as Record<string, string[]>)[f] = u.op === 'remove' ? filtered : [...filtered, u.value];
      continue;
    }
    if (f === 'medications') {
      const rest = next.medications.filter((m) => !same(m.name, u.value) && !(d.rxcui && m.rxcui === d.rxcui));
      if (u.op !== 'remove') {
        const med: Medication = { name: u.value };
        if (typeof d.rxcui === 'string') med.rxcui = d.rxcui;
        if (typeof d.matched === 'string') med.matched = d.matched;
        if (typeof d.quantity === 'number') med.quantity = d.quantity;
        if (typeof d.days_supply === 'number') med.daysSupply = d.days_supply;
        if (typeof d.frequency === 'string') med.frequency = d.frequency;
        rest.push(med);
      }
      next.medications = rest;
      continue;
    }
    if (f === 'pharmacies') {
      const rest = next.pharmacies.filter((x) => !same(x.name, u.value));
      if (u.op !== 'remove') rest.push({ name: u.value, npi: typeof d.npi === 'string' ? d.npi : undefined, zip: typeof d.zip === 'string' ? d.zip : undefined });
      next.pharmacies = rest;
      continue;
    }
    if (f === 'providers') {
      const rest = next.providers.filter((x) => !same(x.name, u.value));
      if (u.op !== 'remove') rest.push({ name: u.value, npi: typeof d.npi === 'string' ? d.npi : undefined, specialty: typeof d.specialty === 'string' ? d.specialty : undefined, important: d.important === true });
      next.providers = rest;
      continue;
    }
    if (f === 'income') {
      if (u.op === 'remove') delete next.income;
      else next.income = {
        monthly: typeof d.monthly === 'number' ? d.monthly : next.income?.monthly,
        householdSize: typeof d.household_size === 'number' ? d.household_size : next.income?.householdSize,
        resources: typeof d.resources === 'number' ? d.resources : next.income?.resources,
        note: u.value,
      };
    }
  }
  return next;
}

/** Short human-readable label for an update ("ZIP 97401", "Eliquis 5 mg", "removed: dental"). */
export function describeUpdate(u: ProfileUpdate): string {
  const prefix = u.op === 'remove' ? '− ' : '';
  if (u.field === 'zip') return `${prefix}ZIP ${u.value}`;
  if (u.field === 'age') return `${prefix}${u.value}`;
  if (u.field === 'income') return `${prefix}${u.value}`;
  return `${prefix}${u.value}`;
}

/** A few words summarizing the profile for the welcome-back message. */
export function profileGist(p: Profile, lang: 'en' | 'es'): string {
  const parts: string[] = [];
  if (p.county) parts.push(p.county);
  else if (p.zip) parts.push(`ZIP ${p.zip}`);
  if (p.currentCoverage) parts.push(p.currentCoverage);
  if (p.medications.length) parts.push(lang === 'es' ? `${p.medications.length} medicamento${p.medications.length > 1 ? 's' : ''}` : `${p.medications.length} medicine${p.medications.length > 1 ? 's' : ''}`);
  if (p.providers.length) parts.push(lang === 'es' ? `${p.providers.length} proveedor${p.providers.length > 1 ? 'es' : ''}` : `${p.providers.length} provider${p.providers.length > 1 ? 's' : ''}`);
  return parts.slice(0, 4).join(', ');
}

/** The update(s) that reverse `u`, given the profile before it was applied. */
export function inverseOf(before: Profile, u: ProfileUpdate): ProfileUpdate[] {
  const f = u.field as string;
  if (SCALARS.has(f) || f === 'income') {
    const prev = (before as unknown as Record<string, unknown>)[f];
    if (prev === undefined) return [{ field: u.field, op: 'remove', value: u.value }];
    if (f === 'income') {
      const inc = prev as NonNullable<Profile['income']>;
      return [{ field: 'income', op: 'set', value: inc.note ?? '', details: { monthly: inc.monthly ?? null, household_size: inc.householdSize ?? null, resources: inc.resources ?? null } }];
    }
    return [{ field: u.field, op: 'set', value: String(prev) }];
  }
  if (u.op === 'remove') {
    if (f === 'medications') {
      const m = before.medications.find((x) => same(x.name, u.value));
      if (m) return [{ field: 'medications', op: 'add', value: m.name, details: { rxcui: m.rxcui ?? null, matched: m.matched ?? null, quantity: m.quantity ?? null, days_supply: m.daysSupply ?? null, frequency: m.frequency ?? null } }];
    }
    return [{ field: u.field, op: 'add', value: u.value }];
  }
  return [{ field: u.field, op: 'remove', value: u.value }];
}

export interface InfoItem { section: string; label?: string; text: string; remove: ProfileUpdate }

/** Everything in the profile as readable rows, each with the update that removes it. */
export function infoItems(p: Profile, labels: Record<string, string>): InfoItem[] {
  const rows: InfoItem[] = [];
  const scalar = (section: string, field: ProfileUpdate['field'], value: unknown) => {
    if (value === undefined || value === '') return;
    rows.push({ section, label: labels[field] ?? field, text: String(value), remove: { field, op: 'remove', value: String(value) } });
  };
  const list = (section: string, field: ProfileUpdate['field'], values: string[]) => {
    for (const v of values) rows.push({ section, text: v, remove: { field, op: 'remove', value: v } });
  };
  scalar('about', 'name', p.name);
  scalar('location', 'zip', p.zip);
  scalar('location', 'county', p.county);
  scalar('location', 'travel', p.travel);
  scalar('coverage', 'age', p.age);
  scalar('coverage', 'birthMonth', p.birthMonth);
  scalar('coverage', 'medicareStatus', p.medicareStatus);
  scalar('coverage', 'partAStart', p.partAStart);
  scalar('coverage', 'partBStart', p.partBStart);
  scalar('coverage', 'currentCoverage', p.currentCoverage);
  scalar('coverage', 'currentPlanKey', p.currentPlanKey);
  list('coverage', 'otherCoverage', p.otherCoverage);
  list('help', 'helpPrograms', p.helpPrograms);
  if (p.income) {
    const parts = [p.income.note, p.income.monthly != null ? `$${p.income.monthly.toLocaleString()}/mo` : '', p.income.householdSize === 2 ? '(couple)' : ''].filter(Boolean);
    rows.push({ section: 'help', label: labels.income, text: parts.join(' '), remove: { field: 'income', op: 'remove', value: p.income.note ?? '' } });
  }
  for (const m of p.medications) {
    const extra = [m.frequency, m.quantity && m.daysSupply ? `${m.quantity} per ${m.daysSupply} days` : ''].filter(Boolean).join(', ');
    rows.push({ section: 'medications', text: m.name + (extra ? ` — ${extra}` : ''), remove: { field: 'medications', op: 'remove', value: m.name } });
  }
  for (const ph of p.pharmacies) rows.push({ section: 'pharmacies', text: ph.name + (ph.zip ? ` (${ph.zip})` : ''), remove: { field: 'pharmacies', op: 'remove', value: ph.name } });
  for (const pr of p.providers) rows.push({ section: 'providers', text: pr.name + (pr.specialty ? ` — ${pr.specialty}` : ''), remove: { field: 'providers', op: 'remove', value: pr.name } });
  list('health', 'conditions', p.conditions);
  list('health', 'upcomingCare', p.upcomingCare);
  list('priorities', 'priorities', p.priorities);
  list('other', 'notes', p.notes);
  return rows;
}

export function isEmpty(p: Profile): boolean {
  return !p.name && !p.zip && !p.county && !p.currentCoverage && !p.medicareStatus && !p.age && !p.medications.length && !p.providers.length
    && !p.pharmacies.length && !p.otherCoverage.length && !p.helpPrograms.length && !p.priorities.length && !p.notes.length
    && !p.conditions.length && !p.upcomingCare.length && !p.income && !p.travel;
}
