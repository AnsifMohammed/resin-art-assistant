import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { randomBytes } from "node:crypto";
import argon2 from "argon2";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { config } from "../config.ts";
import { db } from "../db/index.ts";
import { auditLog, teamMembers, teams, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { newId } from "../lib/kanban.ts";
import { getProfileCompletions } from "../lib/profile.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireHROrAbove } from "../middleware/requireHROrAbove.ts";
import { requireSuperAdmin } from "../middleware/requireSuperAdmin.ts";
import { requireTeamLeadOrAbove } from "../middleware/requireTeamLeadOrAbove.ts";
import { invalidateUserStatus } from "../lib/userStatus.ts";
import { disconnectUserEverywhere } from "../realtime/events.ts";
import { sendStaffWelcome } from "../services/email.ts";

type UserRow = typeof users.$inferSelect;

/** Public shape of a user. Never includes passwordHash. */
function toPublicUser(u: UserRow) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    active: u.active,
    mustChangePassword: Boolean(u.mustChangePassword),
    lastLoginAt: u.lastLoginAt ?? null,
    createdAt: u.createdAt,
  };
}

const createUserSchema = z.object({
  name: z.string().min(1).max(100),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(8, "Password must be at least 8 characters"),
  role: z.enum(["super_admin", "hr_manager", "team_lead", "employee"]).default("employee"),
  teamIds: z.array(z.string().min(1)).optional().default([]),
});

function generateTemporaryPassword(length = 12): string {
  const charset = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$";
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += charset[bytes[i]! % charset.length];
  }
  return out;
}

const updateUserSchema = z.object({
  active: z.boolean(),
});

