import { extname } from "node:path";
import { nanoid } from "nanoid";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { AppError } from "../lib/errors.ts";
import { authenticate } from "../middleware/authenticate.ts";
import { requireStaffOrAdmin } from "../middleware/requireStaffOrAdmin.ts";
import { uploadBufferToCloudinary } from "../services/cloudinary.ts";

const MAX_MEDIA_BYTES = 20 * 1024 * 1024; // 20 MB
const BLOCKED_EXTENSIONS = new Set([
  ".html", ".htm", ".svg", ".js", ".mjs", ".cjs", ".exe", ".bat", ".cmd", ".sh", ".php", ".jsp",
]);

export const mediaRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // POST /upload/media - Authenticated media upload for inbox attachments
  app.post(
    "/upload/media",
    { preHandler: [authenticate, requireStaffOrAdmin] },
    async (request, reply) => {
      const data = await request.file({ limits: { fileSize: MAX_MEDIA_BYTES } });
      if (!data) {
        throw new AppError(400, "No file uploaded", "VALIDATION_ERROR");
      }

      const ext = extname(data.filename ?? "").toLowerCase();
      if (BLOCKED_EXTENSIONS.has(ext) || data.mimetype === "text/html" || data.mimetype === "image/svg+xml") {
        throw new AppError(400, "This file type is not allowed for security reasons", "INVALID_FILE_TYPE");
      }

      const buffer = await data.toBuffer();
      if (data.file.truncated || buffer.length > MAX_MEDIA_BYTES) {
        throw new AppError(413, "File exceeds the 20 MB limit", "FILE_TOO_LARGE");
      }
      if (buffer.length === 0) {
        throw new AppError(400, "Uploaded file is empty", "VALIDATION_ERROR");
      }

      const safeExt = ext.replace(/[^a-z0-9.]/g, "") || ".bin";
      const safeFilename = `media-${nanoid(16)}${safeExt}`;
      const businessId = request.user.businessId;
      const folder = `knowvya/conversations/${businessId}`;

      const uploadResult = await uploadBufferToCloudinary({
        buffer,
        filename: safeFilename,
        mimetype: data.mimetype,
        folder,
      });

      return reply.status(201).send(uploadResult);
    },
  );
};
