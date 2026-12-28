/** WeatherGPT — streamed AI answers, and everything on the My Agents page. */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { LANGS } from "../../../shared/i18n/conditions";
import { handler, HttpError, rateLimit } from "../middleware/http";
import type { ResolvedLocation } from "../core/models";
import { ACTIVITIES } from "../services/activity";
import { describeSpec, placeSchema, readSpec } from "../agent/monitoring";
import { RunError, type RunEvent, type RunResult } from "../agent/runs";
import { MAX_TASKS, TooManyTasks, type Task } from "../agent/taskStore";
import { needSession, ok, parse, placeInput, resolvePlaceInput, type RouteDeps } from "./shared";

const askBody = z.object({
  query: z.string().trim().min(1, "query is required").max(1000),
  location: placeInput.optional(),
  language: z.enum(LANGS).optional(),
  conversationId: z.uuid().optional(),
  units: z.object({ temperature: z.enum(["C", "F"]).optional(), wind: z.enum(["kmh", "mph", "ms"]).optional() }).optional(),
}).strip();
const taskBody = z.object({ title: z.string().trim().min(1).max(120).optional(), spec: z.unknown() }).strict();
const taskChange = z.object({ status: z.enum(["active", "paused"]).optional(), title: z.string().trim().min(1).max(120).optional(), spec: z.unknown().optional() }).strict()
  .refine((c) => Object.keys(c).length > 0, "Nothing to change.");
/** What the agents may know about a person. Only what they typed in themselves. */
export const profileSchema = z.object({
  activities: z.array(z.enum(ACTIVITIES)).max(5).default([]),
  places: z.array(placeSchema.extend({ label: z.string().max(40).optional() }).strict()).max(20).default([]),
}).strict();
export type Profile = z.infer<typeof profileSchema>;

const STATUS: Record<string, number> = {
  llm_not_configured: 503, ai_service_unavailable: 503, llm_daily_limit: 429, llm_session_limit: 429, llm_rate_limited: 429, execution_not_found: 404, approval_not_found: 404, task_not_found: 404,
  not_resumable: 409, approval_expired: 409, already_decided: 409, too_many_tasks: 409,
};
const asHttp = (err: unknown): unknown => (err instanceof RunError ? new HttpError(STATUS[err.code] ?? 502, err.code, err.message, err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : undefined) : err);
const view = (t: Task) => ({ ...t, summary: describeSpec(t.spec), leaseUntil: undefined, sessionId: undefined });

/** Sends the events of a run. The run goes on when the reader leaves, so that the answer is stored. */
async function streamRun(req: Request, res: Response, run: (emit: (e: RunEvent) => void) => Promise<RunResult>): Promise<void> {
  let open = false;
  let gone = false;
  req.on("close", () => { gone = true; });
  const write = (text: string) => { if (!gone) res.write(text); };
  const begin = () => {
    if (open) return;
    open = true;
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  };
  const beat = setInterval(() => { if (open) write(": waiting\n\n"); }, 15_000);
  try {
    await run((e) => { begin(); write(`data: ${JSON.stringify(e)}\n\n`); });
  } catch (err) {
    // Before the first event there is still a normal error response.
    if (!open) throw asHttp(err);
    const e = err instanceof RunError ? err : new RunError("internal", "The answer stopped because of an internal error.");
    write(`data: ${JSON.stringify({ type: "error", code: e.code, message: e.message, retryAfterSeconds: e.retryAfterSeconds } satisfies RunEvent)}\n\n`);
  } finally {
    clearInterval(beat);
  }
  res.end();
}

