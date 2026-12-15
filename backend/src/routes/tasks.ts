import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.ts";
import { auditLog, customers, dailyTasks, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireAuthenticated } from "../middleware/requireAuthenticated.ts";
import { requireTeamLeadOrAbove } from "../middleware/requireTeamLeadOrAbove.ts";

const listTasksQuerySchema = z.object({
  assignedToUserId: z.string().optional(),
  taskDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(["pending", "in_progress", "completed", "overdue"]).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
});

const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional().nullable(),
  assignedToUserId: z.string().min(1),
  leadId: z.string().optional().nullable(),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  taskDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dueAt: z.string().datetime().optional().nullable(),
});

const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional().nullable(),
  assignedToUserId: z.string().min(1).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  taskDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueAt: z.string().datetime().optional().nullable(),
  status: z.enum(["pending", "in_progress", "completed"]).optional(),
  remarks: z.string().trim().max(1000).optional().nullable(),
});

export const taskRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // GET /tasks - Employees see own tasks; managers see all
  app.get(
    "/tasks",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const parsed = listTasksQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        throw new AppError(400, "Invalid task query", "VALIDATION_ERROR");
      }

      const { assignedToUserId, taskDate, status, priority } = parsed.data;
      const isManager = request.user.role !== "employee";
      const conditions = [eq(dailyTasks.businessId, request.user.businessId)];

      if (!isManager) {
        conditions.push(eq(dailyTasks.assignedToUserId, request.user.sub));
      } else if (assignedToUserId) {
        conditions.push(eq(dailyTasks.assignedToUserId, assignedToUserId));
      }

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
        .limit(200);

      return {
        tasks: rows.map((r) => ({
          ...r.task,
          assigneeName: r.assigneeName ?? "Team Member",
          assigneeEmail: r.assigneeEmail ?? "",
          leadName: r.leadName ?? null,
          leadPhone: r.leadPhone ?? null,
        })),
      };
    },
  );

  // POST /tasks - Create daily task (Team Lead / HR / Super Admin)
  app.post(
    "/tasks",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request, reply) => {
      const parsed = createTaskSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid task payload", "VALIDATION_ERROR");
      }

      const data = parsed.data;
      const businessId = request.user.businessId;

      const [created] = await db
        .insert(dailyTasks)
        .values({
          businessId,
          title: data.title,
          description: data.description ?? null,
          assignedToUserId: data.assignedToUserId,
          assignedByUserId: request.user.sub,
          leadId: data.leadId ?? null,
          priority: data.priority,
          taskDate: data.taskDate,
          dueAt: data.dueAt ? new Date(data.dueAt) : null,
          status: "pending",
        })
        .returning();

      if (!created) throw new AppError(500, "Failed to create task", "INTERNAL_ERROR");

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "task_created",
        targetUserId: data.assignedToUserId,
        details: { taskId: created.id, title: created.title, priority: created.priority },
      });

      return reply.status(201).send({ task: created });
    },
  );

  // PATCH /tasks/:id - Update task status / remarks / details
  app.patch<{ Params: { id: string } }>(
    "/tasks/:id",
    { preHandler: [authenticate, requireAuthenticated] },
    async (request) => {
      const parsed = updateTaskSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw new AppError(400, "Invalid task update payload", "VALIDATION_ERROR");
      }

      const businessId = request.user.businessId;
      const [existing] = await db
        .select()
        .from(dailyTasks)
        .where(and(eq(dailyTasks.id, request.params.id), eq(dailyTasks.businessId, businessId)));

      if (!existing) throw new AppError(404, "Task not found", "NOT_FOUND");

      if (request.user.role === "employee" && existing.assignedToUserId !== request.user.sub) {
        throw new AppError(403, "You can only update your own tasks", "FORBIDDEN");
      }

      const data = parsed.data;
      const patch: Record<string, unknown> = {};
      if (data.status !== undefined) {
        patch.status = data.status;
        patch.completedAt = data.status === "completed" ? new Date() : null;
      }
      if (data.remarks !== undefined) patch.remarks = data.remarks;

      if (request.user.role !== "employee") {
        if (data.title !== undefined) patch.title = data.title;
        if (data.description !== undefined) patch.description = data.description;
        if (data.assignedToUserId !== undefined) patch.assignedToUserId = data.assignedToUserId;
        if (data.priority !== undefined) patch.priority = data.priority;
        if (data.taskDate !== undefined) patch.taskDate = data.taskDate;
        if (data.dueAt !== undefined) patch.dueAt = data.dueAt ? new Date(data.dueAt) : null;
      }

      if (Object.keys(patch).length === 0) {
        return { task: existing };
      }

      const [updated] = await db
        .update(dailyTasks)
        .set(patch)
        .where(and(eq(dailyTasks.id, existing.id), eq(dailyTasks.businessId, businessId)))
        .returning();

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "task_updated",
        targetUserId: updated?.assignedToUserId ?? existing.assignedToUserId,
        details: { taskId: existing.id, fields: Object.keys(patch), status: updated?.status },
      });

      return { task: updated };
    },
  );

  // DELETE /tasks/:id - Delete a task (Team Lead / HR / Super Admin)
  app.delete<{ Params: { id: string } }>(
    "/tasks/:id",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request, reply) => {
      const businessId = request.user.businessId;
      const [deleted] = await db
        .delete(dailyTasks)
        .where(and(eq(dailyTasks.id, request.params.id), eq(dailyTasks.businessId, businessId)))
        .returning({ id: dailyTasks.id, title: dailyTasks.title, assignedToUserId: dailyTasks.assignedToUserId });

      if (!deleted) throw new AppError(404, "Task not found", "NOT_FOUND");

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "task_deleted",
        targetUserId: deleted.assignedToUserId,
        details: { taskId: deleted.id, title: deleted.title },
      });

      return reply.status(204).send();
    },
  );
};
