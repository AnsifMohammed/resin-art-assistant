import { logger } from "../../lib/logger.ts";
import { sweepStalePresence } from "../../lib/presenceStore.ts";

/** Every minute: flip stale heartbeats to offline (and online -> idle), close their sessions, emit presence:changed. */
export async function runPresenceSweep(now: Date = new Date()): Promise<number> {
  const changed = await sweepStalePresence(now);
  if (changed > 0) logger.info({ changed }, "Presence sweep updated users");
  return changed;
}
