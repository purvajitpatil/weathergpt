/**
 * Real PostgreSQL and Redis. Runs when TEST_DATABASE_URL and TEST_REDIS_URL are set and is
 * reported as skipped otherwise. The database is emptied, so never point it at a real one.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { CacheService } from "../src/server/cache";
import { db } from "../src/server/db";
import { PostgresAlertStore } from "../src/server/services/alertStore";
import { ConversationStore } from "../src/server/services/conversationStore";
import { applyRetention, SessionStore } from "../src/server/services/sessionStore";
import type { Alert } from "../src/server/core/models";

const { TEST_DATABASE_URL: pg, TEST_REDIS_URL: redis } = process.env;

describe.skipIf(!pg)("PostgreSQL", () => {
  beforeAll(async () => {
    if (!/test/.test(new URL(pg!).pathname)) throw new Error("TEST_DATABASE_URL must name a database with 'test' in it");
    db.init(pg);
    await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  });
  afterAll(() => db.close());

  it("migrates an empty database, and a second run changes nothing", async () => {
    expect(await db.runMigrations()).toEqual(["001_initial.sql", "005_sessions_notifications.sql"]);
    expect(await db.runMigrations()).toEqual([]);
  });

  it("keeps conversations private to their session, in order, and deletes them on request", async () => {
    const store = new ConversationStore();
    const { conversationId } = await store.recordExchange({ sessionId: "a", language: "en", userQuery: "q", assistantAnswer: "r" });
    expect((await store.getConversation(conversationId, "a"))?.messages?.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(await store.getConversation(conversationId, "b")).toBeNull();
    expect(await store.listConversations({ sessionId: "b" })).toEqual([]);
    await store.deleteForSession("a");
    expect(await store.getConversation(conversationId, "a")).toBeNull();
  });

  it("stores session records and forgets sessions that stopped coming back", async () => {
    const store = new SessionStore();
    expect(store.persistent).toBe(true);
    const rule = await store.put("a", "rule", { type: "rain" });
    await store.put("a", "rule", { type: "heat" }, rule.id);
    expect((await store.list("rule", "a")).map((r) => r.data)).toEqual([{ type: "heat" }]);
    expect(await store.remove("b", "rule", rule.id)).toBe(false);
    await db.query("UPDATE session_items SET updated_at = NOW() - INTERVAL '100 days'");
    await store.touch("a");
    await applyRetention(90);
    expect(await store.list("rule", "a")).toHaveLength(1);
    await db.query("UPDATE session_items SET updated_at = NOW() - INTERVAL '100 days'");
    await applyRetention(90);
    expect(await store.list("rule", "a")).toHaveLength(0);
  });

  it("restores active warnings after a restart, with long identifiers and without expired ones", async () => {
    const alert = (id: string, hours: number): Alert => ({
      id, source: "NDMA SACHET", hazardType: "heavy_rain", severity: "orange", title: "T".repeat(400), description: "d", instructions: [], affectedAreas: ["Pune"], affectedDistricts: [],
      issuedAt: new Date(Date.now() - 3_600_000).toISOString(), expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString(), language: "en-IN", isActive: true, authority: "IMD Mumbai",
      provenance: { provider: "ndma", sourceLabel: "NDMA", retrievedAt: new Date().toISOString(), validFrom: "", isDemo: false }, createdAt: new Date().toISOString(),
    });
    const long = `urn:oid:${"1.2.".repeat(30)}`;
    const first = new PostgresAlertStore();
    await first.upsert(alert(long, 2));
    await first.upsert(alert("expired", -0.5));
    const restarted = await new PostgresAlertStore().findActive();
    expect(restarted.map((a) => a.id)).toEqual([long]);
    expect(restarted[0].authority).toBe("IMD Mumbai");
  });

  it("lets only one process run a job at a time", async () => {
    let inner: boolean | undefined;
    const outer = await db.exclusive(42, async () => { inner = await db.exclusive(42, async () => undefined); });
    expect([outer, inner]).toEqual([true, false]);
    expect(await db.exclusive(42, async () => undefined)).toBe(true);
  });
});

describe.skipIf(!redis)("Redis", () => {
  it("stores, expires and counts across two connections", async () => {
    const [a, b] = [new CacheService(redis), new CacheService(redis)];
    // The cache answers from memory until the connection is up.
    for (const c of [a, b]) await expect.poll(async () => (await c.ping()).backend, { timeout: 3000 }).toBe("redis");
    const key = `test:${randomUUID()}`;
    await a.set(key, { t: 1 }, 1);
    expect(await b.get(key)).toEqual({ t: 1 });
    expect([await a.incr(`${key}:n`, 5), await b.incr(`${key}:n`, 5)]).toEqual([1, 2]);
    await new Promise((r) => setTimeout(r, 1200));
    expect(await b.get(key)).toBeNull();
  });
});
