/**
 * One question to the assistant. The AI model answers first, as a stream. When it cannot, the same question goes to the
 * rule-based assistant, and the answer says so. The two are never mixed up.
 */
import { ApiError, own, ownStream } from "./api";
import { settings, type Place } from "./store";
import { wake } from "./wake";
import type { ApprovalCard, ChatReply, ResolvedLocation, RunEvent, RunResult } from "./types";

export interface Answer {
  text: string;
  messageId?: string;
  conversationId?: string;
  language: string;
  citations: ChatReply["citations"];
  candidates?: ResolvedLocation[];
  followUps: string[];
  /** the model that wrote it; missing when fixed rules did */
  model?: string;
  /** why the model did not answer */
  fallbackReason?: string;
  removed: number;
  disclaimer?: string;
  dataStatus?: ChatReply["dataStatus"];
}
export interface Progress { text: string; node?: string; tools: { name: string; status: string }[]; executionId?: string }
export type Outcome = { answer: Answer; approval?: undefined } | { approval: ApprovalCard; conversationId?: string; answer?: undefined };

export const spot = (p: Place) => ({ name: p.name, latitude: Number(p.latitude.toFixed(3)), longitude: Number(p.longitude.toFixed(3)) });
/** These end the question: asking the rules instead would hide a real problem or repeat the same one. */
const FINAL = new Set(["offline", "rate_limited", "invalid_chat_body", "location_ambiguous", "interrupted"]);

const fromRun = (r: RunResult): Answer => ({
  text: r.answer, messageId: r.messageId, conversationId: r.conversationId, language: r.language, citations: r.citations, candidates: r.candidates, followUps: r.followUps,
  model: r.usage?.requests ? r.model : undefined, removed: r.validationIssues.filter((i) => i.severity === "error").length,
});
const fromRules = (r: ChatReply, fallbackReason?: string): Answer => ({
  text: [r.chat.answer, r.chat.recommendation && !r.chat.answer.includes(r.chat.recommendation) ? r.chat.recommendation : ""].filter(Boolean).join("\n"),
  messageId: r.messageId, conversationId: r.conversationId, language: r.chat.language, citations: r.citations, candidates: r.candidates, followUps: r.chat.followUpSuggestions,
  model: r.llmUsed ? r.modelUsed : undefined, fallbackReason, removed: 0, disclaimer: r.chat.disclaimer ?? undefined, dataStatus: r.status === "answered" && r.toolCalls.length > 0 ? r.dataStatus : undefined,
});

async function follow(path: string, body: unknown, show: (p: Progress) => void): Promise<Outcome> {
  let p: Progress = { text: "", tools: [] };
  let approval: ApprovalCard | undefined;
  let result: RunResult | undefined;
  const next = (change: Partial<Progress>) => { p = { ...p, ...change }; show(p); };
  try {
    await ownStream<RunEvent>(path, body, (e) => {
      switch (e.type) {
        case "run": return next({ executionId: e.executionId });
        case "step": return next({ node: e.node });
        case "token": return next({ text: p.text + e.text });
        case "reset": return next({ text: "" });
        case "tool": return next({ tools: [...p.tools.filter((t) => !(t.name === e.name && t.status === "running")), { name: e.name, status: e.status }] });
        case "approval": approval = e.approval; return;
        case "done": result = e.result; return;
        case "error": throw new ApiError(502, e.code, e.message);
      }
    });
  } catch (err) {
    // A lost connection after the start is an interrupted answer: it can be continued.
    if (err instanceof ApiError && err.code === "offline" && p.executionId) throw new ApiError(0, "interrupted", err.message, { executionId: p.executionId });
    if (err instanceof ApiError && err.code === "interrupted") throw new ApiError(502, "interrupted", err.message, { executionId: p.executionId });
    throw err;
  }
  if (!result) throw new ApiError(502, "interrupted", "The answer was interrupted.", { executionId: p.executionId });
  return approval ? { approval, conversationId: result.conversationId } : { answer: fromRun(result) };
}

export async function askAssistant(query: string, o: { place: Place | null; conversationId?: string; show: (p: Progress) => void }): Promise<Outcome> {
  const s = settings();
  const body = { query, language: s.lang, conversationId: o.conversationId, units: { temperature: s.temperature, wind: s.wind }, location: o.place ? spot(o.place) : undefined };
  const ask = () => follow("/assistant/stream", body, o.show);
  try {
    return await ask().catch(async (err) => {
      if (!(err instanceof ApiError) || err.code !== "ai_service_unavailable") throw err;
      // The model's service slept. The trained models are its tools, so they are started as well.
      o.show({ text: "", tools: [], node: "connecting" });
      void wake("models");
      if (!(await wake("ai"))) throw err;
      return ask();
    });
  } catch (err) {
    if (!(err instanceof ApiError) || FINAL.has(err.code)) throw err;
    o.show({ text: "", tools: [] });
    return { answer: fromRules(await own<ChatReply>("POST", "/assistant/chat", body), err.message) };
  }
}
export const continueRun = (executionId: string, show: (p: Progress) => void) => follow(`/agents/executions/${executionId}/resume`, {}, show);
