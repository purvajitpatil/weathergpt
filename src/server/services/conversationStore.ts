/**
 * WeatherGPT — Conversation & Message Persistence Store.
 *
 * Persists assistant conversations and messages to PostgreSQL when connected,
 * with a bounded in-memory fallback when running without a database.
 */
import { randomUUID } from "node:crypto";
import { db } from "../db";
import { logger } from "../logger";

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "system";
  content: string;
  structuredData?: unknown;
  safetyIssues?: unknown;
  evidence?: unknown;
  modelUsed?: string;
  latencyMs?: number;
  dataMode?: string;
  createdAt: string;
}

export interface StoredConversation {
  id: string;
  sessionId?: string;
  location?: string;
  language: string;
  createdAt: string;
  messages?: StoredMessage[];
  messageCount?: number;
}

export interface RecordExchangeInput {
  conversationId?: string;
  sessionId?: string;
  location?: string;
  language: string;
  userQuery: string;
  assistantAnswer: string;
  structuredData?: unknown;
  safetyIssues?: unknown;
  evidence?: unknown;
  modelUsed?: string;
  latencyMs?: number;
  dataMode?: string;
}

const MAX_MEMORY_CONVERSATIONS = 200;

export class ConversationStore {
  private memConversations = new Map<string, StoredConversation>();
  private memMessages = new Map<string, StoredMessage[]>();

  async recordExchange(input: RecordExchangeInput): Promise<{ conversationId: string; messageId: string }> {
    const convId = input.conversationId || randomUUID();
    const userMsgId = randomUUID();
    const assistantMsgId = randomUUID();
    const now = new Date().toISOString();

    if (db.isConnected()) {
      try {
        await db.transaction(async (client) => {
          await client.query(
            `INSERT INTO conversations (id, session_id, location, language)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (id) DO NOTHING`,
            [convId, input.sessionId ?? null, input.location ?? null, input.language]
          );

          await client.query(
            `INSERT INTO messages (id, conversation_id, role, content, data_mode)
             VALUES ($1, $2, 'user', $3, $4)`,
            [userMsgId, convId, input.userQuery, input.dataMode ?? null]
          );

          await client.query(
            `INSERT INTO messages (id, conversation_id, role, content, structured_data, safety_issues, evidence, model_used, latency_ms, data_mode)
             VALUES ($1, $2, 'assistant', $3, $4, $5, $6, $7, $8, $9)`,
            [
              assistantMsgId,
              convId,
              input.assistantAnswer,
              input.structuredData ? JSON.stringify(input.structuredData) : null,
              input.safetyIssues ? JSON.stringify(input.safetyIssues) : null,
              input.evidence ? JSON.stringify(input.evidence) : null,
              input.modelUsed ?? null,
              input.latencyMs ?? null,
              input.dataMode ?? null,
            ]
          );
        });
        return { conversationId: convId, messageId: assistantMsgId };
      } catch (err) {
        logger.warn("Failed to persist conversation to PostgreSQL; using memory fallback", {
          error: (err as Error).message,
        });
      }
    }

    // In-memory fallback (bounded)
    if (!this.memConversations.has(convId)) {
      if (this.memConversations.size >= MAX_MEMORY_CONVERSATIONS) {
        const oldestKey = this.memConversations.keys().next().value;
        if (oldestKey) {
          this.memConversations.delete(oldestKey);
          this.memMessages.delete(oldestKey);
        }
      }
      this.memConversations.set(convId, {
        id: convId,
        sessionId: input.sessionId,
        location: input.location,
        language: input.language,
        createdAt: now,
      });
    }

    const list = this.memMessages.get(convId) ?? [];
    list.push(
      {
        id: userMsgId,
        conversationId: convId,
        role: "user",
        content: input.userQuery,
        dataMode: input.dataMode,
        createdAt: now,
      },
      {
        id: assistantMsgId,
        conversationId: convId,
        role: "assistant",
        content: input.assistantAnswer,
        structuredData: input.structuredData,
        safetyIssues: input.safetyIssues,
        evidence: input.evidence,
        modelUsed: input.modelUsed,
        latencyMs: input.latencyMs,
        dataMode: input.dataMode,
        createdAt: now,
      }
    );
    this.memMessages.set(convId, list);

    return { conversationId: convId, messageId: assistantMsgId };
  }

