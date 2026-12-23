/**
 * WeatherGPT — Supabase Server Service.
 *
 * Provides:
 * - Admin client (service-role key) for backend ingestion & broadcasting
 * - Auth middleware for validating user JWTs and securing RLS-backed endpoints
 * - Typed Realtime event broadcasting across channels:
 *     user:{userId}, location:{locationId}, organization:{orgId}, system
 */
import { createClient, SupabaseClient, User } from "@supabase/supabase-js";
import type { Request, Response, NextFunction } from "express";
import type { AppConfig } from "./config";
import { logger } from "./logger";

export type AuthenticatedRequest = Request & {
  user?: User;
  token?: string;
};

export type RealtimeEventType =
  | "weather.updated"
  | "forecast.updated"
  | "air_quality.updated"
  | "marine.updated"
  | "risk.created"
  | "risk.updated"
  | "risk.resolved"
  | "alert.created"
  | "alert.updated"
  | "alert.expired"
  | "notification.created"
  | "notification.read"
  | "chat.message.created"
  | "chat.message.delta"
  | "chat.message.completed"
  | "chat.message.error"
  | "location.updated"
  | "provider.online"
  | "provider.degraded"
  | "provider.offline"
  | "system.healthy"
  | "system.degraded"
  | "presence.updated";

export interface RealtimeEnvelope<T = unknown> {
  type: RealtimeEventType;
  payload: T;
  timestamp: string;
  source: string;
  version: string;
}

export class SupabaseService {
  private client: SupabaseClient | null = null;
  private isAvailable = false;

  constructor(cfg: AppConfig) {
    if (cfg.supabaseUrl && (cfg.supabaseServiceRoleKey || cfg.supabaseAnonKey)) {
      try {
        const key = cfg.supabaseServiceRoleKey || cfg.supabaseAnonKey!;
        this.client = createClient(cfg.supabaseUrl, key, {
          auth: {
            persistSession: false,
            autoRefreshToken: false,
          },
        });
        this.isAvailable = true;
        logger.info("Supabase server client initialized", {
          url: cfg.supabaseUrl,
          hasServiceRole: Boolean(cfg.supabaseServiceRoleKey),
        });
      } catch (err) {
        logger.warn("Failed to initialize Supabase client", { error: (err as Error).message });
      }
    } else {
      logger.info("Supabase not configured — running with local DB/stateless mode");
    }
  }

  getClient(): SupabaseClient | null {
    return this.client;
  }

  getStatus(): { configured: boolean; hasServiceKey: boolean } {
    return {
      configured: this.isAvailable,
      hasServiceKey: Boolean(this.client),
    };
  }

  /**
   * Express middleware to verify Supabase JWT on protected routes.
   */
  requireAuth = async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.header("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({
        error: { code: "unauthorized", message: "Missing or malformed Authorization header." },
      });
      return;
    }

    const token = authHeader.substring(7).trim();
    if (!this.client) {
      if (process.env.ALLOW_DEV_AUTH === "true") {
        req.user = {
          id: "00000000-0000-0000-0000-000000000001",
          email: "developer@weathergpt.local",
          app_metadata: {},
          user_metadata: { name: "Developer" },
          aud: "authenticated",
          created_at: new Date().toISOString(),
        } as User;
        req.token = token;
        return next();
      }

      res.status(503).json({
        error: { code: "auth_service_unavailable", message: "Supabase Auth is not configured on this server." },
      });
      return;
    }

    try {
      const { data: { user }, error } = await this.client.auth.getUser(token);
      if (error || !user) {
        res.status(401).json({
          error: { code: "invalid_token", message: error?.message || "Invalid or expired token." },
        });
        return;
      }
      req.user = user;
      req.token = token;
      next();
    } catch (err) {
      res.status(401).json({
        error: { code: "auth_verification_failed", message: (err as Error).message },
      });
    }
  };

  /**
   * Express middleware to optionally extract user from JWT if provided.
   */
  optionalAuth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.header("authorization");
    if (!authHeader?.startsWith("Bearer ") || !this.client) {
      return next();
    }

    const token = authHeader.substring(7).trim();
    try {
      const { data: { user } } = await this.client.auth.getUser(token);
      if (user) {
        req.user = user;
        req.token = token;
      }
    } catch {
      // Ignore errors for optional auth
    }
    next();
  };

  /**
   * Broadcast an event to a Supabase Realtime channel.
   * Channels: user:{userId}, location:{locationId}, organization:{orgId}, system
   */
  async broadcastEvent<T>(
    channelName: string,
    event: RealtimeEventType,
    payload: T
  ): Promise<boolean> {
    if (!this.client) return false;

    const envelope: RealtimeEnvelope<T> = {
      type: event,
      payload,
      timestamp: new Date().toISOString(),
      source: "weathergpt-engine",
      version: "3.0.0",
    };

    try {
      const channel = this.client.channel(channelName);
      await channel.send({
        type: "broadcast",
        event,
        payload: envelope,
      });
      return true;
    } catch (err) {
      logger.warn("Failed to broadcast realtime event", {
        channel: channelName,
        event,
        error: (err as Error).message,
      });
      return false;
    }
  }
}
