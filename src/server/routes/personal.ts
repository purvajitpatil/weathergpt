/** WeatherGPT — assistant, private conversations, sessions and notifications. */
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { LANGS } from "../../../shared/i18n/conditions";
import { Copilot } from "../assistant/copilot";
import { huggingFaceEmbed } from "../rag/verifiedCorpus";
import { handler, HttpError, rateLimit } from "../middleware/http";
import { issueSessionToken } from "../middleware/auth";
import { MAX_RULES, pushSchema, ruleSchema, settingsSchema, type Notice } from "../services/notifications";
import { needSession, ok, parse, placeInput, resolvePlaceInput, sessionOf, type RouteDeps } from "./shared";

const chatBody = z.object({
  query: z.string().trim().min(1, "query is required").max(1000),
  location: placeInput.optional(),
  language: z.enum(LANGS).optional(),
  conversationId: z.uuid().optional(),
  units: z.object({ temperature: z.enum(["C", "F"]).optional(), wind: z.enum(["kmh", "mph", "ms"]).optional() }).optional(),
}).strip();
const feedbackBody = z.object({
  messageId: z.string().min(1).max(64), rating: z.enum(["up", "down"]), comment: z.string().max(1000).optional(),
}).strip();
const SESSION_SECONDS = 86_400 * 30;

