/**
 * WeatherGPT — durable state of the agents: tasks, executions, approvals and what was told.
 * PostgreSQL when connected, otherwise memory. `persistent` says which, and the interface shows it.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { db } from "../db";
import type { Finding, TaskSpec, TaskState } from "./monitoring";

export type TaskStatus = "active" | "paused" | "completed" | "expired" | "failed";
export interface Task {
  id: string; sessionId: string; approvalId?: string; title: string; spec: TaskSpec; status: TaskStatus; nextRunAt: string; expiresAt: string; leaseUntil?: string;
  failures: number; state: TaskState; lastRunAt?: string; createdAt: string;
}
export type ExecutionStatus = "running" | "waiting_approval" | "completed" | "failed" | "interrupted";
export interface ExecutionDetail {
  plan?: string[];
  tools?: { name: string; args: unknown; status: string; message?: string; durationMs: number; at: string }[];
  evidence?: { kind: string; label: string; url?: string; retrievedAt?: string }[];
  response?: string;
  errors?: { code: string; message: string }[];
  usage?: { requests: number; inputTokens: number; outputTokens: number; costUsd: number | null; model?: string };
  /** enough to continue the run after a restart */
  run?: Record<string, unknown>;
}
export interface Execution { id: string; sessionId: string; taskId?: string; agent: string; trigger: "chat" | "schedule"; request: string; status: ExecutionStatus; detail: ExecutionDetail; startedAt: string; completedAt?: string }
export interface Approval { id: string; sessionId: string; executionId?: string; action: string; payload: unknown; status: "pending" | "approved" | "rejected" | "expired"; expiresAt: string; createdAt: string; decidedAt?: string }
export interface NotificationEvent { taskId: string; key: string; title: string; body: string; delivered: boolean; createdAt: string }

export const MAX_TASKS = 20;
export class TooManyTasks extends Error {
  constructor() { super(`One person can have ${MAX_TASKS} open monitoring tasks.`); }
}

const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : undefined);
const toTask = (r: any): Task => ({
  id: r.id, sessionId: r.session_id, approvalId: r.approval_id ?? undefined, title: r.title, spec: r.spec, status: r.status, nextRunAt: iso(r.next_run_at)!, expiresAt: iso(r.expires_at)!, leaseUntil: iso(r.lease_until),
  failures: r.failures, state: r.state, lastRunAt: iso(r.last_run_at), createdAt: iso(r.created_at)!,
});
const toExecution = (r: any): Execution => ({ id: r.id, sessionId: r.session_id, taskId: r.task_id ?? undefined, agent: r.agent, trigger: r.trigger, request: r.request, status: r.status, detail: r.detail, startedAt: iso(r.started_at)!, completedAt: iso(r.completed_at) });
const toApproval = (r: any): Approval => ({ id: r.id, sessionId: r.session_id, executionId: r.execution_id ?? undefined, action: r.action, payload: r.payload, status: r.status === "pending" && Date.parse(r.expires_at) < Date.now() ? "expired" : r.status, expiresAt: iso(r.expires_at)!, createdAt: iso(r.created_at)!, decidedAt: iso(r.decided_at) });
const rows = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows as any[];

const FINISHED: ExecutionStatus[] = ["completed", "failed"];
const CAP = 5_000;

export class AgentStore {
  private tasks = new Map<string, Task>();
  private executions = new Map<string, Execution & { updatedAt: number }>();
  private approvals = new Map<string, Approval>();
  private events = new Map<string, NotificationEvent & { sessionId: string }>();

  get persistent(): boolean { return db.isConnected(); }

