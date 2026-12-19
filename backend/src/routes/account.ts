import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import argon2 from "argon2";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { auditLog, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { authenticate } from "../middleware/authenticate.ts";

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z
    .string()
    .min(8, "New password must be at least 8 characters")
    .max(128, "New password is too long"),
});

export const accountRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /account/password-status - Check whether the signed-in user must change their password
  app.get(
    "/account/password-status",
    { preHandler: [authenticate] },
    async (request) => {
      const [user] = await db
        .select({
          id: users.id,
          mustChangePassword: users.mustChangePassword,
        })
        .from(users)
        .where(and(eq(users.id, request.user.sub), eq(users.businessId, request.user.businessId)));

      if (!user) {
        throw new AppError(404, "User not found", "NOT_FOUND");
      }

      return { mustChangePassword: Boolean(user.mustChangePassword) };
    },
  );

  // POST /account/change-password - Self-service password change (clears mustChangePassword)
  app.post(
    "/account/change-password",
    { preHandler: [authenticate] },
    async (request) => {
      const parsed = changePasswordSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(
          400,
          parsed.error.issues[0]?.message ?? "Invalid password payload",
          "VALIDATION_ERROR",
        );
      }

      const { currentPassword, newPassword } = parsed.data;
      const businessId = request.user.businessId;

      const [user] = await db
        .select()
        .from(users)
        .where(and(eq(users.id, request.user.sub), eq(users.businessId, businessId)));

      if (!user || !user.active) {
        throw new AppError(403, "Account deactivated", "ACCOUNT_DEACTIVATED");
      }

      let valid = false;
      try {
        valid = await argon2.verify(user.passwordHash, currentPassword);
      } catch {
        valid = false;
      }

      if (!valid) {
        throw new AppError(401, "Current password is incorrect", "INVALID_CREDENTIALS");
      }

      if (currentPassword === newPassword) {
        throw new AppError(
          400,
          "New password must be different from your current password",
          "VALIDATION_ERROR",
        );
      }

      const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });

      await db
        .update(users)
        .set({ passwordHash, mustChangePassword: false })
        .where(and(eq(users.id, user.id), eq(users.businessId, businessId)));

      await db.insert(auditLog).values({
        businessId,
        actorId: user.id,
        actorType: user.role,
        action: "password_changed",
        targetUserId: user.id,
        details: { forced: Boolean(user.mustChangePassword) },
      });

      return { ok: true, mustChangePassword: false };
    },
  );
};
