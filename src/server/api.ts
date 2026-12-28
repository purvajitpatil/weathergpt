/** WeatherGPT — API v1: shared middleware, then the route files. */
import { Router } from "express";
import type { AppConfig } from "./config";
import type { CacheService } from "./cache";
import type { WeatherGPTEngine } from "./engine";
import type { LLMGateway } from "./gateway/llmGateway";
import type { AlertService } from "./services/alertsService";
import { Intelligence } from "./services/intelligence";
import { ConversationStore } from "./services/conversationStore";
import { SessionStore } from "./services/sessionStore";
import { NotificationService } from "./services/notifications";
import { huggingFaceEmbed } from "./rag/verifiedCorpus";
import { AgentStore } from "./agent/taskStore";
import { AgentRuns } from "./agent/runs";
import { MonitoringWorker } from "./agent/worker";
import { attachOptionalSession } from "./middleware/auth";
import { connectingAddress, cors, errorHandler, HttpError, rateLimit, requestContext } from "./middleware/http";
import { weatherRoutes } from "./routes/weather";
import { personalRoutes } from "./routes/personal";
import { agentRoutes } from "./routes/agents";
import { internalRoutes } from "./routes/internal";
import { mlRoutes } from "./routes/ml";
import { systemRoutes } from "./routes/system";

export interface ApiDeps {
  cfg: AppConfig;
  engine: WeatherGPTEngine;
  alerts: AlertService;
  cache: CacheService;
  llm: LLMGateway | null;
}

export interface ApiService {
  router: Router;
  notifications: NotificationService;
  agents: AgentStore;
  worker: MonitoringWorker;
}

export function createApi(base: ApiDeps): ApiService {
  const { cfg, engine, alerts, cache } = base;
  const intel = new Intelligence({ cfg, engine, alerts, cache });
  const store = new SessionStore();
  const agents = new AgentStore();
  const conversations = new ConversationStore();
  const notifications = new NotificationService({ cfg, engine, intel, alerts, store });
  const worker = new MonitoringWorker({ cache, engine, alerts, store: agents, notifications });
  const runs = new AgentRuns({ cfg, cache, engine, intel, alerts, store: agents, sessions: store, conversations, embed: huggingFaceEmbed(cfg.hfApiKey, cfg.embeddingModel) });
  const deps = { ...base, intel, store, conversations, notifications, agents, runs, worker };

  const router = Router();
  router.use(requestContext, cors(cfg));
  if (cfg.trustProxy > 1) router.use(rateLimit(cache, "peer", cfg.rateLimitMaxPerWindow * 10, cfg.rateLimitWindowMs, connectingAddress(cfg.trustProxy)));
  // Our own services have their own keys and their own limit.
  router.use(internalRoutes(deps));
  router.use(rateLimit(cache, "v1", cfg.rateLimitMaxPerWindow, cfg.rateLimitWindowMs), attachOptionalSession);
  router.use(systemRoutes(deps), weatherRoutes(deps), personalRoutes(deps), agentRoutes(deps), mlRoutes(deps));
  router.use((_req, _res, next) => next(new HttpError(404, "not_found", "Route not found.")));
  router.use(errorHandler);
  return { router, notifications, agents, worker };
}
