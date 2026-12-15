import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "../lib/errors.ts";

export async function requireTeamLeadOrAbove(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (
    !request.user ||
    (request.user.role !== "super_admin" &&
      request.user.role !== "hr_manager" &&
      request.user.role !== "team_lead")
  ) {
    throw new AppError(403, "Team Lead, HR Manager, or Super Admin access required", "FORBIDDEN");
  }
}
