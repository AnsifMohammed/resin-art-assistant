import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, desc, eq, gte, gt, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import {
  auditLog,
  customers,
  dailyTasks,
  taskActivity,
  taskAttachments,
  taskBoards,
  taskChecklistItems,
  taskColumns,
  taskComments,
  teamMembers,
  teams,
  users,
} from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import {
  createBoardWithDefaultColumns,
  ensureDefaultBusinessBoard,
  generateKeyBetween,
  getTeamMemberUserIds,
  getVisibleTeamScope,
  newId,
} from "../lib/kanban.ts";
import { authenticate, type JwtPayload } from "../middleware/authenticate.ts";
import { requireAuthenticated } from "../middleware/requireAuthenticated.ts";
import { requireTeamLeadOrAbove } from "../middleware/requireTeamLeadOrAbove.ts";
import { emitTaskCreated, emitTaskMoved, emitTaskUpdated } from "../realtime/events.ts";
import { notifyTaskEvent } from "../services/notify.ts";

// ─── Zod Schemas ──────────────────────────────────────────────────────────────

const listTasksQuerySchema = z.object({
  assignedToUserId: z.string().optional(),
  teamId: z.string().optional(),
  boardId: z.string().optional(),
  columnId: z.string().optional(),
  taskDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(["pending", "in_progress", "completed", "overdue"]).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const cardsQuerySchema = z.object({
  columnId: z.string().min(1),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  assignee: z.string().optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  label: z.string().optional(),
  q: z.string().trim().max(100).optional(),
  due: z.enum(["overdue", "today", "week", "none"]).optional(),
});

const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).optional().nullable(),
  boardId: z.string().optional(),
  columnId: z.string().optional(),
  teamId: z.string().optional().nullable(),
  assignedToUserId: z.string().optional().nullable(),
  leadId: z.string().optional().nullable(),
  parentTaskId: z.string().optional().nullable(),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  labels: z.array(z.string().trim().min(1).max(32)).max(10).optional().default([]),
  taskDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  dueAt: z.string().datetime().optional().nullable(),
  estimateMinutes: z.coerce.number().int().min(0).max(10000).optional().nullable(),
});

const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).optional().nullable(),
  assignedToUserId: z.string().optional().nullable(),
  leadId: z.string().optional().nullable(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  labels: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
  taskDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  dueAt: z.string().datetime().optional().nullable(),
  estimateMinutes: z.coerce.number().int().min(0).max(10000).optional().nullable(),
  status: z.enum(["pending", "in_progress", "completed"]).optional(),
  remarks: z.string().trim().max(1000).optional().nullable(),
});

const moveTaskSchema = z.object({
  columnId: z.string().min(1),
  beforeId: z.string().optional().nullable(),
  afterId: z.string().optional().nullable(),
});

const bulkTaskSchema = z.object({
  taskIds: z.array(z.string().min(1)).min(1).max(100),
  action: z.enum(["assign", "move", "archive", "priority"]),
  assignedToUserId: z.string().nullable().optional(),
  columnId: z.string().optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
});

const createColumnSchema = z.object({
  name: z.string().trim().min(1).max(50),
  wipLimit: z.coerce.number().int().min(1).max(500).optional().nullable(),
  isDone: z.boolean().optional().default(false),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional().default("#64748B"),
});

