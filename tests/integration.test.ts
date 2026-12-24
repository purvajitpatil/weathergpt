import { beforeAll, describe, it, expect } from "vitest";
import { loadConfig } from "../src/server/config";
import { createProviderRegistry, getRegistry } from "../src/server/providers";
import { CacheService } from "../src/server/cache";
import { LocationService } from "../src/server/services/locationService";
import { AlertService } from "../src/server/services/alertsService";
import { WeatherGPTEngine } from "../src/server/engine";
import { understand } from "../src/server/services/queryUnderstanding";

/**
 * End-to-end engine pipeline tests (DEMO fixture mode, determinism guaranteed).
 *
 * Verifies the honest, evidence-grounded decision path used in production:
 *   query → resolve location → gather data (routed) → risk → evidence
 *   → deterministic chat answer (no LLM) with demo labeling.
 */

let engine: WeatherGPTEngine;

beforeAll(async () => {
  const cfg = loadConfig({ DEMO_MODE: "on" });
  await createProviderRegistry(cfg);

  const cache = new CacheService();
  const alerts = new AlertService();
  alerts.registerSource(getRegistry().demo!.alertSource);
  await alerts.ingest();

  engine = new WeatherGPTEngine(
    { cache, alerts, llm: null, config: { modelVersion: "rule-engine" } },
    new LocationService(cache)
  );
});

describe("Engine pipeline (demo mode)", () => {
  it("resolves Pune to a usable location", async () => {
    const loc = await engine.resolveLocation("Pune");
    expect(loc).not.toBeNull();
    expect(loc!.name.toLowerCase()).toContain("pune");
  });

  it("answers a greeting deterministically even when no weather data is available", async () => {
    const loc = (await engine.resolveLocation("Pune"))!;
    const full = await engine.gatherData(loc, "forecast");
    const dataNoWeather = { ...full, current: undefined, forecast: undefined, aqi: undefined, alerts: [] };
    const u = understand("hii");
    expect(u.intent).toBe("greeting");
    const out = await engine.chat(u, dataNoWeather, [], {
      mode: full.mode,
      sources: [],
      alerts: [],
    } as never);

    expect(out.llmUsed).toBe(false);
    expect(out.validationIssues).toEqual([]);
    expect(out.chat.answer).toMatch(/^Hello!/);
    expect(out.chat.answer).toContain("Pune");
  });

  it("answers a heavy-rain question deterministically with evidence and no LLM", async () => {
    const u = understand("Will it rain heavily in Pune tomorrow evening?");
    const loc = (await engine.resolveLocation("Pune"))!;
    const data = await engine.gatherData(loc, u.intent);
    const { evidence, evidenceContext } = engine.buildEvidence(data);
    const out = await engine.chat(u, data, evidence, evidenceContext);

    expect(data.mode).toBe("demo");
    expect(evidence.length).toBeGreaterThan(0);
    // Every piece of evidence must be traced to a demo/local source, never IMD.
    expect(evidence.every((e) => !e.sourceLabel.toLowerCase().includes("imd"))).toBe(true);
    expect(evidenceContext.mode).toBe("demo");
    expect(evidenceContext.sources.length).toBeGreaterThan(0);

    expect(out.llmUsed).toBe(false);
    expect(out.validationIssues).toEqual([]);
    expect(out.chat.answer).toMatch(/rain/i);
    // Demo fixture sources must never be presented as official.
    expect(out.chat.answer).not.toMatch(/IMD|India Meteorological Department/i);
    expect(out.chat.severity).toBe("red");
  });

  it("surfaces a live-mode mislabel as invalid via the safety validator", async () => {
    const { SafetyValidator } = await import("../src/server/safety/safetyValidator");
    const validator = new SafetyValidator({ requireAlertEvidence: true });
    const resp = {
      answer: "IMD has issued a red warning for Pune.",
      language: "en",
      severity: "red",
      claims: ["IMD issued a red warning."],
      evidenceIds: ["ev-x"],
      recommendations: [],
    };
    const v = validator.validate(resp, { mode: "demo", alerts: [], sources: ["Open-Meteo (demo fixture)"] }, { mode: "demo" });
    expect(v.issues.some((i) => i.type === "demo_mislabel")).toBe(true);
    expect(v.isValid).toBe(false);
  });

  it("reports a coherent agriculture advisory end-to-end", async () => {
    const loc = (await engine.resolveLocation("Pune"))!;
    const u = understand("Should I spray pesticides on my soybean today?");
    const data = await engine.gatherData(loc, u.intent);
    const { evidenceContext } = engine.buildEvidence(data);
    const { agricultureEngine } = await import("../src/server/services/agricultureEngine");

    const advisory = agricultureEngine.compute(
      { crop: "soybean", stage: "flowering", location: loc, irrigationAvailable: false },
      { observation: data.current, forecast: data.forecast }
    );
    expect(advisory).not.toBeNull();
    expect(advisory!.advisoryType).toBe("weather_derived");
    expect(advisory!.disclaimer).toBeTruthy();
    expect(evidenceContext.mode).toBe("demo");
  });
});

