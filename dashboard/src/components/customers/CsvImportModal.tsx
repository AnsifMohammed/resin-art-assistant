import { useState } from "react";
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import {
  downloadCandidatesCsvTemplate,
  previewImportCustomers,
  type ImportLeadsResponse,
  type ImportPreviewResponse,
  type ImportPreviewRowInput,
} from "../../api/customers.ts";
import { useImportCustomers } from "../../hooks/useCustomers.ts";
import { Modal } from "../ui/Modal.tsx";

/** RFC-4180 aware CSV line parser (handles quoted commas and escaped quotes). */
function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field.trim());
        field = "";
      } else if (ch === "\r" && next === "\n") {
        row.push(field.trim());
        if (row.some((c) => c !== "")) rows.push(row);
        row = [];
        field = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        row.push(field.trim());
        if (row.some((c) => c !== "")) rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  row.push(field.trim());
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

function parseCsvToPreviewRows(csvText: string): ImportPreviewRowInput[] {
  const table = parseCsvLines(csvText);
  if (table.length === 0) return [];

  const first = table[0]!.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const hasHeader =
    first.includes("name") ||
    first.includes("handleorphone") ||
    first.includes("phone") ||
    first.includes("handle");

  const dataRows = hasHeader ? table.slice(1) : table;
  const idxOf = (keys: string[], fallbackIdx: number) => {
    if (!hasHeader) return fallbackIdx;
    const found = first.findIndex((h) => keys.includes(h));
    return found >= 0 ? found : -1;
  };

  const iName = idxOf(["name", "fullname", "candidatename"], 0);
  const iPhone = idxOf(["handleorphone", "phone", "mobile", "handle", "whatsapp"], 1);
  const iChannel = idxOf(["channel"], -1);
  const iRole = idxOf(["roleapplied", "role", "position", "jobtitle"], -1);
  const iSource = idxOf(["source"], -1);
  const iCity = idxOf(["city", "location"], 2);
  const iExp = idxOf(["experienceyears", "experience", "exp"], 3);
  const iSkills = idxOf(["skills"], 4);
  const iNotes = idxOf(["notes", "note", "remarks"], 5);

  return dataRows.map((cols) => ({
    name: iName >= 0 ? (cols[iName] ?? "") : "",
    handleOrPhone: iPhone >= 0 ? (cols[iPhone] ?? "") : "",
    channel: iChannel >= 0 && cols[iChannel] ? cols[iChannel] : "whatsapp",
    roleApplied: iRole >= 0 ? (cols[iRole] || null) : null,
    source: iSource >= 0 ? (cols[iSource] || null) : "csv_import",
    city: iCity >= 0 ? (cols[iCity] || null) : null,
    experienceYears: iExp >= 0 ? (cols[iExp] || null) : null,
    skills: iSkills >= 0 ? (cols[iSkills] ?? "") : "",
    notes: iNotes >= 0 ? (cols[iNotes] || null) : null,
  }));
}

export function CsvImportModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const importLeads = useImportCustomers();
  const [csvText, setCsvText] = useState("");
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [summary, setSummary] = useState<ImportLeadsResponse | null>(null);
  const [downloadingTpl, setDownloadingTpl] = useState(false);

  const resetAll = () => {
    setCsvText("");
    setPreview(null);
    setSummary(null);
  };

  const handleClose = () => {
    resetAll();
    onClose();
  };

  const handleDownloadTemplate = async () => {
    setDownloadingTpl(true);
    try {
      await downloadCandidatesCsvTemplate();
    } catch (err) {
      toast.error("Couldn't download template", {
        description: err instanceof Error ? err.message : "Failed to download",
      });
    } finally {
      setDownloadingTpl(false);
    }
  };

  const handlePreview = async () => {
    const parsed = parseCsvToPreviewRows(csvText);
    if (parsed.length === 0) {
      toast.error("Paste CSV rows or upload a CSV file first");
      return;
    }
    setPreviewing(true);
    setSummary(null);
    try {
      const res = await previewImportCustomers(parsed);
      setPreview(res);
    } catch (err) {
      toast.error("Validation preview failed", {
        description: err instanceof Error ? err.message : "Check CSV format",
      });
    } finally {
      setPreviewing(false);
    }
  };

  const handleConfirmImport = () => {
    if (!preview) return;
    const validLeads = preview.rows
      .filter((r) => r.status === "valid")
      .map((r) => ({
        name: r.data.name,
        handleOrPhone: r.data.handleOrPhone,
        channel: r.data.channel,
        roleApplied: r.data.roleApplied,
        source: r.data.source ?? "csv_import",
        city: r.data.city,
        experienceYears: r.data.experienceYears,
        skills: r.data.skills,
        notes: r.data.notes,
      }));

    if (validLeads.length === 0) {
      toast.error("No valid non-duplicate rows to import");
      return;
    }

    importLeads.mutate(validLeads, {
      onSuccess: (res) => {
        setSummary(res);
        toast.success(`Imported ${res.createdCount ?? res.created} candidates`, {
          description:
            res.skippedDuplicates > 0
              ? `${res.skippedDuplicates} duplicates skipped`
              : undefined,
        });
      },
      onError: (err) => toast.error("Import failed", { description: err.message }),
    });
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Import Candidates (CSV)"
      className="sm:max-w-2xl"
    >
      <div className="space-y-4">
        {/* Step 0: Template & Instructions */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-muted/60 p-3">
          <div className="flex items-center gap-2 text-12 text-text-muted">
            <FileSpreadsheet className="w-4 h-4 text-primary shrink-0" />
            <span>
              Columns: <code className="text-text">name,handleOrPhone,channel,roleApplied,source,city,experienceYears,skills,notes</code>
            </span>
          </div>
          <button
            type="button"
            disabled={downloadingTpl}
            onClick={() => void handleDownloadTemplate()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-11 font-semibold text-text hover:bg-surface-muted cursor-pointer disabled:opacity-50"
          >
            {downloadingTpl ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5 text-primary" />}
            <span>Download Template</span>
          </button>
        </div>

        {/* Summary View */}
        {summary ? (
          <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
            <div className="flex items-center gap-2 text-14 font-bold text-text">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              <span>Import Complete</span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg border border-border bg-surface p-2.5">
                <p className="text-18 font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                  {summary.createdCount ?? summary.created}
                </p>
                <p className="text-11 text-text-muted">Imported</p>
              </div>
              <div className="rounded-lg border border-border bg-surface p-2.5">
                <p className="text-18 font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                  {summary.skippedDuplicates + (preview?.duplicateCount ?? 0)}
                </p>
                <p className="text-11 text-text-muted">Duplicates Skipped</p>
              </div>
              <div className="rounded-lg border border-border bg-surface p-2.5">
                <p className="text-18 font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                  {summary.errors.length + (preview?.errorCount ?? 0)}
                </p>
                <p className="text-11 text-text-muted">Row Errors</p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetAll}
                className="px-3.5 py-2 rounded-lg border border-border bg-surface text-12 font-semibold text-text cursor-pointer"
              >
                Import Another File
              </button>
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-12 font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        ) : !preview ? (
          /* Step 1: Upload / Paste CSV */
          <>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void file.text().then((txt) => setCsvText(txt));
              }}
              className="block w-full text-12 text-text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-border file:text-12 file:font-semibold file:bg-surface-muted file:text-text cursor-pointer"
            />
            <textarea
              rows={7}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={
                'name,handleOrPhone,channel,roleApplied,source,city,experienceYears,skills,notes\nPriya Nair,919876543210,whatsapp,Full Stack Developer,LinkedIn,Coimbatore,3,"React;Node.js",Immediate joiner'
              }
              className="w-full px-3 py-2 rounded-lg border border-border bg-surface font-mono text-11 text-text"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={handleClose}
                className="px-3.5 py-2 rounded-lg border border-border bg-surface text-12 font-semibold text-text cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={previewing || !csvText.trim()}
                onClick={() => void handlePreview()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-12 font-semibold cursor-pointer disabled:opacity-50"
              >
                {previewing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                <span>{previewing ? "Validating…" : "Validate & Preview"}</span>
              </button>
            </div>
          </>
        ) : (
          /* Step 2: Validation Preview Table */
          <>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div className="rounded-lg border border-border bg-surface-muted/40 p-2">
                <p className="text-15 font-bold text-text tabular-nums">{preview.totalRows}</p>
                <p className="text-[10px] text-text-muted">Total Rows</p>
              </div>
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-2">
                <p className="text-15 font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">{preview.validCount}</p>
                <p className="text-[10px] text-text-muted">Ready</p>
              </div>
              <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-2">
                <p className="text-15 font-bold text-amber-600 dark:text-amber-400 tabular-nums">{preview.duplicateCount}</p>
                <p className="text-[10px] text-text-muted">Duplicates</p>
              </div>
              <div className="rounded-lg border border-rose-500/25 bg-rose-500/5 p-2">
                <p className="text-15 font-bold text-rose-600 dark:text-rose-400 tabular-nums">{preview.errorCount}</p>
                <p className="text-[10px] text-text-muted">Errors</p>
              </div>
            </div>

            <div className="max-h-64 overflow-auto rounded-xl border border-border">
              <table className="w-full text-left text-11">
                <thead className="sticky top-0 bg-surface-muted text-text-muted border-b border-border">
                  <tr>
                    <th className="px-2.5 py-2">#</th>
                    <th className="px-2.5 py-2">Candidate</th>
                    <th className="px-2.5 py-2">Phone / Handle</th>
                    <th className="px-2.5 py-2">Channel</th>
                    <th className="px-2.5 py-2">Role</th>
                    <th className="px-2.5 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {preview.rows.map((r) => (
                    <tr key={r.rowNumber} className="bg-surface">
                      <td className="px-2.5 py-2 tabular-nums text-text-muted">{r.rowNumber}</td>
                      <td className="px-2.5 py-2 font-semibold text-text">{r.data.name || "—"}</td>
                      <td className="px-2.5 py-2 font-mono text-text-muted">{r.data.handleOrPhone || "—"}</td>
                      <td className="px-2.5 py-2 capitalize text-text-muted">{r.data.channel}</td>
                      <td className="px-2.5 py-2 text-text-muted">{r.data.roleApplied || "—"}</td>
                      <td className="px-2.5 py-2">
                        {r.status === "valid" ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            Valid
                          </span>
                        ) : r.status === "duplicate" ? (
                          <span
                            className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                            title={r.errors.join("; ")}
                          >
                            Duplicate: {r.errors[0]}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/10 px-2 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                            <AlertCircle className="w-2.5 h-2.5 shrink-0" />
                            {r.errors.join("; ")}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex justify-between items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="px-3.5 py-2 rounded-lg border border-border bg-surface text-12 font-semibold text-text cursor-pointer"
              >
                ← Edit CSV
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-3.5 py-2 rounded-lg border border-border bg-surface text-12 font-semibold text-text cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={importLeads.isPending || preview.validCount === 0}
                  onClick={handleConfirmImport}
                  className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-12 font-semibold cursor-pointer disabled:opacity-50"
                >
                  {importLeads.isPending
                    ? "Importing…"
                    : `Import ${preview.validCount} Valid Candidate${preview.validCount === 1 ? "" : "s"}`}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
