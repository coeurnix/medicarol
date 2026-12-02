// Highlights the paragraph and word being read aloud, in an answer rendered with <Markdown speakable>.
// Word timing is estimated within each paragraph from the audio position and each word's spoken length
// (syllables, numbers, pauses). Updates the DOM directly once per animation frame (no re-render).

import { wordWeight } from '../shared/speech';
import type { Playback } from './audio';

interface Cache { words: HTMLElement[]; cum: number[] }

export class Highlighter {
  private cache = new WeakMap<Element, Cache>();
  private para: Element | null = null;
  private word: Element | null = null;

  private revealed = -1;

  /** reveal: also mark every word already spoken ("said"), so unspoken words can stay hidden. */
  update(container: HTMLElement | null, pb: Playback, messageId: string | null, follow: boolean, reveal = false): void {
    const active = !!container && !!messageId && pb.messageId === messageId && pb.para !== null;
    const paraEl = active ? container!.querySelector(`[data-p="${pb.para}"]`) : null;
    if (paraEl !== this.para) {
      this.revealed = -1;
      this.para?.classList.remove('speaking');
      paraEl?.classList.add('speaking');
      this.para = paraEl;
      if (paraEl && follow) keepInView(paraEl);
    }
    let wordEl: HTMLElement | null = null;
    if (paraEl) {
      let c = this.cache.get(paraEl);
      const count = paraEl.getElementsByClassName('w').length;
      if (!c || c.words.length !== count) {
        const words = [...paraEl.getElementsByClassName('w')] as HTMLElement[];
        let total = 0;
        const cum = words.map((w) => (total += wordWeight(w.textContent ?? '')));
        c = { words, cum: cum.map((x) => x / Math.max(1, total)) };
        this.cache.set(paraEl, c);
      }
      let i = c.words.length;
      if (pb.progress < 1) {
        const f = c.cum.findIndex((x) => x > pb.progress);
        i = f < 0 ? c.words.length - 1 : f;
        wordEl = c.words[i] ?? null;
      }
      if (reveal && i !== this.revealed) {
        c.words.forEach((w, k) => w.classList.toggle('said', k < i));
        this.revealed = i;
      }
    }
    if (wordEl !== this.word) {
      this.word?.classList.remove('now');
      wordEl?.classList.add('now');
      this.word = wordEl;
    }
  }

  clear(): void {
    this.revealed = -1;
    this.para?.classList.remove('speaking');
    this.word?.classList.remove('now');
    this.para = null;
    this.word = null;
  }
}

/** Scroll just enough to show the paragraph (its top, if it is taller than the screen). */
function keepInView(el: Element): void {
  const r = el.getBoundingClientRect();
  const composer = document.querySelector('.composer')?.getBoundingClientRect().top ?? window.innerHeight;
  const header = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0;
  if (r.top < header + 8 || r.bottom > composer - 8) {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollBy({ top: r.top - header - 16, behavior: reduce ? 'auto' : 'smooth' });
  }
}