export function agentRoutes({ cfg, cache, engine, conversations, store, agents, runs, worker }: RouteDeps): Router {
  const r = Router();
  const uuid = (v: unknown) => parse(z.uuid(), v, "invalid_id");
  const profileOf = async (id: string): Promise<Profile> => profileSchema.parse((await store.list("profile", id, 1))[0]?.data ?? {});
  const readTask = (input: unknown) => {
    try {
      return readSpec(input);
    } catch (err) {
      if (err instanceof z.ZodError) throw new HttpError(400, "invalid_task", `${err.issues[0].path.join(".")}: ${err.issues[0].message}`);
      throw err;
    }
  };

  // ── asking ───────────────────────────────────────────────────────────────
  // New sessions are free, so the limit for one session does not stop one address from using up everybody's free requests.
  const perAddressAndDay = rateLimit(cache, "llm-day", Math.ceil(cfg.llmDailyRequests / 2), 86_400_000);
  r.post("/assistant/stream", perAddressAndDay, rateLimit(cache, "chat", Math.min(20, cfg.rateLimitMaxPerWindow), 60_000), handler(async (req, res) => {
    const body = parse(askBody, req.body, "invalid_chat_body");
    const sessionId = needSession(req);
    const earlier = body.conversationId ? await conversations.getConversation(body.conversationId, sessionId) : null;
    let place: ResolvedLocation | undefined;
    if (body.location) {
      try {
        place = await resolvePlaceInput(engine, body.location);
      } catch (err) {
        if (!(err instanceof HttpError) || err.status === 409) throw err;
      }
    }
    await streamRun(req, res, (emit) => runs.start({
      sessionId, query: body.query, language: body.language, place, units: body.units, conversationId: earlier?.id,
      history: earlier?.messages?.filter((m) => m.role !== "system").map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
    }, emit));
  }));
  r.post("/agents/executions/:id/resume", rateLimit(cache, "chat", 10, 60_000), handler(async (req, res) => {
    const [session, id] = [needSession(req), uuid(req.params.id)];
    await streamRun(req, res, (emit) => runs.resume(session, id, emit));
  }));

  // ── overview ─────────────────────────────────────────────────────────────
  r.get("/agents/status", handler(async (_req, res) => {
    const [ai, last] = await Promise.all([runs.status(), cache.get<string>("monitoring:last-pass")]);
    res.json(ok({ ai, monitoring: { persistent: agents.persistent, lastPassAt: worker.lastRunAt ?? last ?? null, wakeUpConfigured: !!(cfg.scheduleRepository || cfg.scheduleKey) }, limits: { tasks: MAX_TASKS, questionsPerDay: cfg.llmSessionDailyQuestions } }));
  }));
  r.get("/agents/overview", handler(async (req, res) => {
    const id = needSession(req);
    const [tasks, approvals, executions, events, profile] = await Promise.all([agents.listTasks(id), agents.listApprovals(id), agents.listExecutions(id, { limit: 30 }), agents.listEvents(id, 30), profileOf(id)]);
    res.json(ok({
      tasks: tasks.map(view), events, profile, persistent: agents.persistent,
      approvals: approvals.map((a) => ({ id: a.id, action: a.action, createdAt: a.createdAt, expiresAt: a.expiresAt, ...(a.payload as { title: string; spec: Task["spec"] }), summary: describeSpec((a.payload as { spec: Task["spec"] }).spec) })),
      executions: executions.map(({ detail, sessionId: _s, ...e }) => ({ ...e, response: detail.response, errors: detail.errors, tools: detail.tools?.map((t) => t.name) })),
    }));
  }));
  r.get("/agents/executions/:id", handler(async (req, res) => {
    const e = await agents.getExecution(needSession(req), uuid(req.params.id));
    if (!e) throw new HttpError(404, "execution_not_found", "This run was not found.");
    const { run: _run, tools, ...detail } = e.detail;
    res.json(ok({ ...e, sessionId: undefined, detail: { ...detail, tools: tools?.map(({ name, args, status, message, durationMs, at }) => ({ name, args, status, message, durationMs, at })) } }));
  }));

  // ── tasks ────────────────────────────────────────────────────────────────
  r.post("/agents/tasks", handler(async (req, res) => {
    const id = needSession(req);
    const body = parse(taskBody, req.body, "invalid_task");
    const spec = readTask(body.spec);
    try {
      const task = await agents.createTask(id, body.title ?? `${spec.place.name}`, spec);
      await agents.audit(id, "person", "create_monitoring_task", task.id);
      res.status(201).json(ok(view(task)));
    } catch (err) {
      if (err instanceof TooManyTasks) throw new HttpError(409, "too_many_tasks", `One person can have ${MAX_TASKS} monitoring tasks.`);
      throw err;
    }
  }));
  r.put("/agents/tasks/:id", handler(async (req, res) => {
    const [session, id] = [needSession(req), uuid(req.params.id)];
    const { spec, ...change } = parse(taskChange, req.body, "invalid_task");
    const task = await agents.updateTask(session, id, { ...change, ...(spec === undefined ? {} : { spec: readTask(spec) }) });
    if (!task) throw new HttpError(404, "task_not_found", "This task was not found, or it has ended.");
    await agents.audit(session, "person", "update_monitoring_task", id, change);
    res.json(ok(view(task)));
  }));
  r.delete("/agents/tasks/:id", handler(async (req, res) => {
    const [session, id] = [needSession(req), uuid(req.params.id)];
    if (!(await agents.deleteTask(session, id))) throw new HttpError(404, "task_not_found", "This task was not found.");
    await agents.audit(session, "person", "delete_monitoring_task", id);
    res.json(ok({ deleted: true }));
  }));
  r.post("/agents/tasks/:id/check", rateLimit(cache, "check", 6, 60_000), handler(async (req, res) => {
    const [session, id] = [needSession(req), uuid(req.params.id)];
    const task = await agents.getTask(session, id);
    if (task?.status !== "active") throw new HttpError(task ? 409 : 404, task ? "task_not_active" : "task_not_found", task ? "Only an active task can be checked." : "This task was not found.");
    await agents.updateTask(session, id, { status: "active" });
    await worker.runDue();
    res.json(ok({ task: view((await agents.getTask(session, id))!), executions: await agents.listExecutions(session, { taskId: id, limit: 1 }) }));
  }));
  r.post("/agents/approvals/:id", handler(async (req, res) => {
    const [session, id] = [needSession(req), uuid(req.params.id)];
    const { approved } = parse(z.object({ approved: z.boolean() }).strict(), req.body);
    try {
      const d = await runs.decide(session, id, approved);
      if (d.task) void worker.runDue().catch(() => undefined);
      res.json(ok({ status: d.approval.status, task: d.task && view(d.task) }));
    } catch (err) {
      throw asHttp(err);
    }
  }));

  // ── what the agents know about the person ────────────────────────────────
  r.get("/agents/profile", handler(async (req, res) => { res.json(ok(await profileOf(needSession(req)))); }));
  r.put("/agents/profile", handler(async (req, res) => {
    const id = needSession(req);
    const profile = parse(profileSchema, req.body, "invalid_profile");
    await store.put(id, "profile", profile, "profile");
    res.json(ok(profile));
  }));
  r.delete("/agents/profile", handler(async (req, res) => {
    await store.remove(needSession(req), "profile", "profile");
    res.json(ok({ deleted: true }));
  }));
  return r;
}
