/**
 * WeatherGPT — configuration & environment validation.
 *
 * Fails fast for critical misconfiguration, degrades gracefully elsewhere.
 */

export type NodeEnv = "development" | "test" | "production";
export type DemoMode = "on" | "off" | "auto";

export interface AppConfig {
  nodeEnv: NodeEnv;
  port: number;
  demoMode: DemoMode;
  databaseUrl?: string;
  redisUrl?: string;
  geminiApiKey?: string;
  geminiModel: string;
  mlInferenceUrl?: string;
  mlModelVersion: string;
  corsOrigins: string[];
  rateLimitWindowMs: number;
  rateLimitMaxPerWindow: number;
  cacheTtlSeconds: {
    current: number;
    forecast: number;
    aqi: number;
    geo: number;
    alerts: number;
  };
  requestTimeoutMs: number;
  llmTimeoutMs: number;
  logLevel: "debug" | "info" | "warn" | "error";
  // ─── Phase 2: Open-source LLM providers ─────────────────────────────
  // Default LLM provider: "huggingface" | "ollama" | "gemini" | "none"
  llmProvider: "huggingface" | "ollama" | "gemini" | "none";
  hfApiKey?: string;
  hfBaseUrl?: string;
  hfModel?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  embeddingModel?: string;
  // ─── Official warning sources (Phase 1) ────────────────────────────
  ndmaSachetEnabled: boolean;
  ndmaSachetUrl?: string;
  imdEnabled: boolean;
  imdApiKey?: string;
  imdDistrictIds: number[];
  // ─── Provider keys (all optional, server-side only) ────────────────
  openMeteoApiKey?: string;
  openAqApiKey?: string;
  /** GDACS disaster events are open data, so this is on unless disabled */
  gdacsEnabled: boolean;
  /** extra CAP feeds: "Label|https://…,Label|https://…" */
  capFeeds: { label: string; url: string }[];
  osrmUrl?: string;
  mlApiKey?: string;
  // ─── Web push ──────────────────────────────────────────────────────
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
  retentionDays: number;
  // ─── 4.0: agents ───────────────────────────────────────────────────
  /** the Python service that runs the agent graph and talks to the language model */
  aiServiceUrl?: string;
  /** shared secret between this server and the AI service; also signs run tokens */
  aiServiceKey?: string;
  /** model requests all visitors together may cause in one day (UTC) */
  llmDailyRequests: number;
  llmSessionDailyQuestions: number;
  /** where the schedule must call from: "owner/repository" on GitHub */
  scheduleRepository?: string;
  scheduleRef: string;
  scheduleKey?: string;
  publicUrl?: string;
  /** false when a separate worker process does the monitoring */
  embeddedWorker: boolean;
  /** false: without visitors the recurring work is left to the schedule, so that a free database can go to sleep */
  idleJobs: boolean;
  /** the database used before, copied once into an empty new one */
  previousDatabaseUrl?: string;
  /** proxies in front of the app whose X-Forwarded-For can be believed */
  trustProxy: number;
}

const DEFAULT_ML_VERSION = "hazard-global";