const updateColumnSchema = z.object({
  name: z.string().trim().min(1).max(50).optional(),
  position: z.coerce.number().int().min(0).max(100).optional(),
  wipLimit: z.coerce.number().int().min(1).max(500).optional().nullable(),
  isDone: z.boolean().optional(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

function istToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function assertBoardAccess(user: JwtPayload, boardId: string) {
  const [board] = await db
    .select()
    .from(taskBoards)
    .where(and(eq(taskBoards.id, boardId), eq(taskBoards.businessId, user.businessId)));
  if (!board) throw new AppError(404, "Board not found", "NOT_FOUND");

  const scope = await getVisibleTeamScope(user);
  if (!scope.isFullAccess) {
    if (board.teamId && !(scope.teamIds ?? []).includes(board.teamId)) {
      throw new AppError(403, "You do not have access to this team's board", "FORBIDDEN");
    }
    if (!board.teamId && (scope.teamIds ?? []).length > 0 && !board.isDefault) {
      throw new AppError(403, "Forbidden", "FORBIDDEN");
    }
  }
  return { board, scope };
}

async function assertTaskWriteAccess(user: JwtPayload, task: typeof dailyTasks.$inferSelect) {
  if (task.businessId !== user.businessId) {
    throw new AppError(404, "Task not found", "NOT_FOUND");
  }
  if (user.role === "super_admin" || user.role === "hr_manager") return;

  if (user.role === "employee") {
    if (task.assignedToUserId !== user.sub) {
      throw new AppError(403, "Employees can only modify tasks assigned to them", "FORBIDDEN");
    }
    return;
  }

  // team_lead: only tasks in teams they lead OR assigned to themselves
  const scope = await getVisibleTeamScope(user);
  const inLeadTeam = Boolean(task.teamId && (scope.teamIds ?? []).includes(task.teamId));
  if (!inLeadTeam && task.assignedToUserId !== user.sub) {
    throw new AppError(403, "You can only manage tasks for your own team", "FORBIDDEN");
  }
}

async function hydrateTaskCards(
  businessId: string,
  rows: Array<{
    task: typeof dailyTasks.$inferSelect;
    assigneeName: string | null;
    assigneeEmail: string | null;
    leadName: string | null;
    leadPhone: string | null;
  }>,
) {
  if (rows.length === 0) return [];
  const taskIds = rows.map((r) => r.task.id);

  const [commentCounts, checklistCounts, subtaskCounts] = await Promise.all([
    db
      .select({
        taskId: taskComments.taskId,
        count: sql<number>`count(*)::int`,
      })
      .from(taskComments)
      .where(and(eq(taskComments.businessId, businessId), inArray(taskComments.taskId, taskIds)))
      .groupBy(taskComments.taskId),
    db
      .select({
        taskId: taskChecklistItems.taskId,
        total: sql<number>`count(*)::int`,
        done: sql<number>`count(*) filter (where ${taskChecklistItems.done} = true)::int`,
      })
      .from(taskChecklistItems)
      .where(and(eq(taskChecklistItems.businessId, businessId), inArray(taskChecklistItems.taskId, taskIds)))
      .groupBy(taskChecklistItems.taskId),
    db
      .select({
        parentTaskId: dailyTasks.parentTaskId,
        count: sql<number>`count(*)::int`,
      })
      .from(dailyTasks)
      .where(and(eq(dailyTasks.businessId, businessId), inArray(dailyTasks.parentTaskId, taskIds), isNull(dailyTasks.archivedAt)))
      .groupBy(dailyTasks.parentTaskId),
  ]);

  const cMap = new Map(commentCounts.map((c) => [c.taskId, Number(c.count)]));
  const clMap = new Map(checklistCounts.map((c) => [c.taskId, { total: Number(c.total), done: Number(c.done) }]));
  const stMap = new Map(subtaskCounts.map((c) => [c.parentTaskId, Number(c.count)]));

  return rows.map((r) => ({
    ...r.task,
    assigneeName: r.assigneeName ?? (r.task.assignedToUserId ? "Team Member" : "Unassigned"),
    assigneeEmail: r.assigneeEmail ?? "",
    leadName: r.leadName ?? null,
    leadPhone: r.leadPhone ?? null,
    commentCount: cMap.get(r.task.id) ?? 0,
    checklistTotal: clMap.get(r.task.id)?.total ?? 0,
    checklistDone: clMap.get(r.task.id)?.done ?? 0,
    subtaskCount: stMap.get(r.task.id) ?? 0,
  }));
}

// ─── Routes ───────────────────────────────────────────────────────────────────

export const taskRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /boards?teamId= -> board + columns + per-column card counts
  app.get<{ Querystring: { teamId?: string } }>(
    "/boards",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const businessId = request.user.businessId;
      const scope = await getVisibleTeamScope(request.user);
      const requestedTeamId = request.query.teamId?.trim() || undefined;

      if (requestedTeamId && !scope.isFullAccess && !(scope.teamIds ?? []).includes(requestedTeamId)) {
        throw new AppError(403, "You do not have access to this team", "FORBIDDEN");
      }

      let board: typeof taskBoards.$inferSelect | undefined;
      let columns: Array<typeof taskColumns.$inferSelect> = [];

      const targetTeamId =
        requestedTeamId ??
        (!scope.isFullAccess && (scope.teamIds ?? []).length > 0 ? scope.teamIds![0] : undefined);

      if (targetTeamId) {
        const [teamBoard] = await db
          .select()
          .from(taskBoards)
          .where(and(eq(taskBoards.businessId, businessId), eq(taskBoards.teamId, targetTeamId)));
        if (teamBoard) {
          board = teamBoard;
          columns = await db
            .select()
            .from(taskColumns)
            .where(eq(taskColumns.boardId, teamBoard.id))
            .orderBy(asc(taskColumns.position));
        } else {
          const [team] = await db
            .select({ name: teams.name })
            .from(teams)
            .where(and(eq(teams.id, targetTeamId), eq(teams.businessId, businessId)));
          const created = await createBoardWithDefaultColumns(businessId, {
            teamId: targetTeamId,
            name: team ? `${team.name} Board` : "Team Board",
            isDefault: false,
          });
          board = created.board;
          columns = created.columns;
        }
      } else {
        const def = await ensureDefaultBusinessBoard(businessId);
        board = def.board;
        columns = def.columns;
      }

      // Per-column active card counts via SQL GROUP BY
      const countRows = await db
        .select({
          columnId: dailyTasks.columnId,
          count: sql<number>`count(*)::int`,
        })
        .from(dailyTasks)
        .where(
          and(
            eq(dailyTasks.businessId, businessId),
            eq(dailyTasks.boardId, board.id),
            isNull(dailyTasks.archivedAt),
            isNull(dailyTasks.parentTaskId),
          ),
        )
        .groupBy(dailyTasks.columnId);

      const countMap = new Map(countRows.map((c) => [c.columnId, Number(c.count)]));

      return {
        board,
        columns: columns.map((col) => ({
          ...col,
          cardCount: countMap.get(col.id) ?? 0,
        })),
      };
    },
  );

  // POST /boards/:boardId/columns -> add custom column
  app.post<{ Params: { boardId: string } }>(
    "/boards/:boardId/columns",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request, reply) => {
      const parsed = createColumnSchema.safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError(400, "Invalid column payload", "VALIDATION_ERROR");

      const { board } = await assertBoardAccess(request.user, request.params.boardId);
      const existingCols = await db
        .select({ position: taskColumns.position })
        .from(taskColumns)
        .where(eq(taskColumns.boardId, board.id))
        .orderBy(desc(taskColumns.position))
        .limit(1);

      const nextPos = (existingCols[0]?.position ?? -1) + 1;
      const key = parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "col";

      const [col] = await db
        .insert(taskColumns)
        .values({
          id: newId("col"),
          boardId: board.id,
          businessId: request.user.businessId,
          name: parsed.data.name,
          key,
          position: nextPos,
          wipLimit: parsed.data.wipLimit ?? null,
          isDone: parsed.data.isDone,
          color: parsed.data.color,
        })
        .returning();

      return reply.status(201).send({ column: { ...col, cardCount: 0 } });
    },
  );

  // PATCH /boards/:boardId/columns/:colId -> rename / wipLimit / reorder / isDone
  app.patch<{ Params: { boardId: string; colId: string } }>(
    "/boards/:boardId/columns/:colId",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const parsed = updateColumnSchema.safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError(400, "Invalid column update", "VALIDATION_ERROR");

      const { board } = await assertBoardAccess(request.user, request.params.boardId);
      const data = parsed.data;

      const [updated] = await db
        .update(taskColumns)
        .set({
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.position !== undefined ? { position: data.position } : {}),
          ...(data.wipLimit !== undefined ? { wipLimit: data.wipLimit } : {}),
          ...(data.isDone !== undefined ? { isDone: data.isDone } : {}),
          ...(data.color !== undefined ? { color: data.color } : {}),
        })
        .where(and(eq(taskColumns.id, request.params.colId), eq(taskColumns.boardId, board.id)))
        .returning();

      if (!updated) throw new AppError(404, "Column not found", "NOT_FOUND");
      return { column: updated };
    },
  );

  // DELETE /boards/:boardId/columns/:colId -> only if empty
  app.delete<{ Params: { boardId: string; colId: string } }>(
    "/boards/:boardId/columns/:colId",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const { board } = await assertBoardAccess(request.user, request.params.boardId);
      const [hasCards] = await db
        .select({ id: dailyTasks.id })
        .from(dailyTasks)
        .where(and(eq(dailyTasks.columnId, request.params.colId), isNull(dailyTasks.archivedAt)))
        .limit(1);
      if (hasCards) {
        throw new AppError(400, "Move or archive cards in this column before deleting it", "COLUMN_NOT_EMPTY");
      }

      const [deleted] = await db
        .delete(taskColumns)
        .where(and(eq(taskColumns.id, request.params.colId), eq(taskColumns.boardId, board.id)))
        .returning({ id: taskColumns.id });
      if (!deleted) throw new AppError(404, "Column not found", "NOT_FOUND");
      return { ok: true };
    },
  );

  // GET /boards/:id/cards -> cursor-paginated cards for a column
  app.get<{ Params: { id: string } }>(
    "/boards/:id/cards",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const parsed = cardsQuerySchema.safeParse(request.query);
      if (!parsed.success) throw new AppError(400, "Invalid cards query", "VALIDATION_ERROR");

      const { board } = await assertBoardAccess(request.user, request.params.id);
      const q = parsed.data;
      const businessId = request.user.businessId;

      const conditions: SQL[] = [
        eq(dailyTasks.businessId, businessId),
        eq(dailyTasks.boardId, board.id),
        eq(dailyTasks.columnId, q.columnId),
        isNull(dailyTasks.archivedAt),
        isNull(dailyTasks.parentTaskId),
      ];

      if (q.assignee === "unassigned") {
        conditions.push(isNull(dailyTasks.assignedToUserId));
      } else if (q.assignee === "me") {
        conditions.push(eq(dailyTasks.assignedToUserId, request.user.sub));
      } else if (q.assignee) {
        conditions.push(eq(dailyTasks.assignedToUserId, q.assignee));
      }

      if (q.priority) conditions.push(eq(dailyTasks.priority, q.priority));
      if (q.label) conditions.push(sql`${dailyTasks.labels} @> ${JSON.stringify([q.label])}::jsonb`);
      if (q.q) {
        const pattern = `%${q.q.replace(/[\\%_]/g, "\\$&")}%`;
        conditions.push(or(sql`${dailyTasks.title} ilike ${pattern}`, sql`${dailyTasks.description} ilike ${pattern}`)!);
      }
      if (q.due === "overdue") {
        conditions.push(eq(dailyTasks.isOverdue, true));
      } else if (q.due === "today") {
        conditions.push(eq(dailyTasks.taskDate, istToday()));
      } else if (q.due === "week") {
        const now = new Date();
        const weekOut = new Date(now.getTime() + 7 * 86400_000);
        conditions.push(and(gte(dailyTasks.dueAt, now), lte(dailyTasks.dueAt, weekOut))!);
      } else if (q.due === "none") {
        conditions.push(isNull(dailyTasks.dueAt));
      }

      // Keyset cursor: "<position>|<id>"
      if (q.cursor) {
        const sep = q.cursor.indexOf("|");
        if (sep > 0) {
          const cPos = q.cursor.slice(0, sep);
          const cId = q.cursor.slice(sep + 1);
          conditions.push(
            or(
              gt(dailyTasks.position, cPos),
              and(eq(dailyTasks.position, cPos), gt(dailyTasks.id, cId))!,
            )!,
          );
        }
      }

      const rows = await db
        .select({
          task: dailyTasks,
          assigneeName: users.name,
          assigneeEmail: users.email,
          leadName: customers.name,
          leadPhone: customers.handleOrPhone,
        })
        .from(dailyTasks)
        .leftJoin(users, eq(dailyTasks.assignedToUserId, users.id))
        .leftJoin(customers, eq(dailyTasks.leadId, customers.id))
        .where(and(...conditions))
        .orderBy(asc(dailyTasks.position), asc(dailyTasks.id))
        .limit(q.limit + 1);

      const hasMore = rows.length > q.limit;
      const pageRows = hasMore ? rows.slice(0, q.limit) : rows;
      const last = pageRows[pageRows.length - 1];
      const nextCursor = hasMore && last ? `${last.task.position}|${last.task.id}` : null;

      return {
        cards: await hydrateTaskCards(businessId, pageRows),
        nextCursor,
        hasMore,
      };
    },
  );

  // GET /tasks -> scoped flat/calendar list (with team scoping)
  app.get(
    "/tasks",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const parsed = listTasksQuerySchema.safeParse(request.query);
      if (!parsed.success) throw new AppError(400, "Invalid task query", "VALIDATION_ERROR");

      const { assignedToUserId, teamId, boardId, columnId, taskDate, status, priority, limit } = parsed.data;
      const businessId = request.user.businessId;
      const scope = await getVisibleTeamScope(request.user);

      if (teamId && !scope.isFullAccess && !(scope.teamIds ?? []).includes(teamId)) {
        throw new AppError(403, "You do not have access to this team", "FORBIDDEN");
      }

      const conditions: SQL[] = [
        eq(dailyTasks.businessId, businessId),
        isNull(dailyTasks.archivedAt),
        isNull(dailyTasks.parentTaskId),
      ];

      if (request.user.role === "employee") {
        // Employee: tasks assigned to me, OR in teams I belong to
        if ((scope.teamIds ?? []).length > 0) {
          conditions.push(
            or(eq(dailyTasks.assignedToUserId, request.user.sub), inArray(dailyTasks.teamId, scope.teamIds!))!,
          );
        } else {
          conditions.push(eq(dailyTasks.assignedToUserId, request.user.sub));
        }
      } else if (request.user.role === "team_lead") {
        if ((scope.teamIds ?? []).length > 0) {
          conditions.push(
            or(inArray(dailyTasks.teamId, scope.teamIds!), eq(dailyTasks.assignedToUserId, request.user.sub))!,
          );
        } else {
          conditions.push(eq(dailyTasks.assignedToUserId, request.user.sub));
        }
      }

      if (assignedToUserId) conditions.push(eq(dailyTasks.assignedToUserId, assignedToUserId));
      if (teamId) conditions.push(eq(dailyTasks.teamId, teamId));
      if (boardId) conditions.push(eq(dailyTasks.boardId, boardId));
      if (columnId) conditions.push(eq(dailyTasks.columnId, columnId));
      if (taskDate) conditions.push(eq(dailyTasks.taskDate, taskDate));
      if (status) conditions.push(eq(dailyTasks.status, status));
      if (priority) conditions.push(eq(dailyTasks.priority, priority));

      const rows = await db
        .select({
          task: dailyTasks,
          assigneeName: users.name,
          assigneeEmail: users.email,
          leadName: customers.name,
          leadPhone: customers.handleOrPhone,
        })
        .from(dailyTasks)
        .leftJoin(users, eq(dailyTasks.assignedToUserId, users.id))
        .leftJoin(customers, eq(dailyTasks.leadId, customers.id))
        .where(and(...conditions))
        .orderBy(desc(dailyTasks.taskDate), asc(dailyTasks.dueAt), desc(dailyTasks.createdAt))
        .limit(limit);

      return { tasks: await hydrateTaskCards(businessId, rows) };
    },
  );

  // GET /tasks/workload?teamId= -> SQL aggregate per member
  app.get<{ Querystring: { teamId?: string } }>(
    "/tasks/workload",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const businessId = request.user.businessId;
      const scope = await getVisibleTeamScope(request.user);
      const requestedTeamId = request.query.teamId?.trim() || undefined;

      if (requestedTeamId && !scope.isFullAccess && !(scope.teamIds ?? []).includes(requestedTeamId)) {
        throw new AppError(403, "You do not have access to this team", "FORBIDDEN");
      }

      let memberIds: string[] | null = null;
      if (requestedTeamId) {
        memberIds = await getTeamMemberUserIds(businessId, [requestedTeamId]);
      } else if (!scope.isFullAccess) {
        memberIds = await getTeamMemberUserIds(businessId, scope.teamIds ?? []);
        memberIds = Array.from(new Set([...memberIds, request.user.sub]));
      }

      if (memberIds !== null && memberIds.length === 0) {
        return { members: [] };
      }

      const now = new Date();
      const weekEnd = new Date(now.getTime() + 7 * 86400_000);
      const sevenDaysAgo = new Date(now.getTime() - 7 * 86400_000);

      const userConds = [eq(users.businessId, businessId), eq(users.active, true), isNull(users.deletedAt)];
      if (memberIds) userConds.push(inArray(users.id, memberIds));

      const taskConds = [eq(dailyTasks.businessId, businessId), isNull(dailyTasks.archivedAt)];
      if (requestedTeamId) taskConds.push(eq(dailyTasks.teamId, requestedTeamId));
      else if (!scope.isFullAccess && (scope.teamIds ?? []).length > 0) {
        taskConds.push(inArray(dailyTasks.teamId, scope.teamIds!));
      }

      const [userRows, aggRows] = await Promise.all([
        db
          .select({ id: users.id, name: users.name, role: users.role })
          .from(users)
          .where(and(...userConds))
          .orderBy(asc(users.name)),
        db
          .select({
            userId: dailyTasks.assignedToUserId,
            open: sql<number>`count(*) filter (where ${dailyTasks.completedAt} is null)::int`,
            overdue: sql<number>`count(*) filter (where ${dailyTasks.completedAt} is null and ${dailyTasks.isOverdue} = true)::int`,
            dueThisWeek: sql<number>`count(*) filter (where ${dailyTasks.completedAt} is null and ${dailyTasks.dueAt} >= ${now} and ${dailyTasks.dueAt} <= ${weekEnd})::int`,
            completed7d: sql<number>`count(*) filter (where ${dailyTasks.completedAt} >= ${sevenDaysAgo})::int`,
          })
          .from(dailyTasks)
          .where(and(...taskConds))
          .groupBy(dailyTasks.assignedToUserId),
      ]);

      const aggMap = new Map(aggRows.map((a) => [a.userId, a]));

      return {
        members: userRows.map((u) => {
          const a = aggMap.get(u.id);
          return {
            userId: u.id,
            name: u.name,
            role: u.role,
            open: Number(a?.open ?? 0),
            overdue: Number(a?.overdue ?? 0),
            dueThisWeek: Number(a?.dueThisWeek ?? 0),
            completed7d: Number(a?.completed7d ?? 0),
          };
        }),
      };
    },
  );

  // POST /tasks -> create Kanban card
  app.post(
    "/tasks",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request, reply) => {
      const parsed = createTaskSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid task payload", "VALIDATION_ERROR", parsed.error.issues);
      }

      const data = parsed.data;
      const businessId = request.user.businessId;
      const scope = await getVisibleTeamScope(request.user);

      // Employees can only create tasks for themselves
      const assigneeId =
        request.user.role === "employee" ? request.user.sub : (data.assignedToUserId ?? null);

      let boardId = data.boardId;
      let teamId = data.teamId ?? null;
      if (boardId) {
        const { board } = await assertBoardAccess(request.user, boardId);
        teamId = board.teamId ?? teamId;
      } else if (teamId) {
        if (!scope.isFullAccess && !(scope.teamIds ?? []).includes(teamId)) {
          throw new AppError(403, "You do not have access to this team", "FORBIDDEN");
        }
        const [teamBoard] = await db
          .select({ id: taskBoards.id })
          .from(taskBoards)
          .where(and(eq(taskBoards.businessId, businessId), eq(taskBoards.teamId, teamId)));
        boardId = teamBoard?.id ?? (await ensureDefaultBusinessBoard(businessId)).board.id;
      } else if (!scope.isFullAccess && (scope.teamIds ?? []).length > 0) {
        teamId = scope.teamIds![0]!;
        const [teamBoard] = await db
          .select({ id: taskBoards.id })
          .from(taskBoards)
          .where(and(eq(taskBoards.businessId, businessId), eq(taskBoards.teamId, teamId)));
        boardId = teamBoard?.id ?? (await ensureDefaultBusinessBoard(businessId)).board.id;
      } else {
        boardId = (await ensureDefaultBusinessBoard(businessId)).board.id;
      }

      // Resolve columnId (default to "todo" / first non-backlog column)
      const cols = await db
        .select()
        .from(taskColumns)
        .where(and(eq(taskColumns.boardId, boardId), eq(taskColumns.businessId, businessId)))
        .orderBy(asc(taskColumns.position));

      const targetCol =
        (data.columnId ? cols.find((c) => c.id === data.columnId) : undefined) ??
        cols.find((c) => c.key === "todo") ??
        cols[0];

      if (!targetCol) {
        throw new AppError(400, "Target column not found on board", "INVALID_COLUMN");
      }

      // Compute position at end of target column
      const [lastCard] = await db
        .select({ position: dailyTasks.position })
        .from(dailyTasks)
        .where(and(eq(dailyTasks.boardId, boardId), eq(dailyTasks.columnId, targetCol.id), isNull(dailyTasks.archivedAt)))
        .orderBy(desc(dailyTasks.position))
        .limit(1);

      const position = generateKeyBetween(lastCard?.position ?? null, null);
      const dueDate = data.dueAt ? new Date(data.dueAt) : null;
      const now = new Date();
      const isDone = targetCol.isDone;
      const isOverdue = Boolean(!isDone && dueDate && dueDate < now);

      const taskId = newId("tsk");
      const [created] = await db
        .insert(dailyTasks)
        .values({
          id: taskId,
          businessId,
          boardId,
          columnId: targetCol.id,
          position,
          teamId,
          title: data.title,
          description: data.description ?? null,
          assignedToUserId: assigneeId,
          assignedByUserId: request.user.sub,
          reporterId: request.user.sub,
          leadId: data.leadId ?? null,
          parentTaskId: data.parentTaskId ?? null,
          priority: data.priority,
          labels: data.labels ?? [],
          taskDate: data.taskDate ?? istToday(),
          startDate: data.startDate ?? null,
          dueAt: dueDate,
          estimateMinutes: data.estimateMinutes ?? null,
          status: isDone ? "completed" : isOverdue ? "overdue" : targetCol.key === "in_progress" ? "in_progress" : "pending",
          isOverdue,
          completedAt: isDone ? now : null,
        })
        .returning();

      if (!created) throw new AppError(500, "Failed to create task", "INTERNAL_ERROR");

      await Promise.all([
        db.insert(taskActivity).values({
          id: newId("tact"),
          taskId: created.id,
          businessId,
          actorId: request.user.sub,
          action: "created",
          toJson: { columnId: targetCol.id, columnName: targetCol.name, assignedToUserId: assigneeId },
        }),
        db.insert(auditLog).values({
          businessId,
          actorId: request.user.sub,
          actorType: request.user.role === "employee" ? "staff" : "admin",
          action: "task_created",
          targetUserId: assigneeId,
          details: { taskId: created.id, title: created.title, boardId, teamId },
        }),
      ]);

      emitTaskCreated(businessId, {
        taskId: created.id,
        boardId: created.boardId,
        columnId: created.columnId,
        teamId: created.teamId,
        assignedToUserId: created.assignedToUserId,
        position: created.position,
        title: created.title,
      });

      if (assigneeId && assigneeId !== request.user.sub) {
        void notifyTaskEvent({
          businessId,
          userId: assigneeId,
          title: "New Task Assigned",
          body: created.title,
          url: "/tasks",
        }).catch(() => {});
      }

      const [hydrated] = await hydrateTaskCards(businessId, [
        { task: created, assigneeName: null, assigneeEmail: null, leadName: null, leadPhone: null },
      ]);
      return reply.status(201).send({ task: hydrated ?? created });
    },
  );

  // PATCH /tasks/:id -> edit task fields
  app.patch<{ Params: { id: string } }>(
    "/tasks/:id",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const parsed = updateTaskSchema.safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError(400, "Invalid task update payload", "VALIDATION_ERROR");

      const businessId = request.user.businessId;
      const [existing] = await db
        .select()
        .from(dailyTasks)
        .where(and(eq(dailyTasks.id, request.params.id), eq(dailyTasks.businessId, businessId), isNull(dailyTasks.archivedAt)));

      if (!existing) throw new AppError(404, "Task not found", "NOT_FOUND");
      await assertTaskWriteAccess(request.user, existing);

      const data = parsed.data;
      if (request.user.role === "employee" && data.assignedToUserId !== undefined && data.assignedToUserId !== existing.assignedToUserId) {
        throw new AppError(403, "Employees cannot reassign tasks", "FORBIDDEN");
      }

      const updates: Record<string, unknown> = { updatedAt: new Date() };
      if (data.title !== undefined) updates.title = data.title;
      if (data.description !== undefined) updates.description = data.description;
      if (data.assignedToUserId !== undefined) updates.assignedToUserId = data.assignedToUserId;
      if (data.leadId !== undefined) updates.leadId = data.leadId;
      if (data.priority !== undefined) updates.priority = data.priority;
      if (data.labels !== undefined) updates.labels = data.labels;
      if (data.taskDate !== undefined) updates.taskDate = data.taskDate;
      if (data.startDate !== undefined) updates.startDate = data.startDate;
      if (data.estimateMinutes !== undefined) updates.estimateMinutes = data.estimateMinutes;
      if (data.remarks !== undefined) updates.remarks = data.remarks;
      if (data.dueAt !== undefined) {
        const d = data.dueAt ? new Date(data.dueAt) : null;
        updates.dueAt = d;
        updates.isOverdue = Boolean(d && d < new Date() && !existing.completedAt);
      }
      if (data.status !== undefined) {
        updates.status = data.status;
        updates.completedAt = data.status === "completed" ? new Date() : null;
        if (data.status === "completed") updates.isOverdue = false;
      }

      const [updated] = await db
        .update(dailyTasks)
        .set(updates)
        .where(and(eq(dailyTasks.id, existing.id), eq(dailyTasks.businessId, businessId)))
        .returning();

      await Promise.all([
        db.insert(taskActivity).values({
          id: newId("tact"),
          taskId: existing.id,
          businessId,
          actorId: request.user.sub,
          action: "updated",
          toJson: data as Record<string, unknown>,
        }),
        db.insert(auditLog).values({
          businessId,
          actorId: request.user.sub,
          actorType: request.user.role === "employee" ? "staff" : "admin",
          action: "task_updated",
          targetUserId: updated?.assignedToUserId ?? null,
          details: { taskId: existing.id, fields: Object.keys(data) },
        }),
      ]);

      if (updated) {
        emitTaskUpdated(businessId, {
          taskId: updated.id,
          boardId: updated.boardId,
          columnId: updated.columnId,
          teamId: updated.teamId,
          assignedToUserId: updated.assignedToUserId,
          position: updated.position,
          title: updated.title,
        });
        if (
          data.assignedToUserId &&
          data.assignedToUserId !== existing.assignedToUserId &&
          data.assignedToUserId !== request.user.sub
        ) {
          void notifyTaskEvent({
            businessId,
            userId: data.assignedToUserId,
            title: "Task Assigned to You",
            body: updated.title,
            url: "/tasks",
          }).catch(() => {});
        }
      }

      return { task: updated };
    },
  );

  // POST /tasks/:id/move -> { columnId, beforeId?, afterId? }
  app.post<{ Params: { id: string } }>(
    "/tasks/:id/move",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const parsed = moveTaskSchema.safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError(400, "Invalid move payload", "VALIDATION_ERROR");

      const businessId = request.user.businessId;
      const [existing] = await db
        .select()
        .from(dailyTasks)
        .where(and(eq(dailyTasks.id, request.params.id), eq(dailyTasks.businessId, businessId), isNull(dailyTasks.archivedAt)));

      if (!existing) throw new AppError(404, "Task not found", "NOT_FOUND");
      await assertTaskWriteAccess(request.user, existing);

      const { columnId, beforeId, afterId } = parsed.data;
      const [targetCol] = await db
        .select()
        .from(taskColumns)
        .where(and(eq(taskColumns.id, columnId), eq(taskColumns.businessId, businessId)));
      if (!targetCol) throw new AppError(404, "Target column not found", "NOT_FOUND");

      // Lookup neighbor positions (at most 2 single-PK lookups)
      let beforePos: string | null = null;
      let afterPos: string | null = null;
      if (beforeId) {
        const [b] = await db.select({ position: dailyTasks.position }).from(dailyTasks).where(eq(dailyTasks.id, beforeId));
        beforePos = b?.position ?? null;
      }
      if (afterId) {
        const [a] = await db.select({ position: dailyTasks.position }).from(dailyTasks).where(eq(dailyTasks.id, afterId));
        afterPos = a?.position ?? null;
      }
      if (!beforeId && !afterId) {
        // Append to end of target column
        const [last] = await db
          .select({ position: dailyTasks.position })
          .from(dailyTasks)
          .where(and(eq(dailyTasks.boardId, targetCol.boardId), eq(dailyTasks.columnId, targetCol.id), isNull(dailyTasks.archivedAt)))
          .orderBy(desc(dailyTasks.position))
          .limit(1);
        beforePos = last?.position ?? null;
      }

      const newPos = generateKeyBetween(beforePos, afterPos);
      const now = new Date();
      const nextStatus = targetCol.isDone
        ? "completed"
        : existing.isOverdue
          ? "overdue"
          : targetCol.key === "in_progress"
            ? "in_progress"
            : "pending";

      const [updated] = await db
        .update(dailyTasks)
        .set({
          boardId: targetCol.boardId,
          columnId: targetCol.id,
          position: newPos,
          status: nextStatus,
          completedAt: targetCol.isDone ? (existing.completedAt ?? now) : null,
          ...(targetCol.isDone ? { isOverdue: false } : {}),
          updatedAt: now,
        })
        .where(and(eq(dailyTasks.id, existing.id), eq(dailyTasks.businessId, businessId)))
        .returning();

      await db.insert(taskActivity).values({
        id: newId("tact"),
        taskId: existing.id,
        businessId,
        actorId: request.user.sub,
        action: "moved",
        fromJson: { columnId: existing.columnId, position: existing.position },
        toJson: { columnId: targetCol.id, columnName: targetCol.name, position: newPos },
      });

      if (updated) {
        emitTaskMoved(businessId, {
          taskId: updated.id,
          boardId: updated.boardId,
          columnId: updated.columnId,
          fromColumnId: existing.columnId,
          teamId: updated.teamId,
          assignedToUserId: updated.assignedToUserId,
          position: updated.position,
          title: updated.title,
        });
      }

      return { task: updated };
    },
  );

  // POST /tasks/bulk -> cap 100
  app.post(
    "/tasks/bulk",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request) => {
      const parsed = bulkTaskSchema.safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError(400, "Invalid bulk action payload", "VALIDATION_ERROR");

      const { taskIds, action, assignedToUserId, columnId, priority } = parsed.data;
      const businessId = request.user.businessId;
      const scope = await getVisibleTeamScope(request.user);

      const conditions: SQL[] = [
        eq(dailyTasks.businessId, businessId),
        inArray(dailyTasks.id, taskIds),
        isNull(dailyTasks.archivedAt),
      ];
      if (!scope.isFullAccess) {
        conditions.push(inArray(dailyTasks.teamId, scope.teamIds ?? ["__none__"]));
      }

      const now = new Date();
      let setValues: Record<string, unknown> = { updatedAt: now };

      if (action === "assign") {
        setValues.assignedToUserId = assignedToUserId ?? null;
      } else if (action === "archive") {
        setValues.archivedAt = now;
      } else if (action === "priority" && priority) {
        setValues.priority = priority;
      } else if (action === "move" && columnId) {
        const [col] = await db
          .select()
          .from(taskColumns)
          .where(and(eq(taskColumns.id, columnId), eq(taskColumns.businessId, businessId)));
        if (!col) throw new AppError(404, "Target column not found", "NOT_FOUND");
        setValues = {
          ...setValues,
          boardId: col.boardId,
          columnId: col.id,
          status: col.isDone ? "completed" : "in_progress",
          completedAt: col.isDone ? now : null,
        };
      } else {
        throw new AppError(400, "Missing parameters for bulk action", "VALIDATION_ERROR");
      }

      const updated = await db
        .update(dailyTasks)
        .set(setValues)
        .where(and(...conditions))
        .returning({ id: dailyTasks.id });

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: "admin",
        action: `tasks_bulk_${action}`,
        details: { count: updated.length, taskIds: updated.map((u) => u.id) },
      });

      return { updatedCount: updated.length };
    },
  );

  // DELETE /tasks/:id -> soft archive
  app.delete<{ Params: { id: string } }>(
    "/tasks/:id",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const businessId = request.user.businessId;
      const [existing] = await db
        .select()
        .from(dailyTasks)
        .where(and(eq(dailyTasks.id, request.params.id), eq(dailyTasks.businessId, businessId), isNull(dailyTasks.archivedAt)));

      if (!existing) throw new AppError(404, "Task not found", "NOT_FOUND");

      if (request.user.role === "employee" && existing.reporterId !== request.user.sub && existing.assignedToUserId !== request.user.sub) {
        throw new AppError(403, "Forbidden", "FORBIDDEN");
      }
      await assertTaskWriteAccess(request.user, existing);

      await db
        .update(dailyTasks)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(dailyTasks.id, existing.id), eq(dailyTasks.businessId, businessId)));

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role === "employee" ? "staff" : "admin",
        action: "task_archived",
        targetUserId: existing.assignedToUserId,
        details: { taskId: existing.id, title: existing.title },
      });

      emitTaskUpdated(businessId, {
        taskId: existing.id,
        boardId: existing.boardId,
        columnId: existing.columnId,
        teamId: existing.teamId,
        assignedToUserId: existing.assignedToUserId,
        archived: true,
      });

      return { ok: true };
    },
  );

  // ─── Task Details: Comments, Checklist, Subtasks, Activity, Attachments ────

  app.get<{ Params: { id: string } }>(
    "/tasks/:id/comments",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const rows = await db
        .select({
          id: taskComments.id,
          taskId: taskComments.taskId,
          userId: taskComments.userId,
          body: taskComments.body,
          createdAt: taskComments.createdAt,
          userName: users.name,
          userRole: users.role,
        })
        .from(taskComments)
        .leftJoin(users, eq(taskComments.userId, users.id))
        .where(and(eq(taskComments.taskId, request.params.id), eq(taskComments.businessId, request.user.businessId)))
        .orderBy(asc(taskComments.createdAt));
      return { comments: rows };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/tasks/:id/comments",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request, reply) => {
      const bodySchema = z.object({ body: z.string().trim().min(1).max(2000) });
      const parsed = bodySchema.safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError(400, "Comment cannot be empty", "VALIDATION_ERROR");

      const businessId = request.user.businessId;
      const [task] = await db
        .select()
        .from(dailyTasks)
        .where(and(eq(dailyTasks.id, request.params.id), eq(dailyTasks.businessId, businessId)));
      if (!task) throw new AppError(404, "Task not found", "NOT_FOUND");
      await assertTaskWriteAccess(request.user, task);

      const [comment] = await db
        .insert(taskComments)
        .values({
          id: newId("tcmt"),
          taskId: task.id,
          businessId,
          userId: request.user.sub,
          body: parsed.data.body,
        })
        .returning();

      await db.insert(taskActivity).values({
        id: newId("tact"),
        taskId: task.id,
        businessId,
        actorId: request.user.sub,
        action: "commented",
      });

      emitTaskUpdated(businessId, {
        taskId: task.id,
        boardId: task.boardId,
        columnId: task.columnId,
        teamId: task.teamId,
        assignedToUserId: task.assignedToUserId,
      });

      return reply.status(201).send({ comment });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/tasks/:id/checklist",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const items = await db
        .select()
        .from(taskChecklistItems)
        .where(and(eq(taskChecklistItems.taskId, request.params.id), eq(taskChecklistItems.businessId, request.user.businessId)))
        .orderBy(asc(taskChecklistItems.position));
      return { items };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/tasks/:id/checklist",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request, reply) => {
      const parsed = z.object({ text: z.string().trim().min(1).max(300) }).safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError(400, "Checklist item text required", "VALIDATION_ERROR");

      const businessId = request.user.businessId;
      const [task] = await db
        .select()
        .from(dailyTasks)
        .where(and(eq(dailyTasks.id, request.params.id), eq(dailyTasks.businessId, businessId)));
      if (!task) throw new AppError(404, "Task not found", "NOT_FOUND");
      await assertTaskWriteAccess(request.user, task);

      const [last] = await db
        .select({ position: taskChecklistItems.position })
        .from(taskChecklistItems)
        .where(eq(taskChecklistItems.taskId, task.id))
        .orderBy(desc(taskChecklistItems.position))
        .limit(1);

      const [item] = await db
        .insert(taskChecklistItems)
        .values({
          id: newId("tchk"),
          taskId: task.id,
          businessId,
          text: parsed.data.text,
          done: false,
          position: (last?.position ?? -1) + 1,
        })
        .returning();

      return reply.status(201).send({ item });
    },
  );

  app.patch<{ Params: { id: string; itemId: string } }>(
    "/tasks/:id/checklist/:itemId",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const parsed = z.object({ done: z.boolean().optional(), text: z.string().trim().min(1).max(300).optional() }).safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError(400, "Invalid checklist update", "VALIDATION_ERROR");

      const businessId = request.user.businessId;
      const [task] = await db
        .select()
        .from(dailyTasks)
        .where(and(eq(dailyTasks.id, request.params.id), eq(dailyTasks.businessId, businessId)));
      if (!task) throw new AppError(404, "Task not found", "NOT_FOUND");
      await assertTaskWriteAccess(request.user, task);

      const [item] = await db
        .update(taskChecklistItems)
        .set({
          ...(parsed.data.done !== undefined ? { done: parsed.data.done } : {}),
          ...(parsed.data.text !== undefined ? { text: parsed.data.text } : {}),
        })
        .where(and(eq(taskChecklistItems.id, request.params.itemId), eq(taskChecklistItems.taskId, task.id)))
        .returning();

      if (!item) throw new AppError(404, "Checklist item not found", "NOT_FOUND");
      return { item };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/tasks/:id/subtasks",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const subtasks = await db
        .select()
        .from(dailyTasks)
        .where(
          and(
            eq(dailyTasks.parentTaskId, request.params.id),
            eq(dailyTasks.businessId, request.user.businessId),
            isNull(dailyTasks.archivedAt),
          ),
        )
        .orderBy(asc(dailyTasks.createdAt));
      return { subtasks };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/tasks/:id/activity",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const [activity, attachments] = await Promise.all([
        db
          .select({
            id: taskActivity.id,
            action: taskActivity.action,
            fromJson: taskActivity.fromJson,
            toJson: taskActivity.toJson,
            createdAt: taskActivity.createdAt,
            actorName: users.name,
          })
          .from(taskActivity)
          .leftJoin(users, eq(taskActivity.actorId, users.id))
          .where(and(eq(taskActivity.taskId, request.params.id), eq(taskActivity.businessId, request.user.businessId)))
          .orderBy(desc(taskActivity.createdAt))
          .limit(50),
        db
          .select()
          .from(taskAttachments)
          .where(and(eq(taskAttachments.taskId, request.params.id), eq(taskAttachments.businessId, request.user.businessId))),
      ]);
      return { activity, attachments };
    },
  );
};
