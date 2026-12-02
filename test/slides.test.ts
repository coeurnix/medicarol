import { describe, expect, it } from 'vitest';
import { cardSpeech, parseSlides, plainCards, speechParagraphs, spokenIndex, spokenText } from '../src/shared/slides';

const answer = `Three plans include your doctor. **Devoted** has the lowest yearly limit, $5,900.

:::compare Plans that include your doctor
| Plan | Premium | Max out-of-pocket |
|---|---|---|
| Devoted (HMO) | $48 | $5,900 |
:::

You can enroll until December 7. [S1]

:::contact Free help
Oregon SHIBA: [1-800-722-4134](tel:+18007224134)
:::

<details><summary>More detail</summary>

Hidden table.
</details>`;

describe('slides', () => {
  it('turns paragraphs into steps and attaches cards to the step before them', () => {
    const steps = parseSlides(answer);
    expect(steps.map((s) => s.say)).toEqual([
      'Three plans include your doctor. **Devoted** has the lowest yearly limit, $5,900.',
      'You can enroll until December 7. [S1]',
    ]);
    expect(steps[0]!.cards).toMatchObject([{ kind: 'compare', title: 'Plans that include your doctor', spoken: false, complete: true }]);
    expect(steps[1]!.cards[0]).toMatchObject({ kind: 'contact', title: 'Free help' });
  });

  it('never speaks explicit cards or More detail', () => {
    expect(speechParagraphs(answer)).toEqual([
      'Three plans include your doctor. **Devoted** has the lowest yearly limit, $5,900.',
      'You can enroll until December 7. [S1]',
    ]);
    const spoken = spokenText(answer, 'en');
    expect(spoken).not.toMatch(/48|1-800|Hidden|:::/);
    expect(spoken).toContain('December 7.');
  });

  it('reads plain lists with their step, as before', () => {
    const steps = parseSlides('You have two choices:\n- Original Medicare\n- Medicare Advantage\n\nWhich do you have?');
    expect(steps).toHaveLength(2);
    expect(steps[0]!.cards[0]).toMatchObject({ kind: 'list', spoken: true });
    expect(speechParagraphs('You have two choices:\n- Original Medicare\n- Medicare Advantage')).toEqual(['You have two choices:\n\n- Original Medicare\n- Medicare Advantage']);
  });

  it('handles a card that is still streaming in, and a card before any text', () => {
    const steps = parseSlides(':::fact Part B premium\n**$209.40 a month**\n:::\n\nThat is the 2027 standard amount.\n\n:::list Next');
    expect(steps).toHaveLength(1);
    expect(steps[0]!.cards.map((c) => [c.kind, c.complete])).toEqual([['fact', true], ['list', false]]);
    expect(spokenIndex(steps)).toEqual([0]);
  });

  it('turns cards into readable plain text', () => {
    expect(plainCards(':::compare Plans\n| a |\n:::')).toBe('Plans:\n| a |\n');
  });

  it('reads a card on request: tables row by row with column names, lists item by item', () => {
    const [step] = parseSlides(answer);
    expect(cardSpeech(step!.cards[0]!)).toBe('Plans that include your doctor.\n\nDevoted (HMO). Premium: $48. Max out-of-pocket: $5,900.');
    expect(cardSpeech({ kind: 'steps', title: 'Next', body: '1. Call SHIBA\n2. Compare plans', spoken: false, complete: true }))
      .toBe('Next.\n\nCall SHIBA.\nCompare plans.');
  });
});
