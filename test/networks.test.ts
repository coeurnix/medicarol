import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolContext } from '../src/worker/tools/context';
import { checkProviderNetwork, networksOf } from '../src/worker/tools/networks';

const bundle = (...resources: object[]) => ({ resourceType: 'Bundle', entry: resources.map((resource) => ({ resource })) });

/** A fake Plan-Net directory: one practitioner in network "net-a", plan H1111-001 in net-a, plan H1111-002 in net-b. */
function fakeDirectory(base: string, calls: string[]) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (!url.startsWith(base)) throw new Error(`unexpected ${url}`);
    const path = url.slice(base.length);
    let body: object = bundle();
    if (path.startsWith('/Practitioner?identifier=http://hl7.org/fhir/sid/us-npi%7C1234567893')) body = bundle({ resourceType: 'Practitioner', id: 'p1' });
    else if (path.startsWith('/PractitionerRole?practitioner=Practitioner/p1')) body = bundle({
      resourceType: 'PractitionerRole', id: 'r1', location: [{ reference: 'Location/l1' }],
      extension: [{ url: 'http://hl7.org/fhir/us/davinci-pdex-plan-net/StructureDefinition/network-reference', valueReference: { reference: 'Organization/net-a' } }],
    });
    else if (path.startsWith('/InsurancePlan?identifier=urn:cms:medicare-advantage-contract%7CH1111001000')) body = bundle({ resourceType: 'InsurancePlan', id: 'ip1', network: [{ reference: 'Organization/net-a' }] });
    else if (path.startsWith('/InsurancePlan?identifier=urn:cms:medicare-advantage-contract%7CH1111002000')) body = bundle({ resourceType: 'InsurancePlan', id: 'ip2', plan: [{ network: [{ reference: 'https://x/Organization/net-b' }] }] });
    else if (path.startsWith('/Location?_id=l1')) body = bundle({ resourceType: 'Location', id: 'l1', address: { line: ['1 Main St'], city: 'Bend', state: 'OR' } });
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

function ctxWith(plans: object[]): ToolContext {
  return {
    defaultYear: 2027, today: '2026-12-02', cite: (id: string) => (id === 'dir-uhc' ? 'S1' : 'S9'),
    env: { DB: { prepare: () => ({ bind: (..._: unknown[]) => ({ all: async () => ({ results: plans }) }) }) } },
  } as unknown as ToolContext;
}

const plan = (key: string, org: string) => ({ plan_key: key, name: `Plan ${key}`, parent_org: org, phone: '1-800-000-0000', provider_directory: 'https://example.org/dir', source_id: 'x' });

afterEach(() => vi.unstubAllGlobals());

describe('check_provider_network', () => {
  it('reads network references from every place Plan-Net puts them', () => {
    expect([...networksOf({ network: [{ reference: 'Organization/a' }], plan: [{ network: [{ reference: 'Organization/b' }] }],
      extension: [{ url: 'x/network-reference', valueReference: { reference: 'https://h/fhir/Organization/c/' } }, { url: 'other', valueReference: { reference: 'Organization/z' } }] })].sort())
      .toEqual(['a', 'b', 'c']);
  });

  it('reports listed, not listed, and plans it cannot check', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', fakeDirectory('https://flex.optum.com/fhirpublic/R4', calls));
    const r = await checkProviderNetwork(ctxWith([plan('H1111-001-0', 'UnitedHealth Group, Inc.'), plan('H1111-002-0', 'UnitedHealth Group, Inc.'), plan('H9999-001-0', 'ATRIO Health Plans')]),
      { npi: '1234567893', plan_keys: ['H1111-001-0', 'H1111-002-0', 'H9999-001-0', 'H0000-000-0'] });
    const by = Object.fromEntries((r as unknown as { results: { plan_key: string; status: string }[] }).results.map((x) => [x.plan_key, x]));
    expect(by['H1111-001-0']).toMatchObject({ status: 'listed', listed_at: ['1 Main St, Bend, OR'], source: 'S1' });
    expect(by['H1111-002-0']).toMatchObject({ status: 'not_listed' });
    expect(by['H9999-001-0']).toMatchObject({ status: 'cannot_check', provider_directory: 'https://example.org/dir' });
    expect(by['H0000-000-0']).toMatchObject({ status: 'unknown_plan' });
    // Only the NPI and plan ids go to the directory.
    expect(calls.every((u) => /^(https:\/\/flex\.optum\.com\/fhirpublic\/R4)\//.test(u))).toBe(true);
  });

  it('says so when the directory does not answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 503 })));
    const r = await checkProviderNetwork(ctxWith([plan('H1111-001-0', 'UnitedHealth Group, Inc.')]), { npi: '1234567893', plan_keys: ['H1111-001-0'] });
    expect((r as unknown as { results: { status: string }[] }).results[0]).toMatchObject({ status: 'unavailable' });
  });

  it('refuses a malformed NPI without calling anyone', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect(await checkProviderNetwork(ctxWith([]), { npi: '12345', plan_keys: ['H1111-001-0'] })).toHaveProperty('error');
    expect(f).not.toHaveBeenCalled();
  });
});
