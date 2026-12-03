// Server-side accounting for voice conversations. The browser talks to GPT-Live directly (WebRTC), so the Worker
// can't see how long a conversation lasts, and a modified browser could under-report it. Instead, one Durable
// Object per session attaches to OpenAI's sideband connection for that session
// (wss://api.openai.com/v1/live/sessions/{id}/attach), which reports billed seconds (session.usage.updated,
// session.closed). It charges those seconds to the day's budgets as they accrue, and closes the session when it
// reaches the length cap or the budget runs out. If the sideband can't be kept, it charges wall-clock time
// instead (never less than the session could have cost).

import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';
import { addUsage, optionalLimit, today } from './guard';

export const MAX_VOICE_S = 20 * 60;   // also enforced in the browser
const TICK_MS = 60_000;

interface State { id: string; client: string; started: number; charged: number; monitored: boolean; ended: boolean }

export class VoiceMonitor extends DurableObject<Env> {
  private s: State | null = null;
  private ws: WebSocket | null = null;

  /** POST { id, client }: start watching a session that was just created. */
  override async fetch(request: Request): Promise<Response> {
    const { id, client } = await request.json<{ id: string; client: string }>();
    this.s = { id, client, started: Date.now(), charged: 0, monitored: false, ended: false };
    await this.attach();
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + TICK_MS);
    return Response.json({ monitored: this.s.monitored });
  }

  override async alarm(): Promise<void> {
    if (!this.s) this.s = (await this.ctx.storage.get<State>('s')) ?? null;
    const s = this.s;
    if (!s || s.ended) return;
    const elapsed = Math.round((Date.now() - s.started) / 1000);
    if (!this.ws && !s.monitored) await this.attach();   // evicted or dropped: try to re-attach
    if (!this.ws) {
      // Unmonitored: charge wall-clock time up to the cap, and stop once the session must have ended.
      await this.charge(Math.min(elapsed, MAX_VOICE_S));
      if (elapsed >= MAX_VOICE_S) return this.finish('unmonitored');
    } else if (elapsed >= MAX_VOICE_S) {
      this.close('limit');
    }
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + TICK_MS);
  }

  private async attach(): Promise<void> {
    const s = this.s!;
    try {
      const res = await fetch(`https://api.openai.com/v1/live/sessions/${encodeURIComponent(s.id)}/attach`, {
        headers: { Upgrade: 'websocket', Authorization: `Bearer ${this.env.OPENAI_API_KEY}` },
      });
      const ws = res.webSocket;
      if (!ws) throw new Error(`attach status ${res.status}`);
      ws.accept();
      ws.addEventListener('message', (e) => { void this.onEvent(typeof e.data === 'string' ? e.data : ''); });
      ws.addEventListener('close', () => { this.ws = null; s.monitored = false; });
      this.ws = ws;
      s.monitored = true;
    } catch (e) {
      s.monitored = false;
      console.log(JSON.stringify({ evt: 'voice_monitor_attach_failed', reason: String((e as Error).message ?? e).slice(0, 80) }));
    }
  }

  private async onEvent(raw: string): Promise<void> {
    let ev: { type?: string; usage?: { seconds?: number }; reason?: string };
    try { ev = JSON.parse(raw); } catch { return; }
    if (ev.type !== 'session.usage.updated' && ev.type !== 'session.closed') return;
    if (typeof ev.usage?.seconds === 'number') await this.charge(Math.round(ev.usage.seconds));   // cumulative
    if (ev.type === 'session.closed') return this.finish(ev.reason ?? 'closed');
    if (await this.overBudget()) this.close('budget');
    await this.save();
  }

  /** Bring the amount charged for this session up to `total` seconds. */
  private async charge(total: number): Promise<void> {
    const s = this.s!;
    const add = Math.min(total, MAX_VOICE_S + 60) - s.charged;
    if (add <= 0) return;
    s.charged += add;
    await addUsage(this.env, s.client, 'voice_seconds', add);
  }

  private async overBudget(): Promise<boolean> {
    const rows = await this.env.DB.prepare('SELECT client, voice_seconds AS used FROM usage_daily WHERE day = ? AND client IN (?, \'*\')')
      .bind(today(), this.s!.client).all<{ client: string; used: number }>();
    return rows.results.some((r) => r.used >= (r.client === '*' ? optionalLimit(this.env.DAILY_GLOBAL_VOICE_MINUTES, 60) : Number(this.env.DAILY_CLIENT_VOICE_MINUTES) * 60));
  }

  private close(reason: string): void {
    console.log(JSON.stringify({ evt: 'voice_monitor_close', reason }));
    try { this.ws?.send(JSON.stringify({ type: 'session.close' })); } catch { /* already closed */ }
  }

  private async finish(reason: string): Promise<void> {
    const s = this.s!;
    if (s.ended) return;
    s.ended = true;
    console.log(JSON.stringify({ evt: 'voice_session_end', reason, seconds: s.charged, monitored: s.monitored }));
    await this.env.DB.prepare('UPDATE voice_sessions SET ended = ? WHERE id = ?').bind(Date.now(), s.id).run().catch(() => {});
    try { this.ws?.close(); } catch { /* closed */ }
    this.ws = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  private async save(): Promise<void> {
    if (this.s && !this.s.ended) await this.ctx.storage.put('s', this.s);
  }
}