  // ── tasks ────────────────────────────────────────────────────────────────
  /** Creates a task. The same approval always gives the same task. */
  async createTask(sessionId: string, title: string, spec: TaskSpec, approvalId?: string, now = Date.now()): Promise<Task> {
    const task: Task = { id: randomUUID(), sessionId, approvalId, title: title.slice(0, 200), spec, status: "active", nextRunAt: new Date(now).toISOString(), expiresAt: spec.expiresAt, failures: 0, state: {}, createdAt: new Date(now).toISOString() };
    if (!db.isConnected()) {
      const same = approvalId && [...this.tasks.values()].find((t) => t.approvalId === approvalId);
      if (same) return same;
      if (this.openTasks(sessionId) >= MAX_TASKS) throw new TooManyTasks();
      this.tasks.set(task.id, task);
      return task;
    }
    return db.transaction(async (c: PoolClient) => {
      // Two requests of one session at the same moment must not pass the limit together.
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`tasks:${sessionId}`]);
      if (approvalId) {
        const same = await c.query("SELECT * FROM agent_tasks WHERE approval_id = $1", [approvalId]);
        if (same.rows[0]) return toTask(same.rows[0]);
      }
      const open = await c.query("SELECT count(*)::int AS n FROM agent_tasks WHERE session_id = $1 AND status IN ('active', 'paused')", [sessionId]);
      if (open.rows[0].n >= MAX_TASKS) throw new TooManyTasks();
      const r = await c.query(
        "INSERT INTO agent_tasks (id, session_id, approval_id, title, spec, next_run_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *",
        [task.id, sessionId, approvalId ?? null, task.title, JSON.stringify(spec), task.nextRunAt, task.expiresAt]
      );
      return toTask(r.rows[0]);
    });
  }

  private openTasks(sessionId: string): number { return [...this.tasks.values()].filter((t) => t.sessionId === sessionId && ["active", "paused"].includes(t.status)).length; }

  async listTasks(sessionId: string): Promise<Task[]> {
    if (db.isConnected()) return (await rows("SELECT * FROM agent_tasks WHERE session_id = $1 ORDER BY created_at DESC LIMIT 100", [sessionId])).map(toTask);
    return [...this.tasks.values()].filter((t) => t.sessionId === sessionId).reverse().slice(0, 100);
  }

  async getTask(sessionId: string, id: string): Promise<Task | null> {
    if (db.isConnected()) return (await rows("SELECT * FROM agent_tasks WHERE id = $1 AND session_id = $2", [id, sessionId])).map(toTask)[0] ?? null;
    const t = this.tasks.get(id);
    return t?.sessionId === sessionId ? t : null;
  }

  /** Pause, resume, or a changed specification. A finished task cannot be woken up again. */
  async updateTask(sessionId: string, id: string, change: { status?: "active" | "paused"; spec?: TaskSpec; title?: string }, now = Date.now()): Promise<Task | null> {
    const next = change.status === "active" || change.spec ? new Date(now).toISOString() : null;
    if (db.isConnected()) return db.transaction(async (c: PoolClient) => {
      // A failed task does not count as open. Starting it again must not pass the limit.
      if (change.status) {
        await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`tasks:${sessionId}`]);
        const open = await c.query("SELECT count(*)::int AS n FROM agent_tasks WHERE session_id = $1 AND status IN ('active', 'paused') AND EXISTS (SELECT 1 FROM agent_tasks WHERE id = $2 AND session_id = $1 AND status = 'failed')", [sessionId, id]);
        if (open.rows[0].n >= MAX_TASKS) throw new TooManyTasks();
      }
      const r = await c.query(
        `UPDATE agent_tasks SET status = COALESCE($3, status), spec = COALESCE($4, spec), title = COALESCE($5, title), expires_at = COALESCE($6, expires_at),
           next_run_at = COALESCE($7, next_run_at), state = CASE WHEN $4::jsonb IS NULL THEN state ELSE '{}'::jsonb END, failures = 0, lease_until = NULL, updated_at = NOW()
         WHERE id = $1 AND session_id = $2 AND status IN ('active', 'paused', 'failed') RETURNING *`,
        [id, sessionId, change.status ?? null, change.spec ? JSON.stringify(change.spec) : null, change.title ?? null, change.spec?.expiresAt ?? null, next]
      );
      return r.rows.map(toTask)[0] ?? null;
    });
    const t = this.tasks.get(id);
    if (!t || t.sessionId !== sessionId || !["active", "paused", "failed"].includes(t.status)) return null;
    if (change.status && t.status === "failed" && this.openTasks(sessionId) >= MAX_TASKS) throw new TooManyTasks();
    Object.assign(t, { status: change.status ?? t.status, spec: change.spec ?? t.spec, title: change.title ?? t.title, expiresAt: change.spec?.expiresAt ?? t.expiresAt, nextRunAt: next ?? t.nextRunAt, failures: 0, leaseUntil: undefined }, change.spec ? { state: {} } : {});
    return t;
  }

  async deleteTask(sessionId: string, id: string): Promise<boolean> {
    if (db.isConnected()) return ((await db.query("DELETE FROM agent_tasks WHERE id = $1 AND session_id = $2", [id, sessionId])).rowCount ?? 0) > 0;
    if (this.tasks.get(id)?.sessionId !== sessionId) return false;
    for (const [k, e] of this.events) if (e.taskId === id) this.events.delete(k);
    for (const [k, e] of this.executions) if (e.taskId === id) this.executions.delete(k);
    return this.tasks.delete(id);
  }

  /** Takes due tasks for one worker. Another worker cannot get them until the lease ends. */
  async claimDue(limit: number, leaseMs: number, now = Date.now()): Promise<Task[]> {
    const [at, lease] = [new Date(now).toISOString(), new Date(now + leaseMs).toISOString()];
    if (db.isConnected()) {
      return (await rows(
        `UPDATE agent_tasks SET lease_until = $2, updated_at = NOW() WHERE id IN (
           SELECT id FROM agent_tasks WHERE status = 'active' AND next_run_at <= $1 AND (lease_until IS NULL OR lease_until < $1)
           ORDER BY next_run_at LIMIT $3 FOR UPDATE SKIP LOCKED) RETURNING *`,
        [at, lease, limit]
      )).map(toTask);
    }
    const due = [...this.tasks.values()].filter((t) => t.status === "active" && t.nextRunAt <= at && (!t.leaseUntil || t.leaseUntil < at)).slice(0, limit);
    for (const t of due) t.leaseUntil = lease;
    return due.map((t) => structuredClone(t));
  }

  /** Writes the outcome of a check, but only while this worker still holds the lease. */
  async finishRun(t: Task, change: { status: TaskStatus; nextRunAt: string; failures: number; state: TaskState; lastRunAt: string }): Promise<boolean> {
    if (db.isConnected()) {
      const r = await db.query(
        `UPDATE agent_tasks SET status = CASE WHEN status = 'active' THEN $3 ELSE status END, next_run_at = $4, failures = $5, state = $6, last_run_at = $7, lease_until = NULL, updated_at = NOW()
         WHERE id = $1 AND lease_until = $2`,
        [t.id, t.leaseUntil, change.status, change.nextRunAt, change.failures, JSON.stringify(change.state), change.lastRunAt]
      );
      return (r.rowCount ?? 0) > 0;
    }
    const cur = this.tasks.get(t.id);
    if (!cur || cur.leaseUntil !== t.leaseUntil) return false;
    Object.assign(cur, change, { status: cur.status === "active" ? change.status : cur.status, leaseUntil: undefined });
    return true;
  }

  // ── what was told ────────────────────────────────────────────────────────
  /** Records a notice. False when the same thing was already recorded. */
  async recordEvent(t: Task, f: Finding): Promise<boolean> {
    if (db.isConnected()) {
      const r = await db.query("INSERT INTO notification_events (task_id, event_key, session_id, title, body) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING", [t.id, f.key, t.sessionId, f.title, f.body]);
      return (r.rowCount ?? 0) > 0;
    }
    const k = `${t.id}|${f.key}`;
    if (this.events.has(k)) return false;
    this.events.set(k, { taskId: t.id, key: f.key, sessionId: t.sessionId, title: f.title, body: f.body, delivered: false, createdAt: new Date().toISOString() });
    return true;
  }
  async markDelivered(taskId: string, key: string): Promise<void> {
    if (db.isConnected()) await db.query("UPDATE notification_events SET delivered = true WHERE task_id = $1 AND event_key = $2", [taskId, key]);
    else { const e = this.events.get(`${taskId}|${key}`); if (e) e.delivered = true; }
  }
  /** Notices that were recorded but not handed over, because the process stopped in between or it was night. */
  async undelivered(limit = 100): Promise<(NotificationEvent & { sessionId: string })[]> {
    if (db.isConnected()) return (await rows("SELECT * FROM notification_events WHERE NOT delivered AND created_at > NOW() - INTERVAL '24 hours' ORDER BY created_at LIMIT $1", [limit])).map((r) => ({ taskId: r.task_id, key: r.event_key, sessionId: r.session_id, title: r.title, body: r.body, delivered: false, createdAt: iso(r.created_at)! }));
    return [...this.events.values()].filter((e) => !e.delivered && Date.now() - Date.parse(e.createdAt) < 86_400_000).slice(0, limit);
  }
  async listEvents(sessionId: string, limit = 50): Promise<NotificationEvent[]> {
    if (db.isConnected()) return (await rows("SELECT * FROM notification_events WHERE session_id = $1 ORDER BY created_at DESC LIMIT $2", [sessionId, limit])).map((r) => ({ taskId: r.task_id, key: r.event_key, title: r.title, body: r.body, delivered: r.delivered, createdAt: iso(r.created_at)! }));
    return [...this.events.values()].filter((e) => e.sessionId === sessionId).reverse().slice(0, limit).map(({ sessionId: _s, ...e }) => e);
  }

  // ── executions ───────────────────────────────────────────────────────────
  async startExecution(e: { id?: string; sessionId: string; taskId?: string; agent: string; trigger: "chat" | "schedule"; request: string; detail?: ExecutionDetail }): Promise<Execution> {
    const out: Execution = { id: e.id ?? randomUUID(), sessionId: e.sessionId, taskId: e.taskId, agent: e.agent, trigger: e.trigger, request: e.request.slice(0, 1000), status: "running", detail: e.detail ?? {}, startedAt: new Date().toISOString() };
    if (db.isConnected()) await db.query("INSERT INTO agent_executions (id, session_id, task_id, agent, trigger, request, status, detail) VALUES ($1, $2, $3, $4, $5, $6, 'running', $7)", [out.id, out.sessionId, out.taskId ?? null, out.agent, out.trigger, out.request, JSON.stringify(out.detail)]);
    else {
      if (this.executions.size > CAP) this.executions.delete(this.executions.keys().next().value!);
      this.executions.set(out.id, { ...out, updatedAt: Date.now() });
    }
    return out;
  }
  async updateExecution(id: string, change: { status?: ExecutionStatus; detail?: ExecutionDetail; agent?: string }): Promise<void> {
    const done = !!change.status && FINISHED.includes(change.status);
    if (db.isConnected()) {
      await db.query("UPDATE agent_executions SET status = COALESCE($2, status), detail = detail || $3::jsonb, agent = COALESCE($4, agent), updated_at = NOW(), completed_at = CASE WHEN $5 THEN NOW() WHEN $2::varchar IS NULL THEN completed_at ELSE NULL END WHERE id = $1",
        [id, change.status ?? null, JSON.stringify(change.detail ?? {}), change.agent ?? null, done]);
      return;
    }
    const e = this.executions.get(id);
    if (e) Object.assign(e, { status: change.status ?? e.status, agent: change.agent ?? e.agent, detail: { ...e.detail, ...change.detail }, updatedAt: Date.now(), completedAt: done ? new Date().toISOString() : change.status ? undefined : e.completedAt });
  }
  async getExecution(sessionId: string, id: string): Promise<Execution | null> {
    if (db.isConnected()) return (await rows("SELECT * FROM agent_executions WHERE id = $1 AND session_id = $2", [id, sessionId])).map(toExecution)[0] ?? null;
    const e = this.executions.get(id);
    return e?.sessionId === sessionId ? e : null;
  }
  async listExecutions(sessionId: string, o: { taskId?: string; limit?: number } = {}): Promise<Execution[]> {
    const limit = o.limit ?? 50;
    if (db.isConnected()) return (await rows("SELECT * FROM agent_executions WHERE session_id = $1 AND ($2::uuid IS NULL OR task_id = $2) ORDER BY started_at DESC LIMIT $3", [sessionId, o.taskId ?? null, limit])).map(toExecution);
    return [...this.executions.values()].filter((e) => e.sessionId === sessionId && (!o.taskId || e.taskId === o.taskId)).reverse().slice(0, limit);
  }
  /** Runs whose process went away. They can be continued from their checkpoint. */
  async markInterrupted(olderThanMs = 5 * 60_000): Promise<number> {
    if (db.isConnected()) return (await db.query("UPDATE agent_executions SET status = 'interrupted', updated_at = NOW() WHERE status = 'running' AND updated_at < NOW() - make_interval(secs => $1)", [olderThanMs / 1000])).rowCount ?? 0;
    let n = 0;
    for (const e of this.executions.values()) if (e.status === "running" && Date.now() - e.updatedAt > olderThanMs) { e.status = "interrupted"; n++; }
    return n;
  }

  // ── approvals ────────────────────────────────────────────────────────────
  async createApproval(a: { sessionId: string; executionId?: string; action: string; payload: unknown; ttlMs?: number }): Promise<Approval> {
    const now = Date.now();
    const out: Approval = { id: randomUUID(), sessionId: a.sessionId, executionId: a.executionId, action: a.action, payload: a.payload, status: "pending", createdAt: new Date(now).toISOString(), expiresAt: new Date(now + (a.ttlMs ?? 86_400_000)).toISOString() };
    if (db.isConnected()) await db.query("INSERT INTO agent_approvals (id, session_id, execution_id, action, payload, expires_at) VALUES ($1, $2, $3, $4, $5, $6)", [out.id, out.sessionId, out.executionId ?? null, out.action, JSON.stringify(out.payload), out.expiresAt]);
    else this.approvals.set(out.id, out);
    return out;
  }
  async getApproval(sessionId: string, id: string): Promise<Approval | null> {
    if (db.isConnected()) return (await rows("SELECT * FROM agent_approvals WHERE id = $1 AND session_id = $2", [id, sessionId])).map(toApproval)[0] ?? null;
    const a = this.approvals.get(id);
    return a?.sessionId === sessionId ? { ...a, status: a.status === "pending" && Date.parse(a.expiresAt) < Date.now() ? "expired" : a.status } : null;
  }
  async listApprovals(sessionId: string): Promise<Approval[]> {
    if (db.isConnected()) return (await rows("SELECT * FROM agent_approvals WHERE session_id = $1 AND status = 'pending' AND expires_at > NOW() ORDER BY created_at DESC LIMIT 50", [sessionId])).map(toApproval);
    return [...this.approvals.values()].filter((a) => a.sessionId === sessionId && a.status === "pending" && Date.parse(a.expiresAt) > Date.now()).reverse();
  }
  /** Only the first decision counts. */
  async decide(sessionId: string, id: string, approved: boolean): Promise<Approval | null> {
    const status = approved ? "approved" : "rejected";
    if (db.isConnected()) return (await rows("UPDATE agent_approvals SET status = $3, decided_at = NOW() WHERE id = $1 AND session_id = $2 AND status = 'pending' AND expires_at > NOW() RETURNING *", [id, sessionId, status])).map(toApproval)[0] ?? null;
    const a = this.approvals.get(id);
    if (!a || a.sessionId !== sessionId || a.status !== "pending" || Date.parse(a.expiresAt) < Date.now()) return null;
    return Object.assign(a, { status, decidedAt: new Date().toISOString() });
  }

  // ── audit, deletion, retention ───────────────────────────────────────────
  async audit(sessionId: string, actor: "person" | "agent" | "worker", action: string, target?: string, detail?: unknown): Promise<void> {
    if (db.isConnected()) await db.query("INSERT INTO audit_log (session_id, actor, action, target, detail) VALUES ($1, $2, $3, $4, $5)", [sessionId, actor, action, target ?? null, detail === undefined ? null : JSON.stringify(detail)]);
  }
  async removeAll(sessionId: string): Promise<void> {
    if (db.isConnected()) for (const t of ["agent_approvals", "agent_executions", "agent_tasks", "audit_log"]) await db.query(`DELETE FROM ${t} WHERE session_id = $1`, [sessionId]);
    for (const m of [this.tasks, this.executions, this.approvals, this.events] as Map<string, { sessionId: string }>[]) for (const [k, v] of m) if (v.sessionId === sessionId) m.delete(k);
  }
  async applyRetention(days: number): Promise<void> {
    if (!db.isConnected()) return;
    // A check every half hour writes many rows, so scheduled runs are kept for a shorter time.
    await db.query("DELETE FROM agent_executions WHERE started_at < NOW() - make_interval(days => CASE WHEN trigger = 'schedule' THEN LEAST(14, $1::int) ELSE $1::int END)", [days]);
    await db.query("DELETE FROM agent_tasks WHERE status IN ('completed', 'expired', 'failed') AND updated_at < NOW() - make_interval(days => $1)", [days]);
    await db.query("DELETE FROM agent_approvals WHERE created_at < NOW() - make_interval(days => $1)", [days]);
    await db.query("DELETE FROM audit_log WHERE at < NOW() - make_interval(days => $1)", [days]);
  }
}
