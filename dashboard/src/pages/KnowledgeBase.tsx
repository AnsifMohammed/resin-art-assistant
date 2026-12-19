import { useState, useEffect, useMemo } from "react";
import {
  Briefcase,
  Building2,
  FileText,
  HelpCircle,
  MessageSquareQuote,
  ShieldAlert,
  Sparkles,
  Save,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Pencil,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { useKnowledgeBase, usePutKnowledgeBase } from "../hooks/useKnowledgeBase.ts";
import { useUsers } from "../hooks/useUsers.ts";
import { ConfirmDialog } from "../components/shared/ConfirmDialog.tsx";
import { formatDateTime, formatRelative } from "../lib/format.ts";
import type {
  KbFaq,
  KbJobOpening,
  KbToneExample,
  KnowledgeBaseData,
} from "../types/index.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const numOr = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

function slugifyId(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return base || `role-${Date.now()}`;
}

function normalizeKb(raw: unknown): KnowledgeBaseData {
  const r = isObj(raw) ? raw : {};
  const pol = isObj(r.policies) ? r.policies : {};
  const openings = arr<Obj>(r.job_openings).map((j) => ({
    ...j,
    id: str(j.id) || slugifyId(str(j.title)),
    title: str(j.title),
    category: str(j.category) || "General",
    experience_required: str(j.experience_required) || "0–2 years",
    skills: arr<string>(j.skills),
    locations: arr<string>(j.locations),
    shift: str(j.shift) || "Day",
    ctc_range: str(j.ctc_range),
    openings: numOr(j.openings, 1),
    status: (j.status === "paused" || j.status === "closed" ? j.status : "open") as
      | "open"
      | "paused"
      | "closed",
  })) as KbJobOpening[];

  const services = arr<unknown>(r.services).map((s) => str(s)).filter(Boolean);
  const faqs = arr<Obj>(r.faqs).map((f) => ({
    q: str(f.q),
    a: str(f.a),
  })) as KbFaq[];

  const toneExamples = arr<Obj>(r.tone_examples).map((t) => ({
    ...t,
    customer: str(t.customer),
    reply: str(t.reply),
  })) as KbToneExample[];

  const normalizedPolicies: KnowledgeBaseData["policies"] = {};
  for (const [k, v] of Object.entries(pol)) {
    if (typeof v === "string") normalizedPolicies[k] = v;
  }
  normalizedPolicies.screening ??=
    "All candidates undergo an initial WhatsApp screening followed by an HR phone screen and client interview.";
  normalizedPolicies.candidate_fee ??=
    "Knowvya never charges candidates any registration or placement fee.";
  normalizedPolicies.resume_format ??=
    "Please share your updated CV/Resume in PDF or DOCX format directly in this chat.";
  normalizedPolicies.interview_mode ??=
    "First-round interviews are conducted via Google Meet or phone; final rounds may be online or in-office.";

  return {
    ...r,
    business_name: str(r.business_name) || "Knowvya",
    tagline: str(r.tagline) || "Recruitment & Talent Advisory",
    location: str(r.location) || "Coimbatore & Remote India",
    working_hours: str(r.working_hours) || "Monday to Saturday, 9:30 AM – 6:30 PM IST",
    job_openings: openings,
    services,
    faqs,
    policies: normalizedPolicies,
    tone_examples: toneExamples,
    escalate_always: Array.isArray(r.escalate_always)
      ? arr<unknown>(r.escalate_always).map((s) => str(s)).filter(Boolean)
      : ["salary negotiation", "visa", "work permit", "legal", "complaint", "harassment", "fraud"],
  } as KnowledgeBaseData;
}

const JOB_STATUS_COLORS: Record<"open" | "paused" | "closed", string> = {
  open: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  paused: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30",
  closed: "bg-stone-500/10 text-text-muted border-border",
};

export default function KnowledgeBase() {
  const kbQuery = useKnowledgeBase();
  const putKb = usePutKnowledgeBase();
  const usersQuery = useUsers();

  const [draft, setDraft] = useState<KnowledgeBaseData | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<string>("");
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);

  // Add / edit job opening modal-like inline drawer state
  const [editingJobIdx, setEditingJobIdx] = useState<number | "new" | null>(null);
  const [jobForm, setJobForm] = useState<{
    id: string;
    title: string;
    category: string;
    experience_required: string;
    locationsText: string;
    skillsText: string;
    shift: string;
    ctc_range: string;
    openings: string;
    status: "open" | "paused" | "closed";
  }>({
    id: "",
    title: "",
    category: "IT / Tech",
    experience_required: "0–2 years",
    locationsText: "Coimbatore, Remote",
    skillsText: "",
    shift: "Day",
    ctc_range: "",
    openings: "1",
    status: "open",
  });

  // Services / Escalate inputs
  const [newService, setNewService] = useState("");
  const [newEscalatePhrase, setNewEscalatePhrase] = useState("");

  useEffect(() => {
    if (kbQuery.data?.data && !draft) {
      const norm = normalizeKb(kbQuery.data.data);
      setDraft(norm);
      setSavedSnapshot(JSON.stringify(norm));
    }
  }, [kbQuery.data, draft]);

  const dirty = useMemo(() => {
    if (!draft) return false;
    return JSON.stringify(draft) !== savedSnapshot;
  }, [draft, savedSnapshot]);

  const updatedByName = useMemo(() => {
    const uid = kbQuery.data?.updatedByUserId;
    if (!uid || !usersQuery.data) return null;
    return usersQuery.data.find((u) => u.id === uid)?.name ?? null;
  }, [kbQuery.data?.updatedByUserId, usersQuery.data]);

  const openJobEditor = (idx: number | "new") => {
    if (idx === "new") {
      setJobForm({
        id: "",
        title: "",
        category: "IT / Tech",
        experience_required: "0–2 years",
        locationsText: "Coimbatore, Remote",
        skillsText: "",
        shift: "Day",
        ctc_range: "",
        openings: "1",
        status: "open",
      });
    } else {
      const job = (draft?.job_openings ?? [])[idx];
      if (!job) return;
      setJobForm({
        id: job.id,
        title: job.title,
        category: job.category ?? "",
        experience_required: job.experience_required ?? "",
        locationsText: (job.locations ?? []).join(", "),
        skillsText: (job.skills ?? []).join(", "),
        shift: job.shift ?? "Day",
        ctc_range: job.ctc_range ?? "",
        openings: String(job.openings ?? 1),
        status: job.status ?? "open",
      });
    }
    setEditingJobIdx(idx);
  };

  const saveJobItem = () => {
    if (!draft) return;
    const title = jobForm.title.trim();
    if (!title) {
      toast.error("Job title is required");
      return;
    }
    const locations = jobForm.locationsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const skills = jobForm.skillsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedOpenings = Number.parseInt(jobForm.openings, 10);
    const openingsCount = Number.isFinite(parsedOpenings) ? Math.max(0, parsedOpenings) : 1;

    const nextList = [...(draft.job_openings ?? [])];
    const existing = typeof editingJobIdx === "number" ? nextList[editingJobIdx] : undefined;
    const item: KbJobOpening = {
      ...(existing ?? {}),
      id: jobForm.id.trim() || slugifyId(title),
      title,
      category: jobForm.category.trim() || "General",
      experience_required: jobForm.experience_required.trim() || "0–2 years",
      locations,
      skills,
      shift: jobForm.shift.trim() || "Day",
      ctc_range: jobForm.ctc_range.trim(),
      openings: openingsCount,
      status: jobForm.status,
    };

    if (editingJobIdx === "new") {
      nextList.push(item);
    } else if (typeof editingJobIdx === "number") {
      nextList[editingJobIdx] = item;
    }
    setDraft({ ...draft, job_openings: nextList });
    setEditingJobIdx(null);
  };

  const handleSave = () => {
    if (!draft) return;
    if (!draft.business_name.trim()) {
      toast.error("Business name is required");
      return;
    }
    putKb.mutate(draft, {
      onSuccess: (res) => {
        const norm = normalizeKb(res.data);
        setDraft(norm);
        setSavedSnapshot(JSON.stringify(norm));
        setConfirmSaveOpen(false);
        toast.success("Knowledge base saved & AI cache refreshed");
      },
      onError: (err) => {
        setConfirmSaveOpen(false);
        toast.error("Failed to save knowledge base", {
          description: err instanceof Error ? err.message : undefined,
        });
      },
    });
  };

  if (kbQuery.isError) {
    return (
      <div className="p-6 rounded-2xl border border-red-500/40 bg-red-500/10 flex items-center justify-between gap-4 text-red-600 dark:text-red-400">
        <div className="flex items-center gap-2.5 text-13 font-medium">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span>
            Failed to load Knowledge Base.{" "}
            {kbQuery.error instanceof Error ? kbQuery.error.message : ""}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void kbQuery.refetch()}
          className="px-3 py-1.5 rounded-lg border border-red-500/40 hover:bg-red-500/10 text-12 font-bold cursor-pointer inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry
        </button>
      </div>
    );
  }

  if (kbQuery.isLoading || !draft) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 rounded-xl bg-surface-muted animate-pulse" />
        <div className="h-48 rounded-2xl bg-surface-muted animate-pulse" />
        <div className="h-64 rounded-2xl bg-surface-muted animate-pulse" />
      </div>
    );
  }

  const jobOpenings = draft.job_openings ?? [];
  const services = draft.services ?? [];
  const faqs = draft.faqs ?? [];
  const toneExamples = draft.tone_examples ?? [];
  const escalateAlways = draft.escalate_always ?? [];
  const openCount = jobOpenings.filter((j) => (j.status ?? "open") === "open").length;

  return (
    <div className="space-y-5 pb-10 w-full">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-22 md:text-26 font-bold font-outfit text-text tracking-tight">
            Recruitment Knowledge Base
          </h1>
          <p className="text-13 text-text-muted mt-0.5">
            Job openings, screening policies, FAQs, and AI tone examples used by the Knowvya AI qualifier
            {kbQuery.data?.updatedAt && (
              <>
                {" · "}
                <span title={formatDateTime(kbQuery.data.updatedAt)}>
                  Updated {formatRelative(kbQuery.data.updatedAt)}
                  {updatedByName ? ` by ${updatedByName}` : ""}
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {dirty && (
            <span className="text-12 font-medium text-amber-600 dark:text-amber-400">
              Unsaved changes
            </span>
          )}
          <button
            type="button"
            disabled={!dirty || putKb.isPending}
            onClick={() => setConfirmSaveOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary hover:opacity-90 text-primary-foreground font-semibold text-13 shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Save className="w-4 h-4" />
            <span>{putKb.isPending ? "Saving…" : "Save Changes"}</span>
          </button>
        </div>
      </div>

      {/* Summary strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-xl border border-border bg-surface">
          <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Open Roles</p>
          <p className="text-20 font-bold font-outfit text-text mt-1">
            {openCount} <span className="text-12 font-normal text-text-muted">/ {jobOpenings.length} total</span>
          </p>
        </div>
        <div className="p-3.5 rounded-xl border border-border bg-surface">
          <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Services</p>
          <p className="text-20 font-bold font-outfit text-text mt-1">{services.length}</p>
        </div>
        <div className="p-3.5 rounded-xl border border-border bg-surface">
          <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">FAQs</p>
          <p className="text-20 font-bold font-outfit text-text mt-1">{faqs.length}</p>
        </div>
        <div className="p-3.5 rounded-xl border border-border bg-surface">
          <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">Tone Examples</p>
          <p className="text-20 font-bold font-outfit text-text mt-1">{toneExamples.length}</p>
        </div>
      </div>

      {/* 1. Business Info & Working Hours */}
      <section className="p-5 rounded-2xl border border-border bg-surface space-y-4">
        <div className="flex items-center gap-2">
          <Building2 className="w-4 h-4 text-primary" />
          <h2 className="text-16 font-bold font-outfit text-text">Business Info & Working Hours</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-12 font-semibold text-text-muted mb-1">Agency Name</label>
            <input
              type="text"
              value={draft.business_name}
              onChange={(e) => setDraft({ ...draft, business_name: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface-muted/40 text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div>
            <label className="block text-12 font-semibold text-text-muted mb-1">Tagline</label>
            <input
              type="text"
              value={draft.tagline ?? ""}
              onChange={(e) => setDraft({ ...draft, tagline: e.target.value })}
              placeholder="Recruitment & Talent Advisory"
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface-muted/40 text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div>
            <label className="block text-12 font-semibold text-text-muted mb-1">Office / Hiring Locations</label>
            <input
              type="text"
              value={draft.location ?? ""}
              onChange={(e) => setDraft({ ...draft, location: e.target.value })}
              placeholder="Coimbatore & Remote India"
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface-muted/40 text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div>
            <label className="block text-12 font-semibold text-text-muted mb-1">Working Hours</label>
            <input
              type="text"
              value={draft.working_hours ?? ""}
              onChange={(e) => setDraft({ ...draft, working_hours: e.target.value })}
              placeholder="Monday to Saturday, 9:30 AM – 6:30 PM IST"
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface-muted/40 text-13 text-text focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
        </div>
      </section>

      {/* 2. Job Openings */}
      <section className="p-5 rounded-2xl border border-border bg-surface space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Briefcase className="w-4 h-4 text-primary" />
            <div>
              <h2 className="text-16 font-bold font-outfit text-text">Job Openings</h2>
              <p className="text-12 text-text-muted">
                Active roles the AI shares when candidates ask about vacancies, salary, or eligibility.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openJobEditor("new")}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary text-primary-foreground text-12 font-semibold cursor-pointer hover:opacity-90"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Job Opening</span>
          </button>
        </div>

        {editingJobIdx !== null && (
          <div className="p-4 rounded-xl border border-primary/40 bg-primary/5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-13 font-bold text-text">
                {editingJobIdx === "new" ? "New Job Opening" : "Edit Job Opening"}
              </h3>
              <button
                type="button"
                onClick={() => setEditingJobIdx(null)}
                className="text-12 text-text-muted hover:text-text cursor-pointer"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label className="block text-11 font-semibold text-text-muted mb-1">Job Title *</label>
                <input
                  type="text"
                  value={jobForm.title}
                  onChange={(e) => setJobForm({ ...jobForm, title: e.target.value })}
                  placeholder="e.g. Full Stack Developer (React / Node.js)"
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                />
              </div>
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">Status</label>
                <select
                  value={jobForm.status}
                  onChange={(e) =>
                    setJobForm({ ...jobForm, status: e.target.value as "open" | "paused" | "closed" })
                  }
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                >
                  <option value="open">Open</option>
                  <option value="paused">Paused</option>
                  <option value="closed">Closed</option>
                </select>
              </div>
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">Category</label>
                <input
                  type="text"
                  value={jobForm.category}
                  onChange={(e) => setJobForm({ ...jobForm, category: e.target.value })}
                  placeholder="IT / Tech, Sales & BPO"
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                />
              </div>
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">Experience Required</label>
                <input
                  type="text"
                  value={jobForm.experience_required}
                  onChange={(e) => setJobForm({ ...jobForm, experience_required: e.target.value })}
                  placeholder="1–4 years"
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                />
              </div>
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">Salary / CTC Range</label>
                <input
                  type="text"
                  value={jobForm.ctc_range}
                  onChange={(e) => setJobForm({ ...jobForm, ctc_range: e.target.value })}
                  placeholder="₹4.5 LPA – ₹10 LPA"
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                />
              </div>
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">
                  Locations (comma-separated)
                </label>
                <input
                  type="text"
                  value={jobForm.locationsText}
                  onChange={(e) => setJobForm({ ...jobForm, locationsText: e.target.value })}
                  placeholder="Coimbatore, Bengaluru, Remote"
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                />
              </div>
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">
                  Skills (comma-separated)
                </label>
                <input
                  type="text"
                  value={jobForm.skillsText}
                  onChange={(e) => setJobForm({ ...jobForm, skillsText: e.target.value })}
                  placeholder="React, TypeScript, Node.js"
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-11 font-semibold text-text-muted mb-1">Shift</label>
                  <input
                    type="text"
                    value={jobForm.shift}
                    onChange={(e) => setJobForm({ ...jobForm, shift: e.target.value })}
                    placeholder="Day"
                    className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                  />
                </div>
                <div>
                  <label className="block text-11 font-semibold text-text-muted mb-1">Positions</label>
                  <input
                    type="number"
                    min={0}
                    value={jobForm.openings}
                    onChange={(e) => setJobForm({ ...jobForm, openings: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={saveJobItem}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-12 font-semibold cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Apply Role</span>
              </button>
            </div>
          </div>
        )}

        {jobOpenings.length === 0 ? (
          <div className="p-6 rounded-xl border border-dashed border-border text-center text-13 text-text-muted">
            No job openings added yet. Click <strong>Add Job Opening</strong> to add your first role.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {jobOpenings.map((job, idx) => {
              const status = job.status ?? "open";
              return (
                <div
                  key={`${job.id}-${idx}`}
                  className="p-4 rounded-xl border border-border bg-surface-muted/30 flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-14 font-bold text-text truncate">{job.title}</h3>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border capitalize ${JOB_STATUS_COLORS[status]}`}
                        >
                          {status}
                        </span>
                      </div>
                      <p className="text-12 text-text-muted mt-0.5">
                        {[job.category, job.experience_required, job.ctc_range].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openJobEditor(idx)}
                        className="p-1.5 rounded-lg text-text-muted hover:text-text hover:bg-surface-muted cursor-pointer"
                        title="Edit role"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            job_openings: jobOpenings.filter((_, i) => i !== idx),
                          })
                        }
                        className="p-1.5 rounded-lg text-text-muted hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                        title="Remove role"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {job.locations?.length > 0 && (
                    <p className="text-11 text-text-muted">
                      <strong>Locations:</strong> {job.locations.join(", ")}
                      {job.shift ? ` · Shift: ${job.shift}` : ""}
                      {typeof job.openings === "number" ? ` · ${job.openings} openings` : ""}
                    </p>
                  )}

                  {job.skills?.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {job.skills.map((skill) => (
                        <span
                          key={skill}
                          className="px-2 py-0.5 rounded-md bg-surface border border-border text-[11px] text-text-muted"
                        >
                          {skill}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Services */}
      <section className="p-5 rounded-2xl border border-border bg-surface space-y-3.5">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-primary" />
          <h2 className="text-16 font-bold font-outfit text-text">Recruitment Services</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          {services.map((srv, idx) => (
            <span
              key={`${srv}-${idx}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-muted border border-border text-12 font-medium text-text"
            >
              <span>{srv}</span>
              <button
                type="button"
                onClick={() =>
                  setDraft({ ...draft, services: services.filter((_, i) => i !== idx) })
                }
                className="text-text-muted hover:text-red-500 cursor-pointer"
                aria-label={`Remove ${srv}`}
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
        <div className="flex gap-2 max-w-md">
          <input
            type="text"
            value={newService}
            onChange={(e) => setNewService(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newService.trim()) {
                e.preventDefault();
                setDraft({ ...draft, services: [...services, newService.trim()] });
                setNewService("");
              }
            }}
            placeholder="Add a recruitment service..."
            className="flex-1 px-3 py-1.5 rounded-xl border border-border bg-surface-muted/40 text-13 text-text"
          />
          <button
            type="button"
            onClick={() => {
              if (!newService.trim()) return;
              setDraft({ ...draft, services: [...services, newService.trim()] });
              setNewService("");
            }}
            className="px-3 py-1.5 rounded-xl bg-surface-muted hover:bg-border/40 border border-border text-12 font-semibold text-text cursor-pointer"
          >
            Add
          </button>
        </div>
      </section>

      {/* 4. HR & Screening Policies */}
      <section className="p-5 rounded-2xl border border-border bg-surface space-y-4">
        <div className="flex items-center gap-2">
          <FileText className="w-4 h-4 text-primary" />
          <h2 className="text-16 font-bold font-outfit text-text">HR & Screening Policies</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-12 font-semibold text-text-muted mb-1">
              Screening Process
            </label>
            <textarea
              rows={3}
              value={draft.policies.screening ?? ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  policies: { ...draft.policies, screening: e.target.value },
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface-muted/40 text-13 text-text"
            />
          </div>
          <div>
            <label className="block text-12 font-semibold text-text-muted mb-1">
              Candidate Fee Policy
            </label>
            <textarea
              rows={3}
              value={draft.policies.candidate_fee ?? ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  policies: { ...draft.policies, candidate_fee: e.target.value },
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface-muted/40 text-13 text-text"
            />
          </div>
          <div>
            <label className="block text-12 font-semibold text-text-muted mb-1">
              Resume / CV Format Policy
            </label>
            <textarea
              rows={3}
              value={draft.policies.resume_format ?? ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  policies: { ...draft.policies, resume_format: e.target.value },
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface-muted/40 text-13 text-text"
            />
          </div>
          <div>
            <label className="block text-12 font-semibold text-text-muted mb-1">
              Interview Mode Policy
            </label>
            <textarea
              rows={3}
              value={draft.policies.interview_mode ?? ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  policies: { ...draft.policies, interview_mode: e.target.value },
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface-muted/40 text-13 text-text"
            />
          </div>
        </div>
      </section>

      {/* 5. FAQs */}
      <section className="p-5 rounded-2xl border border-border bg-surface space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-primary" />
            <h2 className="text-16 font-bold font-outfit text-text">Candidate FAQs</h2>
          </div>
          <button
            type="button"
            onClick={() => setDraft({ ...draft, faqs: [...faqs, { q: "", a: "" }] })}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-surface-muted hover:bg-border/40 border border-border text-12 font-semibold text-text cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add FAQ</span>
          </button>
        </div>

        <div className="space-y-3">
          {faqs.map((faq, idx) => (
            <div
              key={idx}
              className="p-3.5 rounded-xl border border-border bg-surface-muted/30 space-y-2"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={faq.q}
                  onChange={(e) => {
                    const next = [...faqs];
                    next[idx] = { ...faq, q: e.target.value };
                    setDraft({ ...draft, faqs: next });
                  }}
                  placeholder="Question (e.g. Are freshers eligible?)"
                  className="flex-1 px-3 py-1.5 rounded-lg border border-border bg-surface text-13 font-medium text-text"
                />
                <button
                  type="button"
                  onClick={() => setDraft({ ...draft, faqs: faqs.filter((_, i) => i !== idx) })}
                  className="p-1.5 rounded-lg text-text-muted hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                  title="Remove FAQ"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <textarea
                rows={2}
                value={faq.a}
                onChange={(e) => {
                  const next = [...faqs];
                  next[idx] = { ...faq, a: e.target.value };
                  setDraft({ ...draft, faqs: next });
                }}
                placeholder="Answer..."
                className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
              />
            </div>
          ))}
        </div>
      </section>

      {/* 6. Tone Examples */}
      <section className="p-5 rounded-2xl border border-border bg-surface space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageSquareQuote className="w-4 h-4 text-primary" />
            <h2 className="text-16 font-bold font-outfit text-text">AI Tone Examples</h2>
          </div>
          <button
            type="button"
            onClick={() =>
              setDraft({
                ...draft,
                tone_examples: [...toneExamples, { customer: "", reply: "" }],
              })
            }
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-surface-muted hover:bg-border/40 border border-border text-12 font-semibold text-text cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Example</span>
          </button>
        </div>

        <div className="space-y-3">
          {toneExamples.map((ex, idx) => (
            <div
              key={idx}
              className="p-3.5 rounded-xl border border-border bg-surface-muted/30 grid grid-cols-1 md:grid-cols-2 gap-3 relative"
            >
              <div>
                <label className="block text-11 font-semibold text-text-muted mb-1">
                  Candidate Message
                </label>
                <textarea
                  rows={2}
                  value={ex.customer}
                  onChange={(e) => {
                    const next = [...toneExamples];
                    next[idx] = { ...ex, customer: e.target.value };
                    setDraft({ ...draft, tone_examples: next });
                  }}
                  placeholder="e.g. Hi I am looking for a job"
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-11 font-semibold text-text-muted">Ideal AI Reply</label>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        tone_examples: toneExamples.filter((_, i) => i !== idx),
                      })
                    }
                    className="text-text-muted hover:text-red-500 cursor-pointer"
                    title="Remove example"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={ex.reply}
                  onChange={(e) => {
                    const next = [...toneExamples];
                    next[idx] = { ...ex, reply: e.target.value };
                    setDraft({ ...draft, tone_examples: next });
                  }}
                  placeholder="Ideal friendly recruiter response..."
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-surface text-13 text-text"
                />
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 7. Always Escalate Phrases */}
      <section className="p-5 rounded-2xl border border-border bg-surface space-y-3.5">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-primary" />
          <h2 className="text-16 font-bold font-outfit text-text">Always Escalate Keywords</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          {escalateAlways.map((phrase, idx) => (
            <span
              key={`${phrase}-${idx}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500/10 border border-rose-500/20 text-12 font-medium text-rose-700 dark:text-rose-300"
            >
              <span>{phrase}</span>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    escalate_always: escalateAlways.filter((_, i) => i !== idx),
                  })
                }
                className="hover:text-rose-500 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
        <div className="flex gap-2 max-w-md">
          <input
            type="text"
            value={newEscalatePhrase}
            onChange={(e) => setNewEscalatePhrase(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newEscalatePhrase.trim()) {
                e.preventDefault();
                setDraft({
                  ...draft,
                  escalate_always: [...escalateAlways, newEscalatePhrase.trim()],
                });
                setNewEscalatePhrase("");
              }
            }}
            placeholder="Add escalation trigger (e.g. visa, legal)..."
            className="flex-1 px-3 py-1.5 rounded-xl border border-border bg-surface-muted/40 text-13 text-text"
          />
          <button
            type="button"
            onClick={() => {
              if (!newEscalatePhrase.trim()) return;
              setDraft({
                ...draft,
                escalate_always: [...escalateAlways, newEscalatePhrase.trim()],
              });
              setNewEscalatePhrase("");
            }}
            className="px-3 py-1.5 rounded-xl bg-surface-muted hover:bg-border/40 border border-border text-12 font-semibold text-text cursor-pointer"
          >
            Add
          </button>
        </div>
      </section>

      <ConfirmDialog
        isOpen={confirmSaveOpen}
        onClose={() => setConfirmSaveOpen(false)}
        title="Save Knowledge Base?"
        description="This immediately updates the AI recruitment qualifier's job openings, policies, and tone examples."
        confirmLabel="Save & Refresh AI"
        onConfirm={handleSave}
      />
    </div>
  );
}
