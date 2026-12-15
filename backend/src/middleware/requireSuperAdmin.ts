import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "../lib/errors.ts";

export async function requireSuperAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (!request.user || request.user.role !== "super_admin") {
    throw new AppError(403, "Super Admin access required", "FORBIDDEN");
  }
}
