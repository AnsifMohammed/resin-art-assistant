import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { auditLog, dailyTasks, taskBoards, teamMembers, teams, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { createBoardWithDefaultColumns, getVisibleTeamScope, newId } from "../lib/kanban.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireAuthenticated } from "../middleware/requireAuthenticated.ts";
import { requireHROrAbove } from "../middleware/requireHROrAbove.ts";

const createTeamSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(400).optional().nullable(),
  leadUserId: z.string().min(1),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#0EA5E9"),
  memberIds: z.array(z.string().min(1)).optional().default([]),
});

const updateTeamSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(400).optional().nullable(),
  leadUserId: z.string().min(1).optional(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  active: z.boolean().optional(),
});

const addMembersSchema = z.object({
  userIds: z.array(z.string().min(1)).min(1).max(100),
});

export const teamRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /teams — scoped to JWT role + user
  app.get(
    "/teams",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const businessId = request.user.businessId;
      const scope = await getVisibleTeamScope(request.user);

      if (!scope.isFullAccess && (scope.teamIds ?? []).length === 0) {
        return { teams: [] };
      }

      const conditions = [eq(teams.businessId, businessId)];
      if (!scope.isFullAccess) {
        conditions.push(inArray(teams.id, scope.teamIds!));
      }

      const teamRows = await db
        .select({
          id: teams.id,
          businessId: teams.businessId,
          name: teams.name,
          description: teams.description,
          leadUserId: teams.leadUserId,
          color: teams.color,
          active: teams.active,
          createdAt: teams.createdAt,
          leadName: users.name,
          leadEmail: users.email,
        })
        .from(teams)
        .leftJoin(users, eq(teams.leadUserId, users.id))
        .where(and(...conditions))
        .orderBy(asc(teams.name));

      const teamIds = teamRows.map((t) => t.id);
      if (teamIds.length === 0) return { teams: [] };

      const [memberRows, openCountRows, boardRows] = await Promise.all([
        db
          .select({
            teamId: teamMembers.teamId,
            userId: users.id,
            name: users.name,
            email: users.email,
            role: users.role,
            active: users.active,
          })
          .from(teamMembers)
          .innerJoin(users, eq(teamMembers.userId, users.id))
          .where(and(eq(teamMembers.businessId, businessId), inArray(teamMembers.teamId, teamIds), isNull(users.deletedAt))),
        db
          .select({
            teamId: dailyTasks.teamId,
            openCount: sql<number>`count(*) filter (where ${dailyTasks.completedAt} is null and ${dailyTasks.archivedAt} is null)::int`,
            overdueCount: sql<number>`count(*) filter (where ${dailyTasks.isOverdue} = true and ${dailyTasks.completedAt} is null and ${dailyTasks.archivedAt} is null)::int`,
          })
          .from(dailyTasks)
          .where(and(eq(dailyTasks.businessId, businessId), inArray(dailyTasks.teamId, teamIds)))
          .groupBy(dailyTasks.teamId),
        db
          .select({ id: taskBoards.id, teamId: taskBoards.teamId })
          .from(taskBoards)
          .where(and(eq(taskBoards.businessId, businessId), inArray(taskBoards.teamId, teamIds))),
      ]);

      const membersByTeam = new Map<string, typeof memberRows>();
      for (const m of memberRows) {
        const list = membersByTeam.get(m.teamId) ?? [];
        list.push(m);
        membersByTeam.set(m.teamId, list);
      }

      const countsByTeam = new Map(openCountRows.map((c) => [c.teamId, c]));
      const boardByTeam = new Map(boardRows.map((b) => [b.teamId, b.id]));

      return {
        teams: teamRows.map((t) => {
          const members = membersByTeam.get(t.id) ?? [];
          const cnt = countsByTeam.get(t.id);
          return {
            ...t,
            boardId: boardByTeam.get(t.id) ?? null,
            memberCount: members.length,
            members,
            openTasksCount: Number(cnt?.openCount ?? 0),
            overdueTasksCount: Number(cnt?.overdueCount ?? 0),
          };
        }),
      };
    },
  );

  // POST /teams — Super Admin or HR Manager
  app.post(
    "/teams",
    { preHandler: [authenticate, requireHROrAbove] },
    async (request, reply) => {
      const parsed = createTeamSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid team payload", "VALIDATION_ERROR", parsed.error.issues);
      }

      const businessId = request.user.businessId;
      const { name, description, leadUserId, color, memberIds } = parsed.data;

      const [lead] = await db
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(and(eq(users.id, leadUserId), eq(users.businessId, businessId)));
      if (!lead) {
        throw new AppError(400, "Selected team lead not found in this business", "INVALID_LEAD");
      }

      const [dup] = await db
        .select({ id: teams.id })
        .from(teams)
        .where(and(eq(teams.businessId, businessId), eq(teams.name, name)));
      if (dup) {
        throw new AppError(409, "A team with this name already exists", "DUPLICATE_TEAM");
      }

      const teamId = newId("team");
      const [created] = await db
        .insert(teams)
        .values({
          id: teamId,
          businessId,
          name,
          description: description ?? null,
          leadUserId,
          color,
          active: true,
        })
        .returning();

      // Create default board + 5 columns for this team
      const { board } = await createBoardWithDefaultColumns(businessId, {
        teamId,
        name: `${name} Board`,
        isDefault: false,
      });

      const allMemberIds = Array.from(new Set([leadUserId, ...memberIds]));
      if (allMemberIds.length > 0) {
        const validMembers = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.businessId, businessId), inArray(users.id, allMemberIds)));
        const validIds = validMembers.map((u) => u.id);
        if (validIds.length > 0) {
          await db
            .insert(teamMembers)
            .values(
              validIds.map((uid) => ({
                id: newId("tm"),
                teamId,
                userId: uid,
                businessId,
              })),
            )
            .onConflictDoNothing();
          // Set managerId for non-lead members where unset
          const nonLeads = validIds.filter((id) => id !== leadUserId);
          if (nonLeads.length > 0) {
            await db
              .update(users)
              .set({ managerId: leadUserId })
              .where(and(eq(users.businessId, businessId), inArray(users.id, nonLeads), isNull(users.managerId)));
          }
        }
      }

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: "admin",
        action: "team_created",
        details: { teamId, name, leadUserId, boardId: board.id },
      });

      return reply.status(201).send({ team: created, boardId: board.id });
    },
  );

  // PATCH /teams/:id — Super Admin or HR Manager
  app.patch<{ Params: { id: string } }>(
    "/teams/:id",
    { preHandler: [authenticate, requireHROrAbove] },
    async (request) => {
      const parsed = updateTeamSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid team update payload", "VALIDATION_ERROR");
      }
      const businessId = request.user.businessId;
      const [existing] = await db
        .select()
        .from(teams)
        .where(and(eq(teams.id, request.params.id), eq(teams.businessId, businessId)));
      if (!existing) throw new AppError(404, "Team not found", "NOT_FOUND");

      const data = parsed.data;
      if (data.leadUserId) {
        const [lead] = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, data.leadUserId), eq(users.businessId, businessId)));
        if (!lead) throw new AppError(400, "Team lead not found", "INVALID_LEAD");
      }

      const [updated] = await db
        .update(teams)
        .set({
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
          ...(data.leadUserId !== undefined ? { leadUserId: data.leadUserId } : {}),
          ...(data.color !== undefined ? { color: data.color } : {}),
          ...(data.active !== undefined ? { active: data.active } : {}),
        })
        .where(and(eq(teams.id, existing.id), eq(teams.businessId, businessId)))
        .returning();

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: "admin",
        action: "team_updated",
        details: { teamId: existing.id, fields: Object.keys(data) },
      });

      return { team: updated };
    },
  );

  // POST /teams/:id/members — Super Admin or HR Manager
  app.post<{ Params: { id: string } }>(
    "/teams/:id/members",
    { preHandler: [authenticate, requireHROrAbove] },
    async (request) => {
      const parsed = addMembersSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid members payload", "VALIDATION_ERROR");
      }
      const businessId = request.user.businessId;
      const [team] = await db
        .select()
        .from(teams)
        .where(and(eq(teams.id, request.params.id), eq(teams.businessId, businessId)));
      if (!team) throw new AppError(404, "Team not found", "NOT_FOUND");

      const validUsers = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.businessId, businessId), inArray(users.id, parsed.data.userIds), isNull(users.deletedAt)));
      const validIds = validUsers.map((u) => u.id);
      if (validIds.length === 0) {
        throw new AppError(400, "No valid users provided", "VALIDATION_ERROR");
      }

      await db
        .insert(teamMembers)
        .values(
          validIds.map((userId) => ({
            id: newId("tm"),
            teamId: team.id,
            userId,
            businessId,
          })),
        )
        .onConflictDoNothing();

      await db
        .update(users)
        .set({ managerId: team.leadUserId })
        .where(and(eq(users.businessId, businessId), inArray(users.id, validIds), isNull(users.managerId)));

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: "admin",
        action: "team_members_added",
        details: { teamId: team.id, userIds: validIds },
      });

      return { added: validIds.length };
    },
  );

  // DELETE /teams/:id/members/:userId — Super Admin or HR Manager
  app.delete<{ Params: { id: string; userId: string } }>(
    "/teams/:id/members/:userId",
    { preHandler: [authenticate, requireHROrAbove] },
    async (request) => {
      const businessId = request.user.businessId;
      const [removed] = await db
        .delete(teamMembers)
        .where(
          and(
            eq(teamMembers.teamId, request.params.id),
            eq(teamMembers.userId, request.params.userId),
            eq(teamMembers.businessId, businessId),
          ),
        )
        .returning({ id: teamMembers.id });

      if (!removed) throw new AppError(404, "Team member not found", "NOT_FOUND");

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: "admin",
        action: "team_member_removed",
        targetUserId: request.params.userId,
        details: { teamId: request.params.id },
      });

      return { ok: true };
    },
  );
};
