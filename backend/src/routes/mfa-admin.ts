import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { auditLog, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireHROrAbove } from "../middleware/requireHROrAbove.ts";

// HR+ controls for another user's 2FA: require it, or reset it (lost device).
// hr_manager can never touch a super_admin. Every change is audit-logged.

const paramsSchema = z.object({ id: z.string().min(1).max(128) });
const requiredSchema = z.object({ required: z.boolean() }).strict();

type UserRow = typeof users.$inferSelect;

function mfaState(u: Pick<UserRow, "id" | "mfaEnabled" | "mfaRequired">) {
  return {
    id: u.id,
    mfaEnabled: u.mfaEnabled === true,
    mfaRequired: u.mfaRequired === true,
    mustSetupMfa: u.mfaRequired === true && u.mfaEnabled !== true,
  };
}

async function loadTarget(request: FastifyRequest): Promise<UserRow> {
  const params = paramsSchema.safeParse(request.params);
  if (!params.success) throw new AppError(400, "Invalid user id", "VALIDATION_ERROR");

  const [target] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, params.data.id), eq(users.businessId, request.user.businessId)));
  if (!target) throw new AppError(404, "User not found", "NOT_FOUND");

  if (target.role === "super_admin" && request.user.role !== "super_admin") {
    throw new AppError(403, "Cannot modify a super_admin user", "FORBIDDEN");
  }
  return target;
}

export const mfaAdminRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // PATCH /users/:id/mfa { required } - require (or stop requiring) 2FA for a user
  app.patch("/users/:id/mfa", { preHandler: [authenticate, requireHROrAbove] }, async (request) => {
    const body = requiredSchema.safeParse(request.body ?? {});
    if (!body.success) throw new AppError(400, "Expected { required: boolean }", "VALIDATION_ERROR");

    const target = await loadTarget(request);
    const previous = target.mfaRequired === true;
    const next = body.data.required;

    if (previous !== next) {
      await db.update(users).set({ mfaRequired: next }).where(eq(users.id, target.id));
      await db.insert(auditLog).values({
        businessId: request.user.businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "mfa_required_changed",
        targetUserId: target.id,
        details: { old: previous, new: next },
      });
    }

    return { user: mfaState({ ...target, mfaRequired: next }) };
  });

  // POST /users/:id/mfa/reset - clear a user's 2FA (secret + recovery codes)
  app.post("/users/:id/mfa/reset", { preHandler: [authenticate, requireHROrAbove] }, async (request) => {
    const target = await loadTarget(request);

    await db
      .update(users)
      .set({ mfaEnabled: false, mfaSecretEncrypted: null, mfaRecoveryHashes: [], mfaEnabledAt: null })
      .where(eq(users.id, target.id));
    await db.insert(auditLog).values({
      businessId: request.user.businessId,
      actorId: request.user.sub,
      actorType: request.user.role,
      action: "mfa_reset",
      targetUserId: target.id,
      details: { wasEnabled: target.mfaEnabled === true },
    });

    return { ok: true, user: mfaState({ ...target, mfaEnabled: false }) };
  });
};
