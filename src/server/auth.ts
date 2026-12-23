/**
 * WeatherGPT — Authentication helpers (re-exports from SupabaseService).
 *
 * The primary auth implementation lives in ./supabase.ts (SupabaseService).
 * This module provides standalone middleware factory functions for convenience.
 *
 * Usage in routes:
 *   import { requireAuth, optionalAuth } from "./auth";
 *   router.get("/protected", requireAuth(supabaseService), handler);
 */

import type { Request, Response, NextFunction } from "express";
import type { SupabaseService, AuthenticatedRequest } from "./supabase";
import { logger } from "./logger";

// ─── Middleware Factories ─────────────────────────────────────────────────────

/**
 * Requires a valid Supabase JWT. Returns 401 if not authenticated.
 * Wraps SupabaseService.requireAuth for use as a standalone middleware.
 */
export function requireAuth(supabase: SupabaseService) {
  return (req: Request, res: Response, next: NextFunction) =>
    supabase.requireAuth(req as AuthenticatedRequest, res, next);
}

/**
 * Optionally extracts user from JWT if present.
 * Never blocks the request — anonymous access is allowed.
 */
export function optionalAuth(supabase: SupabaseService) {
  return (req: Request, res: Response, next: NextFunction) =>
    supabase.optionalAuth(req as AuthenticatedRequest, res, next);
}

/**
 * Requires a valid service-role key in X-Service-Key header.
 * Used for internal admin/ops endpoints.
 */
export function requireServiceRole() {
  return (req: Request, res: Response, next: NextFunction) => {
    const secret = req.headers["x-service-key"];
    const expected = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SERVICE_KEY;

    if (!expected || secret !== expected) {
      res.status(403).json({
        error: {
          code: "forbidden",
          message: "Service role access required.",
        },
      });
      return;
    }
    next();
  };
}

/**
 * Rate limit differentiator: authenticated users get higher limits.
 * Returns the effective rate-limit key (ip or user-id based).
 */
export function resolveRateLimitKey(req: Request): string {
  const authed = req as AuthenticatedRequest;
  if (authed.user?.id) {
    return `user:${authed.user.id}`;
  }
  const ip = req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim() || req.ip || "unknown";
  return `ip:${ip}`;
}

export type { AuthenticatedRequest };
