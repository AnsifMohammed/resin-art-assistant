import { and, eq, inArray, lt } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { auditLog, dailyTasks } from "../../db/schema.ts";
import { logger } from "../../lib/logger.ts";

/** Mark past-due pending/in_progress tasks as overdue every 30 minutes. */
export async function checkOverdueTasks(): Promise<number> {
  const now = new Date();
  const overdue = await db
    .update(dailyTasks)
    .set({ status: "overdue" })
    .where(
      and(
        inArray(dailyTasks.status, ["pending", "in_progress"]),
        lt(dailyTasks.dueAt, now),
      ),
    )
    .returning({
      id: dailyTasks.id,
      businessId: dailyTasks.businessId,
      assignedToUserId: dailyTasks.assignedToUserId,
      title: dailyTasks.title,
    });

  for (const t of overdue) {
    try {
      await db.insert(auditLog).values({
        businessId: t.businessId,
        actorType: "system",
        action: "task_marked_overdue",
        targetUserId: t.assignedToUserId,
        details: { taskId: t.id, title: t.title },
      });
    } catch (err) {
      logger.error({ err, taskId: t.id }, "Failed logging overdue task");
    }
  }

  return overdue.length;
}
