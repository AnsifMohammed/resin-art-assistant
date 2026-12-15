import type { FastifyReply, FastifyRequest } from "fastify";
import { requireHROrAbove } from "./requireHROrAbove.ts";

export async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  return requireHROrAbove(request, reply);
}
