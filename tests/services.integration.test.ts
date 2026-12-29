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
import { AgentStore, MAX_TASKS, TooManyTasks } from "../src/server/agent/taskStore";
import { readSpec } from "../src/server/agent/monitoring";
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
    expect(await db.runMigrations()).toEqual(["001_initial.sql", "005_sessions_notifications.sql", "006_agents.sql"]);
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

  const spec = () => readSpec({ place: { name: "Pune", latitude: 18.5, longitude: 73.9 }, conditions: [{ metric: "temperature", comparison: "at_least", value: 30 }], window: { type: "next_hours", hours: 24 } });
  const finding = { key: "e1:start", title: "Warm", body: "30", urgent: false, kind: "start" as const };

  it("gives a due task to one worker only, and to another one after the lease has ended", async () => {
    const [a, b] = [new AgentStore(), new AgentStore()];
    const task = await a.createTask("w", "Warm", spec());
    const now = Date.now() + 1000;
    const got = await Promise.all([a.claimDue(10, 60_000, now), b.claimDue(10, 60_000, now)]);
    expect(got.flat().map((t) => t.id)).toEqual([task.id]);
    expect(await b.claimDue(10, 60_000, now + 30_000)).toEqual([]);
    // The first worker died. The second takes over, and the late answer of the first is not written.
    const [second] = await b.claimDue(10, 60_000, now + 61_000);
    const done = { status: "active" as const, nextRunAt: new Date(now + 3_600_000).toISOString(), failures: 0, state: {}, lastRunAt: new Date(now).toISOString() };
    expect(await a.finishRun(got.flat()[0], done)).toBe(false);
    expect(await b.finishRun(second, done)).toBe(true);
    expect([await a.recordEvent(task, finding), await b.recordEvent(task, finding)]).toEqual([true, false]);
    expect(await b.undelivered()).toHaveLength(1);
    await a.markDelivered(task.id, finding.key);
    expect(await b.undelivered()).toEqual([]);
    // A task paused during a check stays paused.
    await a.updateTask("w", task.id, { status: "active" });
    const [again] = await a.claimDue(10, 60_000, now + 70_000);
    await db.query("UPDATE agent_tasks SET status = 'paused' WHERE id = $1", [task.id]);
    await a.finishRun(again, done);
    expect((await a.getTask("w", task.id))?.status).toBe("paused");
  });

  it("makes one task from one approval, and keeps the limit when requests arrive together", async () => {
    const store = new AgentStore();
    const approval = await store.createApproval({ sessionId: "l", action: "create_monitoring_task", payload: { spec: spec() } });
    const made = await Promise.all([1, 2, 3].map(() => store.createTask("l", "x", spec(), approval.id)));
    expect(new Set(made.map((t) => t.id)).size).toBe(1);
    const decided = await Promise.all([store.decide("l", approval.id, true), store.decide("l", approval.id, false)]);
    expect(decided.filter(Boolean)).toHaveLength(1);
    const results = await Promise.allSettled(Array.from({ length: MAX_TASKS + 4 }, () => store.createTask("l", "x", spec())));
    expect(results.filter((r) => r.status === "rejected" && r.reason instanceof TooManyTasks)).toHaveLength(5);
    // A task that failed does not count, but starting it again must not pass the limit.
    const [one, two] = await store.listTasks("l");
    await db.query("UPDATE agent_tasks SET status = 'failed' WHERE id = ANY($1)", [[one.id, two.id]]);
    await store.createTask("l", "x", spec());
    const again = await Promise.allSettled([one, two].map((t) => store.updateTask("l", t.id, { status: "active" })));
    expect(again.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("keeps executions apart, marks lost ones and deletes everything of a person", async () => {
    const store = new AgentStore();
    const e = await store.startExecution({ sessionId: "w", agent: "weather", trigger: "chat", request: "q", detail: { plan: ["a"] } });
    await store.updateExecution(e.id, { detail: { response: "r" } });
    expect((await store.getExecution("w", e.id))?.detail).toEqual({ plan: ["a"], response: "r" });
    expect(await store.getExecution("l", e.id)).toBeNull();
    await store.updateExecution(e.id, { status: "completed" });
    await store.updateExecution(e.id, { agent: "weather" });
    expect((await store.getExecution("w", e.id))?.completedAt).toBeTruthy();
    await store.updateExecution(e.id, { status: "running" });
    expect((await store.getExecution("w", e.id))?.completedAt).toBeUndefined();
    await db.query("UPDATE agent_executions SET updated_at = NOW() - INTERVAL '10 minutes' WHERE id = $1", [e.id]);
    expect(await store.markInterrupted()).toBe(1);
    await store.audit("w", "person", "x");
    await store.removeAll("w");
    for (const t of ["agent_tasks", "agent_executions", "agent_approvals", "notification_events", "audit_log"]) expect((await db.query(`SELECT count(*)::int AS n FROM ${t} WHERE session_id = 'w'`)).rows[0]).toEqual({ n: 0 });
  });

  it("copies the database used before into a new one, once", async () => {
    const old = new URL(pg!);
    const name = "previous_test";
    await db.query(`DROP DATABASE IF EXISTS ${name}`);
    await db.query(`CREATE DATABASE ${name}`);
    old.pathname = `/${name}`;
    // What people have now moves to the "old" database, and this one starts empty.
    await new ConversationStore().recordExchange({ sessionId: "c", language: "en", userQuery: "It's {\"q\"}", assistantAnswer: "r" });
    await db.close();
    db.init(old.href);
    await db.runMigrations();
    const { conversationId } = await new ConversationStore().recordExchange({ sessionId: "c", language: "mr", userQuery: "It's {\"q\"} पाऊस", assistantAnswer: "r" });
    await new SessionStore().put("c", "rule", { type: "rain" });
    await new AgentStore().createTask("c", "x", spec());
    await db.close();
    db.init(pg);
    await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await db.runMigrations();
    expect(await db.copyFrom("postgresql://postgres@127.0.0.1:1/none")).toBeNull();
    expect(await db.copyFrom(old.href)).toMatchObject({ conversations: 1, messages: 2, session_items: 1, agent_tasks: 1 });
    expect(await db.copyFrom(old.href)).toBeNull();
    expect((await new ConversationStore().getConversation(conversationId, "c"))?.messages?.[0].content).toBe("It's {\"q\"} पाऊस");
    expect(await new AgentStore().listTasks("c")).toHaveLength(1);
    await db.query(`DROP DATABASE ${name}`);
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
