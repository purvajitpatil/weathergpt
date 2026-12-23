/**
 * WeatherGPT — Streaming Chat Pipeline.
 *
 * Emits typed Server-Sent Events (SSE):
 * - message.created
 * - message.delta
 * - message.completed (with grounded evidence, location, timezone, freshness)
 * - message.error
 */
import type { Response } from "express";
import { AIToolRouter, type EvidenceMetric } from "./aiToolRouter";
import { WeatherGPTEngine } from "../engine";
import { understand } from "../services/queryUnderstanding";
import { resolveTemporalQuery } from "../services/temporalService";
import { logger } from "../logger";

export interface StreamChatParams {
  query: string;
  locationHint?: string;
  language?: string;
  res: Response;
  engine: WeatherGPTEngine;
  toolRouter: AIToolRouter;
}

export async function handleStreamingChat(params: StreamChatParams): Promise<void> {
  const { query, locationHint, language: reqLang, res, engine, toolRouter } = params;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const messageId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const nowIso = new Date().toISOString();

  // Send message.created
  res.write(
    `event: message.created\ndata: ${JSON.stringify({
      id: messageId,
      role: "assistant",
      timestamp: nowIso,
    })}\n\n`
  );

  try {
    const understanding = understand(query);
    if (reqLang && /^(en|hi|mr|ta|te|bn|gu|kn)$/.test(reqLang)) {
      understanding.language = reqLang;
    }

    const location = await engine.resolveLocation(locationHint ?? understanding.locationHint, undefined);
    if (!location) {
      const errorMsg = "Could not resolve that location. Please specify a city name (e.g. Pune, Mumbai).";
      res.write(`event: message.delta\ndata: ${JSON.stringify({ delta: errorMsg })}\n\n`);
      res.write(
        `event: message.completed\ndata: ${JSON.stringify({
          id: messageId,
          answer: errorMsg,
          evidence: [],
          recommendations: [],
          followUpSuggestions: ["Weather in Pune", "Weather in Mumbai", "Air quality in Delhi"],
          timestamp: new Date().toISOString(),
        })}\n\n`
      );
      res.end();
      return;
    }

    const timezone = location.timezone || "UTC";
    const temporalWindow = resolveTemporalQuery(query, timezone);

    // Route to primary tool based on understanding
    let primaryTool = "get_current_weather";
    if (understanding.intent === "forecast" || temporalWindow.bucket === "tomorrow" || temporalWindow.bucket === "weekend") {
      primaryTool = "get_daily_forecast";
    } else if (understanding.intent === "precipitation") {
      primaryTool = "get_hourly_forecast";
    } else if (understanding.intent === "aqi") {
      primaryTool = "get_air_quality";
    } else if (understanding.intent === "warning") {
      primaryTool = "get_alerts";
    } else if (understanding.intent === "agriculture") {
      primaryTool = "get_agriculture_advisory";
    }

    // Execute tool
    const toolRes = await toolRouter.executeTool(primaryTool, {
      location: location.fullLabel,
      crop: understanding.cropHint,
    });

    const data = await engine.gatherData(location, understanding.intent);
    const evidenceCtx = engine.buildEvidence(data);
    const chatResult = await engine.chat(
      understanding,
      data,
      evidenceCtx.evidence,
      evidenceCtx.evidenceContext
    );

    const fullAnswer = chatResult.chat.answer;
    const words = fullAnswer.split(" ");

    // Stream out chunks with natural typing rhythm
    for (let i = 0; i < words.length; i++) {
      const chunk = (i === 0 ? "" : " ") + words[i];
      res.write(`event: message.delta\ndata: ${JSON.stringify({ delta: chunk })}\n\n`);
      // Yield to event loop
      await new Promise((r) => setTimeout(r, 20));
    }

    // Compile complete evidence list
    const combinedEvidence: EvidenceMetric[] = [
      ...toolRes.evidence,
      ...evidenceCtx.evidence.map((e) => ({
        source: e.sourceLabel,
        metric: Object.keys(e.data)[0] || "metric",
        value: Object.values(e.data)[0] as string | number,
        timestamp: e.retrievedAt,
      })),
    ];

    res.write(
      `event: message.completed\ndata: ${JSON.stringify({
        id: messageId,
        answer: fullAnswer,
        evidence: combinedEvidence.slice(0, 10),
        location: {
          name: location.name,
          state: location.state,
          country: location.country,
          latitude: location.latitude,
          longitude: location.longitude,
          timezone,
          temporal: location.temporal,
        },
        timezone,
        freshness: data.current?.provenance.retrievedAt || nowIso,
        recommendations: [chatResult.chat.recommendation].filter(Boolean),
        followUpSuggestions: chatResult.chat.followUpSuggestions,
        statistics: chatResult.chat.statistics,
        mode: data.mode,
        llmUsed: chatResult.llmUsed,
      })}\n\n`
    );

    res.end();
  } catch (err) {
    logger.error("Streaming chat failed", { error: (err as Error).message });
    res.write(
      `event: message.error\ndata: ${JSON.stringify({
        code: "chat_stream_error",
        message: (err as Error).message,
      })}\n\n`
    );
    res.end();
  }
}