describe("HTTP API v1 endpoints (demo mode)", () => {
  it("handles reverse-geocode, air-quality, history-honesty, system status, and feedback", async () => {
    const express = (await import("express")).default;
    const http = await import("http");
    const { createApi } = await import("../src/server/api");

    const cfg = loadConfig({ DEMO_MODE: "on" });
    const cache = new CacheService();
    const alerts = new AlertService();
    alerts.registerSource(getRegistry().demo!.alertSource);
    await alerts.ingest();

    const { router } = createApi({ cfg, engine, alerts, cache, llm: null });
    const app = express();
    app.use(express.json());
    app.use("/api/v1", router);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}/api/v1`;

    try {
      // 1. reverse-geocode near Pune
      const rgRes = await fetch(`${base}/locations/reverse-geocode?lat=18.52&lon=73.85`);
      expect(rgRes.status).toBe(200);
      const rgJson = await rgRes.json();
      expect(rgJson.data.name).toBe("Pune");

      // 2. reverse-geocode remote ocean -> 404
      const rgMiss = await fetch(`${base}/locations/reverse-geocode?lat=0&lon=0`);
      expect(rgMiss.status).toBe(404);

      // 3. air-quality
      const aqiRes = await fetch(`${base}/weather/air-quality?location=Pune`);
      expect(aqiRes.status).toBe(200);
      const aqiJson = await aqiRes.json();
      expect(aqiJson.data.dataStatus).toBe("DEMO");

      // 4. history in demo mode -> 503 (never fabricated)
      const histRes = await fetch(`${base}/weather/history?location=Pune&range=7d`);
      expect(histRes.status).toBe(503);
      const histJson = await histRes.json();
      expect(histJson.data.dataStatus).toBe("UNAVAILABLE");

      // 5. system/status -> sanitized
      const statusRes = await fetch(`${base}/system/status`);
      expect(statusRes.status).toBe(200);
      const statusJson = await statusRes.json();
      expect(statusJson.data.status).toBe("ok");
      expect(statusJson.data.mode).toBe("demo");

      // 6. assistant/feedback -> 201
      const fbRes = await fetch(`${base}/assistant/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId: "msg-1", rating: "up", comment: "Accurate" }),
      });
      expect(fbRes.status).toBe(201);
      const fbJson = await fbRes.json();
      expect(fbJson.data.recorded).toBe(true);

      // 7. auth/session -> 201 + token
      const sessRes = await fetch(`${base}/auth/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "test-session-1" }),
      });
      expect(sessRes.status).toBe(201);
      const sessJson = await sessRes.json();
      expect(sessJson.data.token).toBeTruthy();

      // 8. POST /chat persists conversation & GET /assistant/conversations retrieves it
      const chatRes = await fetch(`${base}/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessJson.data.token}`,
        },
        body: JSON.stringify({ query: "Will it rain in Pune tomorrow?" }),
      });
      expect(chatRes.status).toBe(200);
      const chatJson = await chatRes.json();
      expect(chatJson.data.conversationId).toBeTruthy();
      expect(chatJson.data.messageId).toBeTruthy();

      const listRes = await fetch(`${base}/assistant/conversations`, {
        headers: { Authorization: `Bearer ${sessJson.data.token}` },
      });
      expect(listRes.status).toBe(200);
      const listJson = await listRes.json();
      expect(listJson.data.conversations.length).toBeGreaterThanOrEqual(1);

      const convRes = await fetch(`${base}/assistant/conversations/${chatJson.data.conversationId}`);
      expect(convRes.status).toBe(200);
      const convJson = await convRes.json();
      expect(convJson.data.messages.length).toBe(2);

      // 9. risk/analyze -> returns all 5 separate hazard assessments
      const riskRes = await fetch(`${base}/risk/analyze?location=Pune`);
      expect(riskRes.status).toBe(200);
      const riskJson = await riskRes.json();
      expect(riskJson.data.hazards.heavyRainfall.level).toMatch(/^(LOW|MODERATE|HIGH|VERY_HIGH)$/);
      expect(riskJson.data.hazards.outdoorActivity).toBeDefined();
      expect(riskJson.data.hazards.windOperational).toBeDefined();
      expect(riskJson.data.hazards.agriculturalImpact).toBeDefined();
      expect(riskJson.data.hazards.travelDisruption).toBeDefined();

      // 10. admin/overview RBAC: 401 unauthenticated, 403 user token, 200 admin key
      const adminNoAuth = await fetch(`${base}/admin/overview`);
      expect(adminNoAuth.status).toBe(401);

      const adminUserAuth = await fetch(`${base}/admin/overview`, {
        headers: { Authorization: `Bearer ${sessJson.data.token}` },
      });
      expect(adminUserAuth.status).toBe(403);

      process.env.ADMIN_API_KEY = "test-admin-secret";
      try {
        const adminOk = await fetch(`${base}/admin/overview`, {
          headers: { "X-API-Key": "test-admin-secret" },
        });
        expect(adminOk.status).toBe(200);
      } finally {
        delete process.env.ADMIN_API_KEY;
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});