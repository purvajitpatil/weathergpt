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

/** What belongs to people, parents before children. Warnings and weather are fetched again. */
const COPIED = ["conversations", "messages", "session_items", "agent_tasks", "agent_executions", "agent_approvals", "notification_events"];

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

  /**
   * Moves what people stored from the database used before into this one, once, and only while this one is empty.
   * The old database is only read. If it cannot be reached, the next start tries again.
   */
  async copyFrom(previousUrl: string): Promise<Record<string, number> | null> {
    if (!this.pool) return null;
    const mark = "copied-from-previous-database";
    if ((await this.pool.query("SELECT 1 FROM schema_migrations WHERE filename = $1", [mark])).rowCount) return null;
    const old = new Pool({ connectionString: previousUrl, max: 1, connectionTimeoutMillis: 8_000 });
    old.on("error", () => undefined);
    try {
      const copied = await this.transaction(async (c) => {
        const count: Record<string, number> = {};
        // A second server that starts at the same time waits here and then finds the mark.
        await c.query("LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE");
        if ((await c.query("SELECT 1 FROM schema_migrations WHERE filename = $1", [mark])).rowCount) return null;
        for (const table of COPIED) {
          if ((await c.query(`SELECT 1 FROM ${table} LIMIT 1`)).rowCount) continue;
          if (!(await old.query("SELECT to_regclass($1) AS t", [table])).rows[0].t) continue;
          const rows = (await old.query(`SELECT to_jsonb(x) AS r FROM ${table} x`)).rows as { r: unknown }[];
          for (let i = 0; i < rows.length; i += 500) {
            await c.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb) ON CONFLICT DO NOTHING`, [JSON.stringify(rows.slice(i, i + 500).map((x) => x.r))]);
          }
          count[table] = rows.length;
        }
        await c.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [mark]);
        return count;
      });
      if (copied) logger.info("Copied the previous database", copied);
      return copied;
    } catch (err) {
      logger.error("The previous database could not be copied; the next start tries again", { error: (err as Error).message });
      return null;
    } finally {
      await old.end().catch(() => undefined);
    }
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