function parseList(value: string | undefined, fallback: string[]): string[] {
  if (!value) return fallback;
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const demoModeRaw = (env.WEATHERGPT_DEMO_MODE || env.DEMO_MODE || "auto").toLowerCase();

  let demoMode: DemoMode = "auto";
  if (demoModeRaw === "on" || demoModeRaw === "true") demoMode = "on";
  else if (demoModeRaw === "off" || demoModeRaw === "false") demoMode = "off";

  // The free database of the host is deleted after 30 days, so a lasting one wins when it is set.
  const databaseUrl = env.DURABLE_DATABASE_URL || env.DATABASE_URL || undefined;
  const redisUrl = env.REDIS_URL || undefined;
  const geminiApiKey = env.GEMINI_API_KEY || undefined;
  const mlInferenceUrl = env.ML_INFERENCE_URL || undefined;

  const config: AppConfig = {
    nodeEnv: (env.NODE_ENV as NodeEnv) || "development",
    port: Number(env.PORT || 3000),
    demoMode,
    databaseUrl,
    redisUrl,
    geminiApiKey,
    geminiModel: env.GEMINI_MODEL || "gemini-3.8-flash",
    mlInferenceUrl,
    mlModelVersion: env.ML_MODEL_VERSION || DEFAULT_ML_VERSION,
    corsOrigins: parseList(env.CORS_ORIGINS, []),
    rateLimitWindowMs: Number(env.RATE_LIMIT_WINDOW_MS || 60_000),
    rateLimitMaxPerWindow: Number(env.RATE_LIMIT_MAX_REQUESTS || 180),
    cacheTtlSeconds: {
      current: Number(env.CACHE_TTL_CURRENT_S || 300),
      forecast: Number(env.CACHE_TTL_FORECAST_S || 900),
      aqi: Number(env.CACHE_TTL_AQI_S || 1800),
      geo: Number(env.CACHE_TTL_GEO_S || 86_400),
      alerts: Number(env.CACHE_TTL_ALERTS_S || 300),
    },
    requestTimeoutMs: Number(env.REQUEST_TIMEOUT_MS || 20_000),
    llmTimeoutMs: Number(env.LLM_TIMEOUT_MS || 30_000),
    logLevel: (env.LOG_LEVEL as AppConfig["logLevel"]) || "info",
    // ─── Phase 2: Open-source LLM providers ─────────────────────────────
    // The AI service reads the same variable and knows more names. Those are not for the older built-in gateway.
    llmProvider: (["huggingface", "ollama", "gemini"] as const).find((p) => p === (env.LLM_PROVIDER || "huggingface")) ?? "none",
    hfApiKey: env.HF_API_KEY || undefined,
    hfBaseUrl: env.HF_BASE_URL || undefined,
    hfModel: env.HF_MODEL || undefined,
    ollamaBaseUrl: env.OLLAMA_BASE_URL || undefined,
    ollamaModel: env.OLLAMA_MODEL || undefined,
    embeddingModel: env.EMBEDDING_MODEL || undefined,
    // ─── Official warning sources (Phase 1) ────────────────────────────
    ndmaSachetEnabled:
      (env.NDMA_SACHET_ENABLED || "true").toLowerCase() !== "false",
    ndmaSachetUrl: env.NDMA_SACHET_URL || undefined,
    imdEnabled: (env.IMD_ENABLED || "").toLowerCase() === "true",
    imdApiKey: env.IMD_API_KEY || undefined,
    imdDistrictIds: parseList(env.IMD_DISTRICT_IDS, []).map(Number).filter(Number.isInteger),
    openMeteoApiKey: env.OPEN_METEO_API_KEY || undefined,
    openAqApiKey: env.OPENAQ_API_KEY || undefined,
    gdacsEnabled: (env.GDACS_ENABLED || "true").toLowerCase() !== "false",
    capFeeds: parseList(env.CAP_FEEDS, []).flatMap((entry) => {
      const [label, url] = entry.split("|").map((x) => x.trim());
      return label && /^https:\/\//.test(url ?? "") ? [{ label, url }] : [];
    }),
    osrmUrl: env.OSRM_URL || undefined,
    mlApiKey: env.ML_API_KEY || undefined,
    vapidPublicKey: env.VAPID_PUBLIC_KEY || undefined,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY || undefined,
    vapidSubject: env.VAPID_SUBJECT || undefined,
    retentionDays: Number(env.RETENTION_DAYS || 90),
    trustProxy: Number(env.TRUST_PROXY || 0),
    // Render gives the address of a private service as host:port without a scheme.
    aiServiceUrl: env.AI_SERVICE_URL ? (/^https?:/.test(env.AI_SERVICE_URL) ? env.AI_SERVICE_URL : `http://${env.AI_SERVICE_URL}`) : undefined,
    aiServiceKey: env.AI_SERVICE_KEY || undefined,
    llmDailyRequests: Number(env.LLM_DAILY_REQUESTS || 90),
    llmSessionDailyQuestions: Number(env.LLM_SESSION_DAILY_QUESTIONS || 15),
    scheduleRepository: env.SCHEDULE_REPOSITORY || undefined,
    scheduleRef: env.SCHEDULE_REF || "refs/heads/master",
    scheduleKey: env.SCHEDULE_KEY || undefined,
    publicUrl: env.PUBLIC_API_URL || env.RENDER_EXTERNAL_URL || undefined,
    embeddedWorker: (env.EMBEDDED_WORKER || "true").toLowerCase() !== "false",
    idleJobs: (env.IDLE_JOBS || "true").toLowerCase() !== "false",
    previousDatabaseUrl: env.DURABLE_DATABASE_URL && env.DATABASE_URL !== env.DURABLE_DATABASE_URL ? env.DATABASE_URL || undefined : undefined,
  };

  return config;
}

/**
 * Startup validation. Returns warnings (non-fatal) and throws on critical
 * misconfiguration so we fail fast where it matters.
 */
export function validateConfig(cfg: AppConfig): string[] {
  const warnings: string[] = [];

  if (!cfg.aiServiceUrl && !cfg.hfApiKey && !cfg.geminiApiKey && cfg.llmProvider !== "ollama") {
    warnings.push("No language model is configured. The assistant answers from fixed templates with the same data.");
  }

  if (cfg.demoMode === "off" && !cfg.databaseUrl) {
    throw new Error("DEMO_MODE=off requires DATABASE_URL to be configured. Failing fast.");
  }

  if (cfg.demoMode === "off" && !cfg.redisUrl) {
    throw new Error("DEMO_MODE=off requires REDIS_URL to be configured. Failing fast.");
  }

  if (cfg.nodeEnv === "production") {
    if ((process.env.SESSION_SECRET ?? "").length < 32) {
      throw new Error("Production requires SESSION_SECRET with at least 32 characters.");
    }
    if (cfg.corsOrigins.length === 0) {
      warnings.push("CORS_ORIGINS is empty: only same-origin browser requests are accepted.");
    }
    if (!cfg.openMeteoApiKey) {
      warnings.push("OPEN_METEO_API_KEY is not set: the free Open-Meteo tier is for non-commercial use and limited to about 10,000 calls a day.");
    }
  }
  if (!!cfg.vapidPublicKey !== !!cfg.vapidPrivateKey) {
    warnings.push("Web push needs both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY; push notifications are off.");
  }

  if (cfg.port < 1 || cfg.port > 65535) {
    throw new Error(`Invalid PORT: ${cfg.port}`);
  }

  if (cfg.rateLimitMaxPerWindow < 1) {
    throw new Error("RATE_LIMIT_MAX_REQUESTS must be >= 1");
  }

  if (cfg.aiServiceUrl && !cfg.aiServiceKey) warnings.push("AI_SERVICE_URL is set without AI_SERVICE_KEY: the AI assistant is off.");
  return warnings;
}