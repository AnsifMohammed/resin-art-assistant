import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { and, eq, isNull, or } from "drizzle-orm";
import { BACKEND_ROOT } from "../config.ts";
import { db } from "../db/index.ts";
import { auditLog, conversations, customers, escalations, users } from "../db/schema.ts";
import { AppError } from "../lib/errors.ts";
import { MAX_RESUME_BYTES, sanitizeDisplayFilename, validateResumeFile, type ResumeExt } from "../lib/resumeUpload.ts";
import { authenticate, type JwtPayload } from "../middleware/authenticate.ts";
import { requireStaffOrAdmin } from "../middleware/requireStaffOrAdmin.ts";
import { requireTeamLeadOrAbove } from "../middleware/requireTeamLeadOrAbove.ts";
import { emitCustomerUpdated } from "../realtime/events.ts";
import { uploadBufferToCloudinary } from "../services/cloudinary.ts";

const LOCAL_RESUMES_ROOT = resolve(BACKEND_ROOT, "uploads", "resumes");

function isCloudinaryConfigured(): boolean {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET,
  );
}

async function assertCanAccessCustomerResume(
  user: JwtPayload,
  customer: typeof customers.$inferSelect,
): Promise<void> {
  if (user.role === "super_admin" || user.role === "hr_manager") return;
  if (user.role === "team_lead") {
    if (!customer.assignedToUserId || customer.assignedToUserId === user.sub) return;
    const [assignee] = await db
      .select({ role: users.role })
      .from(users)
      .where(and(eq(users.id, customer.assignedToUserId), eq(users.businessId, user.businessId)));
    if (assignee?.role === "employee") return;
    throw new AppError(403, "Not allowed to access this candidate's resume", "FORBIDDEN");
  }
  // employee: assigned candidate OR open escalation assigned to them / unassigned
  if (customer.assignedToUserId === user.sub) return;
  const [conv] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.customerId, customer.id), eq(conversations.businessId, user.businessId)))
    .limit(1);
  if (conv) {
    const [openEsc] = await db
      .select({ id: escalations.id })
      .from(escalations)
      .where(
        and(
          eq(escalations.conversationId, conv.id),
          eq(escalations.businessId, user.businessId),
          isNull(escalations.resolvedAt),
          or(eq(escalations.assignedToUserId, user.sub), isNull(escalations.assignedToUserId)),
        ),
      )
      .limit(1);
    if (openEsc) return;
  }
  throw new AppError(403, "Not allowed to access this candidate's resume", "FORBIDDEN");
}

function safeLocalPath(businessId: string, storageFilename: string): string {
  const safeBiz = businessId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeFile = storageFilename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const target = resolve(LOCAL_RESUMES_ROOT, safeBiz, safeFile);
  if (!target.startsWith(LOCAL_RESUMES_ROOT)) {
    throw new AppError(400, "Invalid storage path", "INVALID_PATH");
  }
  return target;
}