export function personalRoutes({ cfg, engine, alerts, cache, llm, intel, conversations, store, notifications }: RouteDeps): Router {
  const r = Router();
  const copilot = new Copilot({ engine, intel, alerts, cache, llm, embed: huggingFaceEmbed(cfg.hfApiKey, cfg.embeddingModel) });
  const uuid = (v: unknown) => parse(z.uuid(), v, "invalid_id");

  // ── session: an anonymous id the server chooses, so nobody can claim someone else's ─
  r.post("/auth/session", rateLimit(cache, "session", 20, 60_000), handler(async (req, res) => {
    const known = sessionOf(req);
    if (known) await store.touch(known);
    const sessionId = known ?? randomUUID();
    res.status(201).json(ok({ sessionId, token: issueSessionToken(sessionId, "user", SESSION_SECONDS), role: "user", expiresInSeconds: SESSION_SECONDS }));
  }));
  r.delete("/auth/session", handler(async (req, res) => {
    const id = needSession(req);
    await Promise.all([conversations.deleteForSession(id), store.removeAll(id)]);
    res.json(ok({ deleted: true }));
  }));

  // ── assistant ────────────────────────────────────────────────────────────
  r.post(["/chat", "/assistant/chat"], rateLimit(cache, "chat", Math.min(20, cfg.rateLimitMaxPerWindow), 60_000), handler(async (req, res) => {
    const body = parse(chatBody, req.body, "invalid_chat_body");
    const sessionId = sessionOf(req);
    const started = Date.now();
    // Only the owner can continue a conversation. Anything else starts a new one.
    const earlier = body.conversationId && sessionId ? await conversations.getConversation(body.conversationId, sessionId) : null;
    let place;
    if (body.location) {
      try {
        place = await resolvePlaceInput(engine, body.location);
      } catch (err) {
        if (!(err instanceof HttpError) || err.status === 409) throw err;
      }
    }
    const a = await copilot.ask({ query: body.query, language: body.language, location: place, units: body.units, history: earlier?.messages?.filter((m) => m.role !== "system").map((m) => ({ role: m.role as "user" | "assistant", content: m.content })) });
    const evidence = a.data ? engine.buildEvidence(a.data).evidence : [];
    const saved = await conversations.recordExchange({
      conversationId: earlier?.id, sessionId, location: a.location?.fullLabel, language: a.understanding.language, userQuery: body.query, assistantAnswer: a.chat.answer,
      structuredData: { ...a.chat, citations: a.citations, toolCalls: a.toolCalls }, safetyIssues: a.validationIssues, evidence, modelUsed: a.modelUsed, latencyMs: Date.now() - started, dataMode: a.data?.mode,
    });
    res.json(ok({
      conversationId: saved.conversationId, messageId: saved.messageId, query: body.query, status: a.status, understanding: a.understanding, location: a.location, candidates: a.candidates,
      chat: a.chat, toolCalls: a.toolCalls, citations: a.citations, evidence, alerts: a.data?.alerts ?? [], risk: a.data?.risk, sources: a.data?.sources ?? [],
      dataStatus: a.data?.dataStatus ?? (a.toolCalls.some((t) => t.status === "ok") ? "LIVE" : "UNAVAILABLE"), componentStatus: a.data?.componentStatus,
      llmUsed: a.llmUsed, modelUsed: a.modelUsed, validationIssues: a.validationIssues, timeRange: a.understanding.timeRange,
    }));
  }));
  r.get("/assistant/conversations", handler(async (req, res) => {
    const sessionId = needSession(req);
    const page = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), offset: z.coerce.number().int().min(0).default(0) }), { limit: req.query.limit, offset: req.query.offset });
    res.json(ok({ conversations: await conversations.listConversations({ sessionId, ...page }), ...page }));
  }));
  r.get("/assistant/conversations/:id", handler(async (req, res) => {
    const conversation = await conversations.getConversation(uuid(req.params.id), needSession(req));
    if (!conversation) throw new HttpError(404, "conversation_not_found", "Conversation not found.");
    res.json(ok(conversation));
  }));
  r.post("/assistant/feedback", handler(async (req, res) => {
    const item = await store.put(sessionOf(req) ?? "anonymous", "feedback", parse(feedbackBody, req.body, "invalid_feedback"));
    res.status(201).json(ok({ id: item.id, recorded: true, createdAt: item.createdAt }));
  }));

  // ── notifications ────────────────────────────────────────────────────────
  r.get("/notifications", handler(async (req, res) => {
    const id = needSession(req);
    const [rules, notices, settings, push] = await Promise.all([store.list("rule", id), store.list<Notice>("notice", id, 50), notifications.settings(id), store.list("push", id, 10)]);
    res.json(ok({
      rules, notices, settings, pushSubscriptions: push.length, pushAvailable: notifications.pushEnabled, vapidPublicKey: notifications.pushEnabled ? cfg.vapidPublicKey : undefined, persistent: store.persistent,
    }));
  }));
  r.post("/notifications/rules", handler(async (req, res) => {
    const id = needSession(req);
    const rule = parse(ruleSchema, req.body, "invalid_rule");
    if ((await store.list("rule", id)).length >= MAX_RULES) throw new HttpError(409, "too_many_rules", `A session can have ${MAX_RULES} rules.`);
    res.status(201).json(ok(await store.put(id, "rule", rule)));
  }));
  r.delete("/notifications/rules/:id", handler(async (req, res) => {
    if (!(await store.remove(needSession(req), "rule", uuid(req.params.id)))) throw new HttpError(404, "rule_not_found", "Rule not found.");
    res.json(ok({ deleted: true }));
  }));
  r.put("/notifications/settings", handler(async (req, res) => {
    const id = needSession(req);
    const settings = parse(settingsSchema, req.body, "invalid_settings");
    await store.put(id, "settings", settings, "settings");
    res.json(ok(settings));
  }));
  r.post("/notifications/read", handler(async (req, res) => {
    const id = needSession(req);
    const open = (await store.list<Notice>("notice", id, 50)).filter((n) => !n.data.read);
    await Promise.all(open.map((n) => store.put(id, "notice", { ...n.data, read: true }, n.id)));
    res.json(ok({ read: open.length }));
  }));
  r.post("/notifications/push", handler(async (req, res) => {
    const id = needSession(req);
    if (!notifications.pushEnabled) throw new HttpError(503, "push_not_configured", "Push messages are not set up on this server.");
    const sub = parse(pushSchema, req.body, "invalid_subscription");
    const known = await store.list<{ endpoint: string }>("push", id, 10);
    if (known.length >= 5) throw new HttpError(409, "too_many_devices", "A session can have five devices.");
    const same = known.find((k) => k.data.endpoint === sub.endpoint);
    await store.put(id, "push", sub, same?.id);
    res.status(201).json(ok({ subscribed: true }));
  }));
  r.delete("/notifications/push", handler(async (req, res) => {
    const id = needSession(req);
    await Promise.all((await store.list("push", id, 10)).map((p) => store.remove(id, "push", p.id)));
    res.json(ok({ subscribed: false }));
  }));
  return r;
}
