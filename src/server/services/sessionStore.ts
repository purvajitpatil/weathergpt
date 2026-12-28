/**
 * WeatherGPT — small per-session records: notification rules, push subscriptions, notices, settings.
 * PostgreSQL when connected, otherwise memory (lost on restart, and the API says so).
 */
import { randomUUID } from "node:crypto";
import { db } from "../db";
import { logger } from "../logger";

export type Kind = "rule" | "push" | "notice" | "settings" | "feedback" | "profile";
export interface Item<T> { id: string; sessionId: string; createdAt: string; data: T }

export class SessionStore {
  private memory = new Map<string, Item<unknown> & { kind: Kind }>();

  get persistent(): boolean {
    return db.isConnected();
  }

  async put<T>(sessionId: string, kind: Kind, data: T, id: string = randomUUID()): Promise<Item<T>> {
    const item = { id, sessionId, createdAt: new Date().toISOString(), data };
    if (db.isConnected()) {
      await db.query(
        `INSERT INTO session_items (id, session_id, kind, data) VALUES ($1, $2, $3, $4)
         ON CONFLICT (session_id, kind, id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
        [id, sessionId, kind, JSON.stringify(data)]
      );
    } else {
      if (this.memory.size > 20_000) this.memory.delete(this.memory.keys().next().value!);
      this.memory.set(`${sessionId}|${kind}|${id}`, { ...item, kind });
    }
    return item;
  }

  async list<T>(kind: Kind, sessionId?: string, limit = 200): Promise<Item<T>[]> {
    if (db.isConnected()) {
      const { rows } = await db.query(
        `SELECT id, session_id, data, created_at FROM session_items WHERE kind = $1 AND ($2::text IS NULL OR session_id = $2) ORDER BY created_at DESC LIMIT $3`,
        [kind, sessionId ?? null, limit]
      );
      return (rows as { id: string; session_id: string; data: T; created_at: Date }[]).map((r) => ({ id: r.id, sessionId: r.session_id, data: r.data, createdAt: new Date(r.created_at).toISOString() }));
    }
    return [...this.memory.values()].filter((i) => i.kind === kind && (!sessionId || i.sessionId === sessionId)).reverse().slice(0, limit) as Item<T>[];
  }

  async remove(sessionId: string, kind: Kind, id: string): Promise<boolean> {
    if (db.isConnected()) {
      const r = await db.query(`DELETE FROM session_items WHERE session_id = $1 AND kind = $2 AND id = $3`, [sessionId, kind, id]);
      return (r.rowCount ?? 0) > 0;
    }
    return this.memory.delete(`${sessionId}|${kind}|${id}`);
  }

  /** Marks a session as still in use, so that retention keeps its rules. */
  async touch(sessionId: string): Promise<void> {
    if (db.isConnected()) await db.query(`UPDATE session_items SET updated_at = NOW() WHERE session_id = $1 AND kind IN ('rule', 'push', 'settings', 'profile')`, [sessionId]);
  }

  /** Everything this session stored, for "delete my data". */
  async removeAll(sessionId: string): Promise<void> {
    if (db.isConnected()) await db.query(`DELETE FROM session_items WHERE session_id = $1`, [sessionId]);
    for (const [k, v] of this.memory) if (v.sessionId === sessionId) this.memory.delete(k);
  }
}

/** Deletes old conversations, long-expired warnings, and the records of sessions that stopped coming back. */
export async function applyRetention(days: number): Promise<void> {
  if (!db.isConnected()) return;
  for (const [what, sql] of Object.entries({
    conversations: `DELETE FROM conversations WHERE created_at < NOW() - make_interval(days => $1)`,
    session_items: `DELETE FROM session_items WHERE updated_at < NOW() - make_interval(days => $1)`,
    weather_snapshots: `DELETE FROM weather_snapshots WHERE captured_at < NOW() - make_interval(days => $1)`,
    ml_predictions: `DELETE FROM ml_predictions WHERE predicted_at < NOW() - make_interval(days => $1)`,
    warnings: `DELETE FROM warnings WHERE expires_at < NOW() - make_interval(days => $1)`,
  })) {
    try {
      await db.query(sql, [days]);
    } catch (err) {
      logger.warn("Retention step failed", { what, error: (err as Error).message });
    }
  }
}
