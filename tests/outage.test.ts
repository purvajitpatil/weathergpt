import { describe, it, expect } from "vitest";
import express from "express";
import http from "node:http";
import { loadConfig } from "../src/server/config";
import { createProviderRegistry, getRegistry } from "../src/server/providers";
import { CacheService } from "../src/server/cache";
import { LocationService } from "../src/server/services/locationService";
import { AlertService } from "../src/server/services/alertsService";
import { WeatherGPTEngine } from "../src/server/engine";
import { createApi } from "../src/server/api";
import { OpenMeteoProvider } from "../src/server/providers/openMeteo";
import { computeMultiHazardRisk } from "../src/server/services/riskEngine";
import type { LLMGateway } from "../src/server/gateway/llmGateway";

describe("Phase 6 — Critical Outage & Data-Integrity Scenarios", () => {
  it("OpenMeteoProvider throws honest ProviderError on HTTP 500 or malformed JSON (no fake 0°C)", async () => {
    const failingProvider = new OpenMeteoProvider({
      fetchImpl: async () => new Response("Internal Server Error", { status: 500 }),
    });
    const loc = { name: "Pune", latitude: 18.52, longitude: 73.85, fullLabel: "Pune, India", source: "test", isDemo: false };
    await expect(failingProvider.getCurrent(loc, { timeoutMs: 2000 })).rejects.toThrow(/500|failed/i);

    const malformedProvider = new OpenMeteoProvider({
      fetchImpl: async () => new Response("{bad-json", { status: 200 }),
    });
    await expect(malformedProvider.getCurrent(loc, { timeoutMs: 2000 })).rejects.toThrow();
  });

  it("computeMultiHazardRisk records missingInputs when partial variables are absent instead of fabricating 0", () => {
    const loc = { name: "Pune", latitude: 18.52, longitude: 73.85, fullLabel: "Pune, India", source: "test", isDemo: false };
    const result = computeMultiHazardRisk({
      weather: {
        location: loc,
        timestamp: new Date().toISOString(),
        provenance: { provider: "open-meteo", sourceLabel: "Open-Meteo", retrievedAt: new Date().toISOString(), validFrom: new Date().toISOString(), isDemo: false },
        // temperatureC, humidityPercent, visibilityKm intentionally omitted
      },
      alerts: [],
      hazardType: "heavy_rain",
    });

    expect(result.outdoorActivity.missingInputs).toContain("temperature_c");
    expect(result.agriculturalImpact.missingInputs).toContain("temperature_c");
    expect(result.agriculturalImpact.missingInputs).toContain("humidity_percent");
    expect(result.travelDisruption.missingInputs).toContain("visibility_km");
  });

  it("handles unsupported location, unconfigured warnings, LLM failure fallback, and Prometheus metrics", async () => {
    const cfg = loadConfig({ DEMO_MODE: "on" });
    await createProviderRegistry(cfg);
    const cache = new CacheService();
    const alerts = new AlertService(); // No official warning source registered!
    const engine = new WeatherGPTEngine(
      { cache, alerts, llm: null, config: { modelVersion: "rule-engine" } },
      new LocationService(cache)
    );

    const failingLlm = {
      isAvailable: () => true,
      generate: async () => {
        throw new Error("Simulated LLM invalid JSON / outage");
      },
    } as unknown as LLMGateway;

    const { router } = createApi({ cfg, engine, alerts, cache, llm: failingLlm });
    const app = express();
    app.use(express.json());
    app.use("/api/v1", router);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}/api/v1`;

    try {
      // 1. Unsupported location -> never silently falls back to another city
      const badLocRes = await fetch(`${base}/weather/current?location=XyzNonExistentCity99999`);
      expect(badLocRes.status).toBe(400);

      // 2. Unconfigured official warnings -> officialWarningsConfigured is false
      const alertsRes = await fetch(`${base}/alerts`);
      expect(alertsRes.status).toBe(200);
      const alertsJson = await alertsRes.json();
      expect(alertsJson.data.officialWarningsConfigured).toBe(false);

      // 3. LLM failure -> deterministic grounded fallback succeeds
      const chatRes = await fetch(`${base}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "Will it rain in Pune tomorrow?" }),
      });
      expect(chatRes.status).toBe(200);
      const chatJson = await chatRes.json();
      expect(chatJson.data.llmUsed).toBe(false);
      expect(chatJson.data.chat.answer).toBeTruthy();

      // 4. Prometheus metrics endpoint
      const promRes = await fetch(`${base}/metrics/prometheus`);
      expect(promRes.status).toBe(200);
      const promText = await promRes.text();
      expect(promText).toContain("weathergpt_http_requests_total");
      expect(promText).toContain("weathergpt_http_latency_ms");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