export const resumeRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // POST /customers/:id/resume - Upload PDF/DOC/DOCX resume for a candidate
  app.post<{ Params: { id: string } }>(
    "/customers/:id/resume",
    { preHandler: [authenticate, requireTeamLeadOrAbove] },
    async (request, reply) => {
      const businessId = request.user.businessId;
      const [cust] = await db
        .select()
        .from(customers)
        .where(and(eq(customers.id, request.params.id), eq(customers.businessId, businessId)));
      if (!cust) {
        throw new AppError(404, "Candidate not found", "NOT_FOUND");
      }
      await assertCanAccessCustomerResume(request.user, cust);

      const filePart = await request.file({ limits: { fileSize: MAX_RESUME_BYTES } });
      if (!filePart) {
        throw new AppError(400, "No resume file uploaded", "VALIDATION_ERROR");
      }

      const buffer = await filePart.toBuffer();
      const validated = validateResumeFile({
        filename: filePart.filename,
        mimetype: filePart.mimetype,
        buffer,
        truncated: filePart.file.truncated,
      });

      let storedUrl: string;
      if (isCloudinaryConfigured()) {
        const uploaded = await uploadBufferToCloudinary({
          buffer,
          filename: validated.storageFilename,
          mimetype: validated.mimeType,
          folder: `knowvya/resumes/${businessId}`,
        });
        storedUrl = uploaded.secureUrl || uploaded.url;
      } else {
        const diskPath = safeLocalPath(businessId, validated.storageFilename);
        await mkdir(join(LOCAL_RESUMES_ROOT, businessId.replace(/[^a-zA-Z0-9_-]/g, "_")), {
          recursive: true,
        });
        await writeFile(diskPath, buffer);
        storedUrl = `local://resumes/${validated.storageFilename}`;
      }

      await db
        .update(customers)
        .set({
          resumeUrl: storedUrl,
          resumeFileName: validated.displayName,
          resumeMimeType: validated.mimeType,
          resumeSizeBytes: validated.sizeBytes,
        })
        .where(and(eq(customers.id, cust.id), eq(customers.businessId, businessId)));

      await db.insert(auditLog).values({
        businessId,
        actorId: request.user.sub,
        actorType: request.user.role,
        action: "resume_uploaded",
        details: {
          customerId: cust.id,
          fileName: validated.displayName,
          mimeType: validated.mimeType,
          sizeBytes: validated.sizeBytes,
        },
      });

      emitCustomerUpdated(businessId, { customerId: cust.id });

      return reply.status(201).send({
        ok: true,
        resume: {
          customerId: cust.id,
          url: storedUrl,
          downloadPath: `/customers/${cust.id}/resume`,
          fileName: validated.displayName,
          mimeType: validated.mimeType,
          sizeBytes: validated.sizeBytes,
        },
      });
    },
  );

  // GET /customers/:id/resume - Role-gated view/download of a candidate's resume
  app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    "/customers/:id/resume",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request, reply) => {
      const businessId = request.user.businessId;
      const [cust] = await db
        .select()
        .from(customers)
        .where(and(eq(customers.id, request.params.id), eq(customers.businessId, businessId)));
      if (!cust) {
        throw new AppError(404, "Candidate not found", "NOT_FOUND");
      }
      await assertCanAccessCustomerResume(request.user, cust);

      if (!cust.resumeUrl) {
        throw new AppError(404, "No resume uploaded for this candidate", "RESUME_NOT_FOUND");
      }

      const extFromUrl = (cust.resumeUrl.split("?")[0]?.split(".").pop()?.toLowerCase() ?? "pdf") as ResumeExt;
      const safeExt: ResumeExt = extFromUrl === "doc" || extFromUrl === "docx" ? extFromUrl : "pdf";
      const fileName = sanitizeDisplayFilename(cust.resumeFileName ?? undefined, safeExt);
      const mimeType = cust.resumeMimeType ?? "application/pdf";
      const disposition = request.query?.download === "1" ? "attachment" : "inline";

      reply
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Type", mimeType)
        .header("Content-Disposition", `${disposition}; filename="${fileName.replace(/"/g, "")}"`);

      if (cust.resumeUrl.startsWith("local://resumes/")) {
        const storageFilename = cust.resumeUrl.slice("local://resumes/".length);
        const diskPath = safeLocalPath(businessId, storageFilename);
        const bytes = await readFile(diskPath).catch(() => null);
        if (!bytes) {
          throw new AppError(404, "Stored resume file not found", "RESUME_NOT_FOUND");
        }
        return reply.send(bytes);
      }

      if (cust.resumeUrl.startsWith("https://")) {
        const upstream = await fetch(cust.resumeUrl);
        if (!upstream.ok) {
          throw new AppError(502, "Failed to retrieve stored resume", "RESUME_FETCH_FAILED");
        }
        const ab = await upstream.arrayBuffer();
        return reply.send(Buffer.from(ab));
      }

      throw new AppError(404, "Unsupported resume storage location", "RESUME_NOT_FOUND");
    },
  );
};
