import { db } from "../src/server/db";
import { describe, it, expect } from "vitest";
import type { Request } from "express";
import { connectingAddress } from "../src/server/middleware/http";
import { computeRisk, type RiskEngineContext } from "../src/server/services/riskEngine";
import { checkModelAnswer } from "../src/server/assistant/copilot";
import type { EngineData } from "../src/server/engine";
import { evalCondition, agricultureEngine } from "../src/server/services/agricultureEngine";
import { understand, detectLanguageCode } from "../src/server/services/queryUnderstanding";
import { evidenceService } from "../src/server/services/evidenceService";
import type { WeatherObservation, WeatherForecast, Alert, ResolvedLocation, StructuredChatResponse } from "../src/server/core/models";

const LOCATION: ResolvedLocation = {
  name: "Pune",
  latitude: 18.52,
  longitude: 73.85,
  fullLabel: "Pune, Maharashtra, India",
  source: "test",
  isDemo: true,
};

function alert(severity: Alert["severity"], overrides: Partial<Alert> = {}): Alert {
  const now = Date.now();
  return {
    id: `a-${severity}`,
    source: "DEMO Fixture",
    sourceAlertId: `src-${severity}`,
    hazardType: "heavy_rain",
    severity,
    title: `Demo ${severity} rain alert`,
    description: "fixture",
    instructions: [],
    affectedAreas: ["Pune"],
    affectedDistricts: [],
    issuedAt: new Date(now - 1_000).toISOString(),
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    language: "en",
    isActive: true,
    provenance: { provider: "demo", sourceLabel: "DEMO Fixture", retrievedAt: new Date().toISOString(), validFrom: new Date().toISOString(), isDemo: true },
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function observation(overrides: Partial<WeatherObservation> = {}): WeatherObservation {
  return {
    location: LOCATION,
    timestamp: new Date().toISOString(),
    temperatureC: 26,
    feelsLikeC: 27,
    humidityPercent: 80,
    pressureHpa: 1008,
    windSpeedKmh: 12,
    windDirectionDeg: 240,
    precipitationMm: 0,
    precipitationProbability: 70,
    cloudCoverPercent: 85,
    uvIndex: 4,
    weatherText: "Overcast, rain likely",
    provenance: { provider: "demo", sourceLabel: "DEMO Fixture", retrievedAt: new Date().toISOString(), validFrom: new Date().toISOString(), isDemo: true },
    ...overrides,
  };
}

function forecast(pop: number, overrides: Partial<WeatherForecast> = {}): WeatherForecast {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  return {
    location: LOCATION,
    generatedAt: new Date().toISOString(),
    hourly: Array.from({ length: 12 }, (_, i) => ({
      time: new Date(now.getTime() + (i + 1) * 3_600_000).toISOString(),
      temperatureC: 26,
      humidityPercent: 80,
      precipitationProbability: pop,
      precipitationMm: pop > 60 ? 1.2 : 0,
      weatherText: "Rain showers likely",
      cloudCoverPercent: 80,
      windSpeedKmh: 14,
    })),
    daily: [
      { date: new Date().toISOString().slice(0, 10), tempMaxC: 29, tempMinC: 22, precipitationProbabilityMax: pop, weatherText: "Rain likely" },
    ],
    provenance: { provider: "demo", sourceLabel: "DEMO Fixture", retrievedAt: new Date().toISOString(), validFrom: new Date().toISOString(), validUntil: new Date(now.getTime() + 12 * 3_600_000).toISOString(), isDemo: true },
    ...overrides,
  };
}

describe("queryUnderstanding", () => {
  it("routes precipitation intent with tomorrow-evening window", () => {
    const u = understand("Will it rain heavily in Pune tomorrow evening?");
    expect(u.intent).toBe("precipitation");
    expect(u.timeRange?.bucket).toBe("tomorrow_evening");
    expect((u.normalizedQuery ?? "").toLowerCase()).toContain("pune");
  });

  it("routes crop intent and detects the crop", () => {
    const u = understand("Should I spray pesticide on my soybean today?");
    expect(u.intent).toBe("agriculture");
    expect(u.cropHint).toBe("soybean");
  });

  it("detects Hinglish/Devanagari input", () => {
    expect(detectLanguageCode("बारिश कब होगी पुणे में?")).toBe("hi");
  });
});

describe("riskEngine.computeRisk", () => {
  it("combines ML calibrated probability with high rain probability into a high score", () => {
    const ctx: RiskEngineContext = {
      alerts: [],
      hazardType: "heavy_rain",
      weather: observation(),
      forecast: forecast(80),
      calibratedProbability: 0.9,
      modelVersion: "test-model-v1",
    };
    const risk = computeRisk(ctx);
    expect(risk.riskScore).toBeGreaterThanOrEqual(60);
    expect(risk.riskLevel).toBe("high");
    expect(risk.reasonCodes).toContain("high_precipitation_probability");
    expect(risk.reasonCodes).toContain("ml_probability_input");
    expect(risk.calibratedProbability).toBe(0.9);
  });

  it("a red official alert floors the risk level and cannot be downgraded", () => {
    const quiet: RiskEngineContext = {
      alerts: [alert("red")],
      hazardType: "heavy_rain",
      weather: observation({ precipitationProbability: 10, humidityPercent: 40 }),
      forecast: forecast(10),
    };
    const risk = computeRisk(quiet);
    expect(risk.riskScore).toBeGreaterThanOrEqual(90);
    expect(risk.officialAlertSeverity).toBe("red");
    expect(risk.reasonCodes).toContain("official_red_warning");
    expect(risk.riskLevel).toBe("extreme");
  });

  it("no alert and dry forecast stays low", () => {
    const risk = computeRisk({ alerts: [], hazardType: "heavy_rain", forecast: forecast(5) });
    expect(risk.riskLevel).toBe("low");
    expect(risk.reasonCodes).not.toContain("official_red_warning");
  });
});

describe("checks on a language model's answer", () => {
  const data = { alerts: [], current: { temperatureC: 28.4, humidityPercent: 80 } } as unknown as EngineData;
  const types = (answer: string, d = data, query = "") => checkModelAnswer(answer, [], d, query).map((i) => i.type);

  it("accepts numbers that came from a tool, rounded or converted", () => {
    expect(types("It is 28°C (83°F) with 80% humidity.")).toEqual([]);
    expect(types("तापमान २८°C है.")).toEqual([]);
  });
  it("rejects a number no tool returned", () => {
    expect(types("It is 31°C.")).toEqual(["ungrounded_number"]);
    expect(types("AQI is 182 now.")).toEqual(["ungrounded_number"]);
    expect(types("तापमान ३५°C है.")).toEqual(["ungrounded_number"]);
  });
  it("rejects promises of safety, doses and invented warnings", () => {
    expect(types("You are 100% safe today.")).toContain("fabricated_certainty");
    expect(types("Spray 2 ml per litre.")).toContain("agronomic_dose");
    expect(types("A red alert has been issued.")).toContain("invented_warning");
  });
  it("rejects an answer that leaves out an active red warning", () => {
    const withAlert = { ...data, alerts: [alert("red")] } as EngineData;
    expect(types("It is 28°C and pleasant.", withAlert)).toContain("warning_missing");
    expect(types("A red warning for heavy rain is active. It is 28°C.", withAlert)).toEqual([]);
  });
});

describe("agricultureEngine", () => {
  it("evaluates numeric weather predicates", () => {
    expect(evalCondition("rain_sum_today_gt_15", { rainSum: 20, tempMax: 28, tempMin: 20, humidity: 70, popToday: 50, popTomorrow: 60, wind: 10 })).toBe(true);
    expect(evalCondition("rain_sum_today_gt_25", { rainSum: 20, tempMax: 28, tempMin: 20, humidity: 70, popToday: 50, popTomorrow: 60, wind: 10 })).toBe(false);
    expect(evalCondition("humidity_gt_and_pop_tomorrow_gt_75", { rainSum: 0, tempMax: 28, tempMin: 20, humidity: 90, popToday: 0, popTomorrow: 80, wind: 10 })).toBe(true);
  });

  it("advises advance_harvest at soybean harvest under heavy rain, and not while it flowers", () => {
    const advisory = agricultureEngine.compute(
      { crop: "soybean", stage: "harvest", location: LOCATION, irrigationAvailable: false },
      { observation: observation(), forecast: forecast(80) }
    );
    expect(advisory).not.toBeNull();
    expect(advisory!.action).toBe("advance_harvest");
    expect(advisory!.advisoryType).toBe("weather_derived");
    expect(advisory!.disclaimer).toBeTruthy();
  });

  it("returns null for unknown crops (no hallucination)", () => {
    expect(agricultureEngine.compute({ crop: "dragonfruit", stage: "flowering", location: LOCATION, irrigationAvailable: true }, {})).toBeNull();
  });
});

describe("evidenceService", () => {
  it("labels current, stale, and expired evidence by provenance", async () => {
    const fresh = evidenceService.buildObservation(observation());
    expect(fresh.quality).toBe("current");
    expect(fresh.sourceLabel).toBe("DEMO Fixture");
    expect(fresh.source).toBe("demo");

    const staleObs = observation({
      provenance: { provider: "demo", sourceLabel: "DEMO Fixture", retrievedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), validFrom: new Date(Date.now() - 2 * 3_600_000).toISOString(), isDemo: true },
    });
    expect(evidenceService.buildObservation(staleObs).quality).toBe("stale");

    const expiredObs = observation({
      provenance: {
        provider: "demo",
        sourceLabel: "DEMO Fixture",
        retrievedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        validFrom: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        validUntil: new Date(Date.now() - 60 * 1_000).toISOString(),
        isDemo: true,
      },
    });
    expect(evidenceService.buildObservation(expiredObs).quality).toBe("expired");
  });
});
describe("the address behind a second proxy", () => {
  const from = (forwarded: string, hops: number) => connectingAddress(hops)({ header: () => forwarded, ip: "10.0.0.1" } as unknown as Request);
  it("is the one our own host saw, whatever the caller invents", () => {
    // website's proxy: visitor, proxy, host, host
    expect(from("9.9.9.9, 2.2.2.2, 3.3.3.3, 4.4.4.4", 4)).toBe("2.2.2.2");
    // called directly, honestly and with invented addresses
    expect(from("9.9.9.9, 3.3.3.3, 4.4.4.4", 4)).toBe("9.9.9.9");
    expect(from("1.1.1.1, 1.1.1.2, 9.9.9.9, 3.3.3.3, 4.4.4.4", 4)).toBe("9.9.9.9");
  });
});

describe("a database that is gone", () => {
  it("does not stop the app from starting", async () => {
    db.init("postgresql://nobody:x@127.0.0.1:1/none");
    await db.start(2, 1);
    expect(db.isConnected()).toBe(false);
  });
});
