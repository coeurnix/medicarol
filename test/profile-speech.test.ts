import { describe, expect, it } from 'vitest';
import { citedIds, mainPart, missingNumbers, toSpeech } from '../src/shared/speech';
import { emptyProfile, type ProfileUpdate } from '../src/shared/types';
import { applyUpdates, infoItems, inverseOf, isEmpty } from '../src/web/profile';

describe('profile updates', () => {
  it('sets scalars and county fips from details', () => {
    const p = applyUpdates(emptyProfile(), [{ field: 'zip', op: 'set', value: '97401', details: { county_fips: '41039' } }]);
    expect(p.zip).toBe('97401');
    expect(p.countyFips).toBe('41039');
  });

  it('adds medications with details and replaces duplicates by name', () => {
    let p = applyUpdates(emptyProfile(), [{ field: 'medications', op: 'add', value: 'Eliquis 5 mg', details: { rxcui: '1364447', quantity: 60, days_supply: 30 } }]);
    p = applyUpdates(p, [{ field: 'medications', op: 'add', value: 'eliquis 5 mg', details: { quantity: 180, days_supply: 90 } }]);
    expect(p.medications).toHaveLength(1);
    expect(p.medications[0]).toMatchObject({ name: 'eliquis 5 mg', quantity: 180, daysSupply: 90 });
  });

  it('undo restores the previous scalar value', () => {
    const before = applyUpdates(emptyProfile(), [{ field: 'currentCoverage', op: 'set', value: 'Plan A' }]);
    const u: ProfileUpdate = { field: 'currentCoverage', op: 'set', value: 'Plan B' };
    const after = applyUpdates(before, [u]);
    expect(applyUpdates(after, inverseOf(before, u)).currentCoverage).toBe('Plan A');
  });

  it('undo of a new fact removes it, and undo of a removal restores a medication', () => {
    const add: ProfileUpdate = { field: 'priorities', op: 'add', value: 'keep my doctor' };
    const p1 = applyUpdates(emptyProfile(), [add]);
    expect(isEmpty(applyUpdates(p1, inverseOf(emptyProfile(), add)))).toBe(true);

    const withMed = applyUpdates(emptyProfile(), [{ field: 'medications', op: 'add', value: 'metformin 500 mg', details: { rxcui: '861007', quantity: 60 } }]);
    const rm: ProfileUpdate = { field: 'medications', op: 'remove', value: 'metformin 500 mg' };
    const restored = applyUpdates(applyUpdates(withMed, [rm]), inverseOf(withMed, rm));
    expect(restored.medications[0]).toMatchObject({ name: 'metformin 500 mg', rxcui: '861007', quantity: 60 });
  });

  it('lists every saved fact with a working remove update', () => {
    let p = applyUpdates(emptyProfile(), [
      { field: 'zip', op: 'set', value: '97214' },
      { field: 'providers', op: 'add', value: 'Dr. Lee', details: { specialty: 'cardiology' } },
      { field: 'income', op: 'set', value: 'about $1,250 a month', details: { monthly: 1250, household_size: 1 } },
    ]);
    const items = infoItems(p, { zip: 'ZIP code', income: 'Income' });
    expect(items.map((i) => i.section)).toEqual(['location', 'help', 'providers']);
    for (const i of items) p = applyUpdates(p, [i.remove]);
    expect(isEmpty(p)).toBe(true);
  });
});

describe('speech text', () => {
  const answer = [
    'For 2027, the **Part B premium** is $209.40 a month [S1].',
    '',
    '- Deductible: $292 [S1]',
    '- Most people pay this',
    '',
    '<details><summary>More detail</summary>',
    'Higher incomes pay more (IRMAA) [S2].',
    '</details>',
  ].join('\n');

  it('speaks only the main part, without citations or formatting', () => {
    const s = toSpeech(answer, 'en');
    expect(s).toContain('the Part B premium is $209.40 a month.');
    expect(s).toContain('Deductible: $292.');
    expect(s).toContain('Most people pay this.');
    expect(s).not.toMatch(/IRMAA|\[S\d\]|\*\*/);
    expect(mainPart(answer)).not.toContain('details');
  });

  it('handles combined citations like [S1, S2]', () => {
    const text = 'Part B covers doctor visits [S1, S2] and lab tests [S3][S4].';
    expect(citedIds(text)).toEqual(['S1', 'S2', 'S3', 'S4']);
    expect(toSpeech(text, 'en')).toBe('Part B covers doctor visits and lab tests.');
  });

  it('accepts spoken forms of amounts and flags missing ones', () => {
    expect(missingNumbers(answer, 'For 2027 the Part B premium is 209 dollars and 40 cents a month. Deductible: $292.')).toEqual([]);
    expect(missingNumbers(answer, 'For 2027 the Part B premium is 209 dollars a month. Deductible: 292 dollars.')).toEqual([209.4]);
  });
});