export const userRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /users - List staff members only (never admins)
  app.get(
    "/users",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const staffList = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          active: users.active,
          lastLoginAt: users.lastLoginAt,
          role: users.role,
          managerId: users.managerId,
          mfaEnabled: users.mfaEnabled,
          mfaRequired: users.mfaRequired,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(
          and(
            eq(users.businessId, request.user.businessId),
            ne(users.role, "super_admin"),
          ),
        )
        .orderBy(desc(users.createdAt));

      const memberships = await db
        .select({
          userId: teamMembers.userId,
          teamId: teams.id,
          teamName: teams.name,
          teamColor: teams.color,
        })
        .from(teamMembers)
        .innerJoin(teams, eq(teamMembers.teamId, teams.id))
        .where(eq(teamMembers.businessId, request.user.businessId));

      const completions = await getProfileCompletions(request.user.businessId);

      const teamsByUser = new Map<string, Array<{ id: string; name: string; color: string }>>();
      for (const m of memberships) {
        const list = teamsByUser.get(m.userId) ?? [];
        list.push({ id: m.teamId, name: m.teamName, color: m.teamColor });
        teamsByUser.set(m.userId, list);
      }

      return {
        users: staffList.map((u) => ({
          ...u,
          profileCompletion: completions.get(u.id) ?? 0,
          teams: teamsByUser.get(u.id) ?? [],
        })),
      };
    },
  );

  // POST /users - Create new team user (Super Admin can create any role; HR Manager can create employees only)
  app.post(
    "/users",
    { preHandler: [authenticate, requireHROrAbove] },
    async (request, reply) => {
      const parsed = createUserSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError(400, "Invalid user payload", "VALIDATION_ERROR");
      }

      const { name, email, password, role, teamIds } = parsed.data;
      if (role === "super_admin") {
        throw new AppError(403, "Cannot create super_admin accounts", "FORBIDDEN");
      }
      if (request.user.role === "hr_manager" && role !== "employee" && role !== "team_lead") {
        throw new AppError(403, "HR Managers can only create employee or team_lead accounts", "FORBIDDEN");
      }
      const normalizedEmail = email.toLowerCase().trim();
      const businessId = request.user.businessId;

      // Check unique email within this business
      const [existing] = await db
        .select()
        .from(users)
        .where(and(eq(users.email, normalizedEmail), eq(users.businessId, businessId)));

      if (existing) {
        throw new AppError(409, "User with this email already exists", "EMAIL_TAKEN");
      }

      const passwordHash = await argon2.hash(password, { type: argon2.argon2id });

      const [newUser] = await db
        .insert(users)
        .values({
          businessId,
          name,
          email: normalizedEmail,
          passwordHash,
          role,
          active: true,
          mustChangePassword: true,
        })
        .returning();

      if (!newUser) {
        throw new AppError(500, "Failed to create staff user", "INTERNAL_ERROR");
      }

      if (teamIds.length > 0) {
        const validTeams = await db
          .select({ id: teams.id, leadUserId: teams.leadUserId })
          .from(teams)
          .where(and(eq(teams.businessId, businessId), inArray(teams.id, teamIds)));
        if (validTeams.length > 0) {
          await db
            .insert(teamMembers)
            .values(
              validTeams.map((t) => ({
                id: newId("tm"),
                teamId: t.id,
                userId: newUser.id,
                businessId,
              })),
            )
            .onConflictDoNothing();
          const firstLead = validTeams[0]?.leadUserId;
          if (firstLead && firstLead !== newUser.id) {
            await db.update(users).set({ managerId: firstLead }).where(eq(users.id, newUser.id));
          }
        }
      }

      // Send transactional welcome email with credentials (never fails user creation)
      let emailStatus: { sent: boolean; reason?: string; error?: string } = {
        sent: false,
        reason: "resend_unconfigured",
      };
      try {
        const res = await sendStaffWelcome({
          to: newUser.email,
          name: newUser.name,
          email: newUser.email,
          temporaryPassword: password,
          dashboardUrl: config.DASHBOARD_URL,
        });
        if (res && typeof res.sent === "boolean") {
          emailStatus = res;
        } else {
          emailStatus = { sent: Boolean(config.RESEND_API_KEY) };
        }
      } catch {
        emailStatus = { sent: false, reason: "send_failed" };
      }

      // Audit log
      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: "admin",
        action: "user_created",
        targetUserId: newUser.id,
        details: {
          name: newUser.name,
          email: newUser.email,
          role: newUser.role,
          emailSent: emailStatus.sent,
        },
      });

      return reply.status(201).send({ user: toPublicUser(newUser), emailStatus });
    },
  );

  // PATCH /users/:id - Deactivate or reactivate user (Super Admin only)
  app.patch<{ Params: { id: string } }>(
    "/users/:id",
    { preHandler: [authenticate, requireSuperAdmin] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;

      const parsed = updateUserSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError(400, "Invalid update payload", "VALIDATION_ERROR");
      }

      const { active } = parsed.data;

      const [targetUser] = await db
        .select()
        .from(users)
        .where(
          and(
            eq(users.id, id),
            eq(users.businessId, businessId),
          ),
        );

      if (!targetUser) {
        throw new AppError(404, "User not found", "NOT_FOUND");
      }

      if (targetUser.role === "super_admin") {
        throw new AppError(403, "Cannot modify a super_admin user", "FORBIDDEN");
      }

      const [updated] = await db
        .update(users)
        .set({ active })
        .where(and(eq(users.id, id), eq(users.businessId, businessId)))
        .returning();

      if (!updated) {
        throw new AppError(404, "User not found", "NOT_FOUND");
      }

      // Take effect immediately: drop the cached status and, on
      // deactivation, close the user's open realtime connections.
      invalidateUserStatus(id);
      if (!active) disconnectUserEverywhere(businessId, id);

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: "admin",
        action: active ? "user_reactivated" : "user_deactivated",
        targetUserId: id,
        details: { active },
      });

      return { user: toPublicUser(updated) };
    },
  );

  // POST /users/:id/resend-credentials - Reset temporary password & resend welcome email (HR+ only)
  app.post<{ Params: { id: string } }>(
    "/users/:id/resend-credentials",
    { preHandler: [authenticate, requireHROrAbove] },
    async (request) => {
      const { id } = request.params;
      const businessId = request.user.businessId;

      const [targetUser] = await db
        .select()
        .from(users)
        .where(and(eq(users.id, id), eq(users.businessId, businessId)));

      if (!targetUser) {
        throw new AppError(404, "User not found", "NOT_FOUND");
      }

      if (targetUser.role === "super_admin") {
        throw new AppError(403, "Cannot resend credentials for a super_admin user", "FORBIDDEN");
      }

      if (request.user.role === "hr_manager" && targetUser.role === "hr_manager") {
        throw new AppError(403, "HR Managers can only resend credentials for employees and team leads", "FORBIDDEN");
      }

      if (!targetUser.active) {
        throw new AppError(400, "Cannot resend credentials for a deactivated user", "USER_DEACTIVATED");
      }

      const temporaryPassword = generateTemporaryPassword();
      const passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id });

      await db
        .update(users)
        .set({ passwordHash, mustChangePassword: true })
        .where(and(eq(users.id, id), eq(users.businessId, businessId)));

      let emailStatus: { sent: boolean; reason?: string; error?: string } = {
        sent: false,
        reason: "resend_unconfigured",
      };
      try {
        const res = await sendStaffWelcome({
          to: targetUser.email,
          name: targetUser.name,
          email: targetUser.email,
          temporaryPassword,
          dashboardUrl: config.DASHBOARD_URL,
        });
        if (res && typeof res.sent === "boolean") {
          emailStatus = res;
        } else {
          emailStatus = { sent: Boolean(config.RESEND_API_KEY) };
        }
      } catch {
        emailStatus = { sent: false, reason: "send_failed" };
      }

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: "admin",
        action: "user_credentials_resent",
        targetUserId: targetUser.id,
        details: {
          email: targetUser.email,
          emailSent: emailStatus.sent,
          reason: emailStatus.reason ?? null,
        },
      });

      return {
        ok: true,
        emailStatus,
        ...(emailStatus.sent ? {} : { temporaryPassword }),
      };
    },
  );
};
