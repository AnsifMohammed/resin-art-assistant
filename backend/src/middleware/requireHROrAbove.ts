import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "../lib/errors.ts";

export async function requireHROrAbove(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (!request.user || (request.user.role !== "super_admin" && request.user.role !== "hr_manager")) {
    throw new AppError(403, "HR Manager or Super Admin access required", "FORBIDDEN");
  }
}
