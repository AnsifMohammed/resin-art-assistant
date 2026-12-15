import type { FastifyReply, FastifyRequest } from "fastify";
import { requireAuthenticated } from "./requireAuthenticated.ts";

export async function requireStaffOrAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  return requireAuthenticated(request, reply);
}
