import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { auditLog, dailyTasks, taskActivity, taskColumns } from "../../db/schema.ts";
import { newId } from "../../lib/kanban.ts";
import { logger } from "../../lib/logger.ts";
import { emitTaskUpdated } from "../../realtime/events.ts";
import { notifyTaskEvent } from "../../services/notify.ts";

/** Batch-mark past-due non-done, non-archived tasks as overdue every 30 minutes. */
export async function checkOverdueTasks(): Promise<number> {
  const now = new Date();
  const doneCols = await db
    .select({ id: taskColumns.id })
    .from(taskColumns)
    .where(eq(taskColumns.isDone, true));
  const doneColIds = doneCols.map((c) => c.id);

  // Batch update in a single SQL statement (no per-row updates).
  const overdue = await db
    .update(dailyTasks)
    .set({ isOverdue: true, status: "overdue", updatedAt: now })
    .where(
      and(
        eq(dailyTasks.isOverdue, false),
        isNull(dailyTasks.archivedAt),
        isNull(dailyTasks.completedAt),
        lt(dailyTasks.dueAt, now),
        inArray(dailyTasks.status, ["pending", "in_progress"]),
      ),
    )
    .returning({
      id: dailyTasks.id,
      businessId: dailyTasks.businessId,
      boardId: dailyTasks.boardId,
      columnId: dailyTasks.columnId,
      teamId: dailyTasks.teamId,
      assignedToUserId: dailyTasks.assignedToUserId,
      title: dailyTasks.title,
    });

  // Skip tasks already sitting in an is_done column (edge case if status wasn't synced)
  const filtered = doneColIds.length
    ? overdue.filter((t) => !t.columnId || !doneColIds.includes(t.columnId))
    : overdue;

  if (filtered.length === 0) return 0;

  try {
    await db.insert(auditLog).values(
      filtered.map((t) => ({
        businessId: t.businessId,
        actorType: "system" as const,
        action: "task_marked_overdue",
        targetUserId: t.assignedToUserId,
        details: { taskId: t.id, title: t.title },
      })),
    );
    await db.insert(taskActivity).values(
      filtered.map((t) => ({
        id: newId("tact"),
        taskId: t.id,
        businessId: t.businessId,
        actorId: null,
        action: "marked_overdue",
        fromJson: { isOverdue: false },
        toJson: { isOverdue: true },
      })),
    );
  } catch (err) {
    logger.error({ err, count: filtered.length }, "Failed batch-logging overdue tasks");
  }

  for (const t of filtered) {
    emitTaskUpdated(t.businessId, {
      taskId: t.id,
      boardId: t.boardId,
      columnId: t.columnId,
      teamId: t.teamId,
      assignedToUserId: t.assignedToUserId,
      title: t.title,
    });
    if (t.assignedToUserId) {
      void notifyTaskEvent({
        businessId: t.businessId,
        userId: t.assignedToUserId,
        title: "Task Overdue",
        body: t.title,
        url: "/tasks",
      }).catch(() => {});
    }
  }

  return filtered.length;
}
