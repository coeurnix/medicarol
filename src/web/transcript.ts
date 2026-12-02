// The full conversation as plain text, for downloading or sharing (the transcript view prints it nicely).

import { plainCards } from '../shared/slides';
import type { Lang } from '../shared/types';
import type { StoredMessage } from './store';

export function transcriptText(messages: StoredMessage[], lang: Lang, greeting: string): string {
  const es = lang === 'es';
  const when = new Date().toLocaleString(es ? 'es-US' : 'en-US', { dateStyle: 'long', timeStyle: 'short' });
  const lines = [
    es ? 'MediCarol — Transcripción de la conversación con Carol' : 'MediCarol — Conversation with Carol',
    `${es ? 'Guardada' : 'Saved'}: ${when}`,
    es ? 'Carol es una asistente de inteligencia artificial. Confirme los detalles importantes con SHIBA (1-800-722-4134) o con su plan.'
      : 'Carol is an AI assistant. Please confirm important details with SHIBA (1-800-722-4134) or your plan.',
    '',
    `Carol: ${plain(greeting)}`,
  ];
  for (const m of messages) {
    if (m.error && !m.text) continue;
    const time = m.at ? ` (${new Date(m.at).toLocaleTimeString(es ? 'es-US' : 'en-US', { hour: 'numeric', minute: '2-digit' })})` : '';
    lines.push('', `${m.role === 'user' ? (es ? 'Usted' : 'You') : 'Carol'}${time}: ${plain(m.text)}`);
    if (m.sources?.length) {
      lines.push(es ? '  Fuentes:' : '  Sources:');
      for (const s of m.sources) lines.push(`  [${s.id}] ${s.title} — ${s.publisher}${s.year ? `, ${s.year}` : ''}. ${s.url}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function plain(md: string): string {
  return plainCards(md)
    .replace(/<summary>([\s\S]*?)<\/summary>/gi, '$1:')
    .replace(/<\/?details>/gi, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function downloadTranscript(text: string, lang: Lang): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${lang === 'es' ? 'conversacion' : 'conversation'}-medicareguide-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
