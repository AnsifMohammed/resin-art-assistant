import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, eq, ne } from "drizzle-orm";
import type { ZodType } from "zod";
import { db } from "../db/index.ts";
import { auditLog, employeeProfiles, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import {
  computeCompletion,
  getProfileRow,
  hrProfileSchema,
  profileResponse,
  selfProfileSchema,
  type ProfileResponse,
} from "../lib/profile.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireHROrAbove } from "../middleware/requireHROrAbove.ts";

type ProfileRow = typeof employeeProfiles.$inferSelect;

function parseBody<T extends Record<string, unknown>>(schema: ZodType<T>, body: unknown): Partial<T> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    throw new AppError(400, details[0]?.message ?? "Invalid profile payload", "VALIDATION_ERROR", details);
  }
  // undefined = "not provided" (keep the stored value); null = "clear it".
  return Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Create or update the profile row for a user and maintain profile_completed_at:
 * set once every required field is present, cleared again if one is emptied.
 */
async function saveProfile(
  businessId: string,
  userId: string,
  changes: Record<string, unknown>,
): Promise<{ before: ProfileRow | null; after: ProfileRow }> {
  const before = await getProfileRow(userId, businessId);
  const merged = { ...(before ?? {}), ...changes } as Partial<ProfileRow>;
  const { completed } = computeCompletion(merged);
  const profileCompletedAt = completed ? (before?.profileCompletedAt ?? new Date()) : null;

  if (!before) {
    const [created] = await db
      .insert(employeeProfiles)
      .values({ ...changes, businessId, userId, profileCompletedAt })
      .returning();
    if (!created) throw new AppError(500, "Failed to save profile", "INTERNAL_ERROR");
    return { before, after: created };
  }

  const [updated] = await db
    .update(employeeProfiles)
    .set({ ...changes, profileCompletedAt })
    .where(and(eq(employeeProfiles.userId, userId), eq(employeeProfiles.businessId, businessId)))
    .returning();
  if (!updated) throw new AppError(500, "Failed to save profile", "INTERNAL_ERROR");
  return { before, after: updated };
}

async function assertEmployeeCodeFree(businessId: string, userId: string, code: unknown): Promise<void> {
  if (typeof code !== "string" || code === "") return;
  const [clash] = await db
    .select({ userId: employeeProfiles.userId })
    .from(employeeProfiles)
    .where(
      and(
        eq(employeeProfiles.businessId, businessId),
        eq(employeeProfiles.employeeCode, code),
        ne(employeeProfiles.userId, userId),
      ),
    );
  if (clash) throw new AppError(409, "Employee code is already in use", "EMPLOYEE_CODE_TAKEN");
}

export const profileRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /profile/me - the caller's own profile
  app.get("/profile/me", { preHandler: [authenticate] }, async (request): Promise<ProfileResponse> => {
    return profileResponse(await getProfileRow(request.user.sub, request.user.businessId));
  });

  // PUT /profile/me - partial self-service update. employeeCode is ignored (HR only).
  app.put("/profile/me", { preHandler: [authenticate] }, async (request): Promise<ProfileResponse> => {
    const changes = parseBody(selfProfileSchema, request.body);
    const { after } = await saveProfile(request.user.businessId, request.user.sub, changes);
    return profileResponse(after);
  });

  // GET /users/:id/profile - HR+ only
  app.get<{ Params: { id: string } }>(
    "/users/:id/profile",
    { preHandler: [authenticate, requireHROrAbove] },
    async (request) => {
      const target = await loadTargetUser(request.params.id, request.user.businessId);
      const row = await getProfileRow(target.id, request.user.businessId);
      return { ...profileResponse(row), user: target };
    },
  );

  // PUT /users/:id/profile - HR+ only, may set employeeCode; audit-logged
  app.put<{ Params: { id: string } }>(
    "/users/:id/profile",
    { preHandler: [authenticate, requireHROrAbove] },
    async (request) => {
      const businessId = request.user.businessId;
      const target = await loadTargetUser(request.params.id, businessId);
      const changes = parseBody(hrProfileSchema, request.body);
      await assertEmployeeCodeFree(businessId, target.id, changes.employeeCode);

      const { before, after } = await saveProfile(businessId, target.id, changes);

      const changedFields = Object.keys(changes).filter(
        (k) => (before as Record<string, unknown> | null)?.[k] !== (after as Record<string, unknown>)[k],
      );
      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: "admin",
        // actor role is captured in details so HR vs super admin is distinguishable

        action: "profile_updated",
        targetUserId: target.id,
        details: { actorRole: request.user.role, changedFields, completion: computeCompletion(after).completion },
      });

      return { ...profileResponse(after), user: target };
    },
  );
};

async function loadTargetUser(userId: string, businessId: string) {
  const [target] = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.businessId, businessId)));
  if (!target) throw new AppError(404, "User not found", "NOT_FOUND");
  return target;
}
