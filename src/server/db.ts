/**
 * WeatherGPT — PostgreSQL persistence layer.
 *
 * Connects if DATABASE_URL is configured; otherwise the app degrades to
 * stateless operation (documented in /health and /ready). Fail fast in
 * production (DEMO_MODE=off) via validateConfig().
 */
import { Pool, PoolClient, type QueryResult } from "pg";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { logger } from "./logger";

const MIGRATIONS_DIR = join(process.cwd(), "db", "migrations");

class Database {
  private pool: Pool | null = null;

  init(connectionString?: string): void {
    if (!connectionString) {
      logger.info("No DATABASE_URL configured — running stateless (no persistence)");
      return;
    }
    this.pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 4_000,
    });
    this.pool.on("error", (err) => {
      logger.error("PostgreSQL pool error", { error: err.message });
    });
    logger.info("PostgreSQL pool configured");
  }

  async close(): Promise<void> {
    await this.pool?.end();
    this.pool = null;
  }

  /** Runs `fn` in at most one process at a time. Without a database there is only this process. */
  async exclusive(lockId: number, fn: () => Promise<void>): Promise<boolean> {
    if (!this.pool) {
      await fn();
      return true;
    }
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query<{ got: boolean }>("SELECT pg_try_advisory_lock($1) AS got", [lockId]);
      if (!rows[0].got) return false;
      try {
        await fn();
      } finally {
        await client.query("SELECT pg_advisory_unlock($1)", [lockId]);
      }
      return true;
    } finally {
      client.release();
    }
  }

  isConnected(): boolean {
    return this.pool !== null;
  }

  async query<T extends QueryResult = QueryResult>(text: string, params?: unknown[]): Promise<T> {
    if (!this.pool) throw new Error("Database unavailable: DATABASE_URL not configured");
    return this.pool.query<T>(text, params) as Promise<T>;
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    if (!this.pool) return { ok: false, detail: "not_configured" };
    try {
      const res = await this.pool.query("SELECT 1 AS ok");
      return { ok: (res.rows[0] as { ok: number }).ok === 1, detail: "ok" };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }

  /** Run a callback inside a transaction. */
  async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) throw new Error("Database unavailable: DATABASE_URL not configured");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Brings the schema up to date. A database that cannot be reached must not take the weather down with it: after a few
   * tries the app starts without one and says that nothing is kept. A migration that fails still stops the start.
   */
  async start(tries = 4, waitMs = 5_000): Promise<void> {
    for (let left = tries; this.pool && !(await this.health()).ok; ) {
      if (--left > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      logger.error("Database unreachable: starting without it, nothing will be kept", { error: (await this.health()).detail });
      await this.close();
    }
    await this.runMigrations();
  }

  async runMigrations(): Promise<string[]> {
    if (!this.pool) return [];
    const applied: string[] = [];
    try {
      const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
      await this.pool.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
          filename TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ DEFAULT NOW()
        )`
      );
      for (const file of files) {
        const { rowCount } = await this.pool.query<{ filename: string }>(
          `SELECT filename FROM schema_migrations WHERE filename = $1`,
          [file]
        );
        if ((rowCount ?? 0) > 0) continue;
        const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
        const client: PoolClient = await this.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
          await client.query("COMMIT");
          applied.push(file);
          logger.info("Applied migration", { migration: file });
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        } finally {
          client.release();
        }
      }
    } catch (err) {
      // Running on a half-built schema hides errors until someone's data is lost.
      logger.error("Migration failed", { error: (err as Error).message });
      throw err;
    }
    return applied;
  }
}

export const db = new Database();
