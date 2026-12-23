/**
 * WeatherGPT — BullMQ shared queue.
 *
 * Single Queue instance used by both:
 *   - server.ts (producer): enqueues weather/alert ingestion jobs
 *   - scripts/worker.ts (consumer): runs the Worker that processes jobs
 *
 * Redis connection is shared via a single ioredis client (BullMQ v6 requires
 * an existing IORedis instance passed via `connection`).
 */
import { Queue, Worker, type Job } from "bullmq";
import Redis from "ioredis";
import { logger } from "../logger";

export interface IngestionJobData {
  location: {
    name: string;
    district?: string;
    state?: string;
    country?: string;
    countryCode?: string;
    latitude: number;
    longitude: number;
    timezone?: string;
    fullLabel: string;
    source: string;
    isDemo: boolean;
  };
  /** job type: "weather" | "forecast" | "aqi" | "risk" | "persist-weather" | "persist-aqi" */
  jobType: string;
  /** fetched payload to persist (set for persist-* jobs) */
  payload?: {
    tempC?: number;
    humidity?: number;
    windKmh?: number;
    aqi?: number;
    pm25?: number;
    pm10?: number;
    source: string;
    retrievedAt: string;
    validUntil?: string;
  };
}

export const QUEUE_NAME = "weather-ingestion";

let redis: Redis | null = null;
let queue: Queue<IngestionJobData> | null = null;
let worker: Worker<IngestionJobData> | null = null;

export function getRedis(): Redis {
  if (!redis) {
    const url = process.env.REDIS_URL;
    if (!url) {
      throw new Error("REDIS_URL is required for BullMQ");
    }
    redis = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 3_000,
    });
    redis.on("error", (err) => {
      logger.warn("bullmq redis error", { error: err.message });
    });
    redis.connect().catch((err) => {
      logger.warn("bullmq redis connect failed", { error: err.message });
    });
  }
  return redis;
}

export function getQueue(): Queue {
  if (!queue) {
    queue = new Queue<IngestionJobData>(QUEUE_NAME, {
      connection: getRedis(),
      defaultJobOptions: {
        removeOnComplete: 100,
        removeOnFail: 50,
        attempts: 3,
        backoff: { type: "exponential", delay: 1000 },
      },
    });
  }
  return queue;
}

/**
 * Start the BullMQ Worker (consumer). Call once in the worker process only.
 * `processJob` is the per-job handler injected by scripts/worker.ts.
 */
export function startWorker(processJob: (job: Job<IngestionJobData>) => Promise<void>): void {
  if (worker) return;
  worker = new Worker<IngestionJobData>(
    QUEUE_NAME,
    async (job) => {
      await processJob(job);
    },
    { connection: getRedis() }
  );

  worker.on("completed", (job) => {
    logger.info("bullmq job completed", { jobId: job.id, queue: QUEUE_NAME });
  });

  worker.on("failed", (job, err) => {
    logger.error("bullmq job failed", {
      jobId: job?.id,
      queue: QUEUE_NAME,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  worker.on("error", (err) => {
    logger.error("bullmq worker error", {
      error: err instanceof Error ? err.message : String(err),
    });
  });

  logger.info("BullMQ worker started", { queue: QUEUE_NAME });
}

export async function closeQueue(): Promise<void> {
  if (queue) {
    await queue.close();
    queue = null;
  }
  if (worker) {
    await worker.close();
    worker = null;
  }
  if (redis) {
    redis.disconnect();
    redis = null;
  }
}
