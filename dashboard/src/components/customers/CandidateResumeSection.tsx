import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Download, Eye, FileText, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { openOrDownloadCustomerResume, uploadCustomerResume } from "../../api/customers.ts";
import { queryKeys } from "../../lib/queryKeys.ts";
import type { Customer } from "../../types/index.ts";

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXT = /\.(pdf|doc|docx)$/i;

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function CandidateResumeSection({
  customer,
  canUpload = true,
}: {
  customer: Pick<
    Customer,
    "id" | "resumeUrl" | "resumeFileName" | "resumeMimeType" | "resumeSizeBytes"
  >;
  canUpload?: boolean;
}) {
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [loadingAction, setLoadingAction] = useState<"view" | "download" | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    if (!ALLOWED_EXT.test(file.name)) {
      toast.error("Unsupported file type", {
        description: "Please upload a PDF, DOC, or DOCX resume.",
      });
      return;
    }
    if (file.size > MAX_BYTES) {
      toast.error("File too large", {
        description: "Maximum resume file size is 10 MB.",
      });
      return;
    }

    setUploading(true);
    try {
      const res = await uploadCustomerResume(customer.id, file);
      toast.success("Resume uploaded", { description: res.resume.fileName });
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.customers.all }),
        qc.invalidateQueries({ queryKey: queryKeys.conversations.all }),
      ]);
    } catch (err) {
      toast.error("Resume upload failed", {
        description: err instanceof Error ? err.message : "Could not upload resume",
      });
    } finally {
      setUploading(false);
    }
  };

  const handleAccess = async (mode: "view" | "download") => {
    setLoadingAction(mode);
    try {
      await openOrDownloadCustomerResume(customer.id, mode, customer.resumeFileName);
    } catch (err) {
      toast.error("Couldn't open resume", {
        description: err instanceof Error ? err.message : "Access denied or file unavailable",
      });
    } finally {
      setLoadingAction(null);
    }
  };

  return (
    <div className="space-y-2 p-3 rounded-lg border border-border bg-surface-muted/50">
      <div className="flex items-center justify-between gap-2">
        <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Resume / CV</p>
        {canUpload && (
          <>
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-11 font-semibold text-text hover:bg-surface-muted cursor-pointer disabled:opacity-50"
            >
              {uploading ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Upload className="w-3 h-3 text-primary" />
              )}
              <span>{uploading ? "Uploading…" : customer.resumeUrl ? "Replace" : "Upload PDF/DOC"}</span>
            </button>
          </>
        )}
      </div>

      {customer.resumeUrl ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-surface p-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-md bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <FileText className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <p className="text-12 font-semibold text-text truncate">
                {customer.resumeFileName || "Candidate Resume"}
              </p>
              {customer.resumeSizeBytes ? (
                <p className="text-[10px] text-text-muted">{formatBytes(customer.resumeSizeBytes)}</p>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleAccess("view")}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-muted px-2 py-1 text-11 font-semibold text-text hover:bg-surface cursor-pointer disabled:opacity-50"
              title="View resume"
            >
              {loadingAction === "view" ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Eye className="w-3 h-3" />
              )}
              <span>View</span>
            </button>
            <button
              type="button"
              disabled={loadingAction !== null}
              onClick={() => void handleAccess("download")}
              className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-11 font-semibold text-primary-text hover:bg-primary/20 cursor-pointer disabled:opacity-50"
              title="Download resume"
            >
              {loadingAction === "download" ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Download className="w-3 h-3" />
              )}
              <span>Download</span>
            </button>
          </div>
        </div>
      ) : (
        <p className="text-11 text-text-muted">No resume uploaded yet (PDF, DOC, DOCX up to 10 MB).</p>
      )}
    </div>
  );
}
