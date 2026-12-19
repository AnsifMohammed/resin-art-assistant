import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/index.ts";
import { escalations } from "../db/schema.ts";
import { AppError } from "./errors.ts";

/**
 * Staff may reply to or resolve a conversation only while its open escalation
 * is assigned to them. An open but unassigned escalation must be claimed first
 * (POST /escalations/:id/claim). Reading is broader: see GET /conversations/:id.
 */
export async function assertStaffCanAct(
  businessId: string,
  userId: string,
  conversationId: string,
): Promise<void> {
  const open = await db
    .select({ id: escalations.id, assignedToUserId: escalations.assignedToUserId })
    .from(escalations)
    .where(
      and(
        eq(escalations.conversationId, conversationId),
        eq(escalations.businessId, businessId),
        isNull(escalations.resolvedAt),
      ),
    );

  if (open.some((e) => e.assignedToUserId === userId)) return;
  if (open.some((e) => e.assignedToUserId === null)) {
    throw new AppError(403, "Pick up this escalation first", "CLAIM_REQUIRED");
  }
  throw new AppError(403, "Not assigned to you", "FORBIDDEN");
}