  async listConversations(opts: { sessionId: string; limit?: number; offset?: number }): Promise<StoredConversation[]> {
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
    const offset = Math.max(opts.offset ?? 0, 0);

    if (db.isConnected()) {
      try {
        const res = await db.query(
          `SELECT c.id, c.session_id, c.location, c.language, c.created_at,
                  COUNT(m.id)::int AS message_count
           FROM conversations c
           LEFT JOIN messages m ON m.conversation_id = c.id
           WHERE c.session_id = $1
           GROUP BY c.id
           ORDER BY c.created_at DESC
           LIMIT $2 OFFSET $3`,
          [opts.sessionId, limit, offset]
        );
        return (res.rows as Array<Record<string, unknown>>).map((r) => ({
          id: String(r.id),
          sessionId: r.session_id ? String(r.session_id) : undefined,
          location: r.location ? String(r.location) : undefined,
          language: String(r.language ?? "en"),
          createdAt: new Date(String(r.created_at)).toISOString(),
          messageCount: Number(r.message_count ?? 0),
        }));
      } catch (err) {
        logger.warn("Failed to query conversations from PostgreSQL", { error: (err as Error).message });
      }
    }

    const all = Array.from(this.memConversations.values())
      .filter((c) => c.sessionId === opts.sessionId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(offset, offset + limit)
      .map((c) => ({
        ...c,
        messageCount: (this.memMessages.get(c.id) ?? []).length,
      }));
    return all;
  }

  /** Only the session that owns a conversation can read it. */
  async getConversation(id: string, sessionId: string): Promise<StoredConversation | null> {
    if (db.isConnected()) {
      try {
        const convRes = await db.query(
          `SELECT id, session_id, location, language, created_at FROM conversations WHERE id = $1 AND session_id = $2`,
          [id, sessionId]
        );
        if (convRes.rows.length > 0) {
          const r = convRes.rows[0] as Record<string, unknown>;
          const msgRes = await db.query(
            `SELECT id, conversation_id, role, content, structured_data, safety_issues, evidence, model_used, latency_ms, data_mode, created_at
             FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC, role DESC`,
            [id]
          );
          return {
            id: String(r.id),
            sessionId: r.session_id ? String(r.session_id) : undefined,
            location: r.location ? String(r.location) : undefined,
            language: String(r.language ?? "en"),
            createdAt: new Date(String(r.created_at)).toISOString(),
            messages: (msgRes.rows as Array<Record<string, unknown>>).map((m) => ({
              id: String(m.id),
              conversationId: String(m.conversation_id),
              role: m.role as StoredMessage["role"],
              content: String(m.content ?? ""),
              structuredData: m.structured_data ?? undefined,
              safetyIssues: m.safety_issues ?? undefined,
              evidence: m.evidence ?? undefined,
              modelUsed: m.model_used ? String(m.model_used) : undefined,
              latencyMs: typeof m.latency_ms === "number" ? m.latency_ms : undefined,
              dataMode: m.data_mode ? String(m.data_mode) : undefined,
              createdAt: new Date(String(m.created_at)).toISOString(),
            })),
          };
        }
      } catch (err) {
        logger.warn("Failed to load conversation from PostgreSQL", { error: (err as Error).message });
      }
    }

    const memConv = this.memConversations.get(id);
    if (!memConv || memConv.sessionId !== sessionId) return null;
    return {
      ...memConv,
      messages: this.memMessages.get(id) ?? [],
    };
  }

  async deleteForSession(sessionId: string): Promise<void> {
    if (db.isConnected()) await db.query(`DELETE FROM conversations WHERE session_id = $1`, [sessionId]);
    for (const [id, c] of this.memConversations) {
      if (c.sessionId !== sessionId) continue;
      this.memConversations.delete(id);
      this.memMessages.delete(id);
    }
  }
}
