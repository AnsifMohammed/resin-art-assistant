import "dotenv/config";
import { and, eq, inArray } from "drizzle-orm";
import { db, sql } from "./index.ts";
import { presenceSessions, userPresence, users } from "./schema.ts";

const BUSINESS_ID = "knowvya-business-01";

interface StatusDemoSpec {
  email: string;
  sessionId: string;
  manualStatus: "available" | "busy" | "dnd" | "brb" | "away" | "offline";
  statusMessage: string;
  ttlMinutes: number | null;
}

const DEMO_STATUSES: StatusDemoSpec[] = [
  {
    email: "lead@knowvya.com",
    sessionId: "demo-kv-stat-sess-lead",
    manualStatus: "busy",
    statusMessage: "In an interview until 3 PM",
    ttlMinutes: 120,
  },
  {
    email: "user04@knowvya.com",
    sessionId: "demo-kv-stat-sess-04",
    manualStatus: "dnd",
    statusMessage: "On a call with a candidate",
    ttlMinutes: 60,
  },
  {
    email: "user05@knowvya.com",
    sessionId: "demo-kv-stat-sess-05",
    manualStatus: "away",
    statusMessage: "Lunch, back at 2",
    ttlMinutes: 45,
  },
  {
    email: "user06@knowvya.com",
    sessionId: "demo-kv-stat-sess-06",
    manualStatus: "brb",
    statusMessage: "Stepping out for 10 mins",
    ttlMinutes: 30,
  },
  {
    email: "user07@knowvya.com",
    sessionId: "demo-kv-stat-sess-07",
    manualStatus: "busy",
    statusMessage: "Screening Full Stack resumes",
    ttlMinutes: 180,
  },
  {
    email: "hr@knowvya.com",
    sessionId: "demo-kv-stat-sess-hr",
    manualStatus: "available",
    statusMessage: "Open for candidate escalations",
    ttlMinutes: 240,
  },
];

async function main() {
  const now = new Date();
  const targetEmails = DEMO_STATUSES.map((d) => d.email);

  const matchedUsers = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(and(eq(users.businessId, BUSINESS_ID), inArray(users.email, targetEmails)));

  const userByEmail = new Map(matchedUsers.map((u) => [u.email, u]));
  let seeded = 0;

  for (const spec of DEMO_STATUSES) {
    const user = userByEmail.get(spec.email);
    if (!user) continue;

    const expiresAt = spec.ttlMinutes ? new Date(now.getTime() + spec.ttlMinutes * 60_000) : null;

    await db
      .insert(userPresence)
      .values({
        userId: user.id,
        businessId: BUSINESS_ID,
        lastHeartbeatAt: now,
        lastActivityAt: now,
        currentStatus: "online",
        statusSince: now,
        manualStatus: spec.manualStatus,
        statusMessage: spec.statusMessage,
        manualStatusExpiresAt: expiresAt,
        manualStatusSetAt: now,
      })
      .onConflictDoUpdate({
        target: [userPresence.userId],
        set: {
          lastHeartbeatAt: now,
          lastActivityAt: now,
          currentStatus: "online",
          manualStatus: spec.manualStatus,
          statusMessage: spec.statusMessage,
          manualStatusExpiresAt: expiresAt,
          manualStatusSetAt: now,
        },
      });

    await db
      .insert(presenceSessions)
      .values({
        id: spec.sessionId,
        businessId: BUSINESS_ID,
        userId: user.id,
        status: "online",
        startedAt: now,
        endedAt: null,
      })
      .onConflictDoNothing();

    seeded++;
  }

  console.log(`Seeded ${seeded} demo Teams-style statuses for ${BUSINESS_ID}.`);
}

main()
  .catch((err) => {
    console.error("Failed to seed Knowvya demo statuses:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sql.end();
  });
