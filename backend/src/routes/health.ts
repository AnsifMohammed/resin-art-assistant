import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { config } from "../config.ts";
import { dbSsl } from "../db/index.ts";

// Short timeout & dedicated 1-connection pool so /health never queues behind a saturated app pool.
const DB_CHECK_TIMEOUT_MS = 3000;

const healthSql = postgres(config.DATABASE_URL, {
  max: 1,
  prepare: false,
  connect_timeout: 3,
  idle_timeout: 10,
  max_lifetime: 300,
  ...(dbSsl ? { ssl: dbSsl } : {}),
});

export async function closeHealthSql(): Promise<void> {
  await healthSql.end({ timeout: 2 }).catch(() => {});
}

async function pingDatabase(): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("DB health check timed out")), DB_CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([healthSql`select 1`, timeout]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The commit this process is running, so "is my change deployed?" is a question
 * the server answers rather than one inferred from whether a feature appears to
 * work. Render sets RENDER_GIT_COMMIT on every deploy; the others cover common
 * hosts, and "unknown" simply means none were present.
 */
const COMMIT =
  process.env.RENDER_GIT_COMMIT ??
  process.env.GIT_COMMIT ??
  process.env.SOURCE_VERSION ??
  process.env.VERCEL_GIT_COMMIT_SHA ??
  "unknown";

/** Set once at import, so it also reveals how long the instance has been up. */
const STARTED_AT = new Date().toISOString();

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health", async (request, reply) => {
    const ok = await pingDatabase();
    const body = {
      ok,
      mode: config.DEMO_MODE ? "demo" : "live",
      commit: COMMIT.slice(0, 7),
      startedAt: STARTED_AT,
      timestamp: new Date().toISOString(),
    };
    if (!ok) {
      request.log.warn("Health check: database unreachable");
      return reply.status(503).send(body);
    }
    return body;
  });
}
