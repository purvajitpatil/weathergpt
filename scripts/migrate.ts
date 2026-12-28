/** Applies database migrations and exits. Run it before starting a new release. */
import dotenv from "dotenv";
import { loadConfig } from "../src/server/config";
import { db } from "../src/server/db";

dotenv.config();

async function main() {
  const { databaseUrl } = loadConfig();
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  db.init(databaseUrl);
  const applied = await db.runMigrations();
  console.log(applied.length ? `Applied: ${applied.join(", ")}` : "The database is up to date.");
  await db.close();
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
