import { describe, expect, it } from 'vitest';
import { wordWeight } from '../src/shared/speech';
import { speechParagraphs } from '../src/shared/slides';
import { parseReplies } from '../src/worker/tools/index';
import { composeReply, isInputReply } from '../src/web/replies';

describe('quick replies', () => {
  it('validates model replies and drops unusable ones', () => {
    const r = parseReplies([
      { label: 'Original Medicare', kind: 'send', message: null, prompt: null, options: null },
      { label: 'Something else', kind: 'text', message: 'My coverage is {value}', prompt: 'What coverage do you have?', options: null },
      { label: 'What matters', kind: 'multi', message: null, prompt: null, options: [] },          // multi without options
      { label: '', kind: 'send' },                                                                   // no label
      { label: 'Weird', kind: 'bogus', message: 'Hi {value}' },                                      // unknown kind -> send, template dropped
    ]);
    expect(r.map((x) => x.label)).toEqual(['Original Medicare', 'Something else', 'Weird']);
    expect(r[2]).toEqual({ label: 'Weird', kind: 'send' });
  });

  it('composes what is sent', () => {
    expect(composeReply({ label: "I'm not sure", kind: 'send' }, '', 'en')).toBe("I'm not sure");
    expect(composeReply({ label: 'Enter my ZIP code', kind: 'zip' }, '97401', 'en')).toBe('My ZIP code is 97401.');
    expect(composeReply({ label: 'Código postal', kind: 'zip' }, '97401', 'es')).toBe('Mi código postal es 97401.');
    expect(composeReply({ label: 'Something else', kind: 'text', message: 'My coverage is {value}' }, 'VA health care', 'en')).toBe('My coverage is VA health care');
    expect(composeReply({ label: 'Something else', kind: 'text' }, 'TRICARE', 'en')).toBe('Something else: TRICARE');
    expect(composeReply({ label: 'Income', kind: 'money', message: 'My income is about {value} a month' }, '1,250', 'en')).toBe('My income is about $1,250 a month');
    expect(composeReply({ label: 'List my medicines', kind: 'list' }, 'Eliquis 5 mg\n\nmetformin 500 mg\n', 'en')).toBe('My medicines are: Eliquis 5 mg; metformin 500 mg');
    expect(isInputReply({ label: 'x', kind: 'multi', options: ['a'] })).toBe(true);
    expect(isInputReply({ label: 'x', kind: 'send' })).toBe(false);
  });
});

describe('speech timing helpers', () => {
  it('splits the spoken part into steps, ignoring More detail; a plain list is read with its step', () => {
    const md = 'First para.\n\n- a\n- b\n\n\nLast [S1].\n\n<details><summary>More detail</summary>\n\nHidden.\n</details>';
    expect(speechParagraphs(md)).toEqual(['First para.\n\n- a\n- b', 'Last [S1].']);
  });

  it('weights numbers and pauses as longer than short words', () => {
    expect(wordWeight('$209.40')).toBeGreaterThan(wordWeight('premium'));
    expect(wordWeight('month.')).toBeGreaterThan(wordWeight('month'));
    expect(wordWeight('a')).toBe(1);
  });
});
