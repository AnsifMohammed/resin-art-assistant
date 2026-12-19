import { useState } from "react";
import {
  Users,
  Plus,
  UserPlus,
  Trash2,
  AlertCircle,
  RefreshCw,
  CheckCircle2,
  Settings2,
} from "lucide-react";
import { toast } from "sonner";
import {
  useAddTeamMembers,
  useCreateTeam,
  useRemoveTeamMember,
  useTeams,
  useUpdateTeam,
} from "../hooks/useTeams.ts";
import { useUsers } from "../hooks/useUsers.ts";
import { usePageTitle } from "../components/layout/PageTitle.tsx";
import { Modal } from "../components/ui/Modal.tsx";
import { SlideOver } from "../components/shared/SlideOver.tsx";
import { Avatar } from "../components/shared/Avatar.tsx";
import { UserPresenceDot, UserStatusMessage } from "../components/presence/PresenceDot.tsx";
import { humanize } from "../lib/format.ts";
import type { TeamItem } from "../api/teams.ts";

const TEAM_COLORS = ["#0EA5E9", "#10B981", "#6366F1", "#8B5CF6", "#EC4899", "#0F766E"];

export default function Teams() {
  usePageTitle("Teams");

  const teamsQuery = useTeams();
  const usersQuery = useUsers();
  const createTeam = useCreateTeam();
  const updateTeam = useUpdateTeam();
  const addMembers = useAddTeamMembers();
  const removeMember = useRemoveTeamMember();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [leadUserId, setLeadUserId] = useState("");
  const [color, setColor] = useState(TEAM_COLORS[0]!);
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);

  const [activeTeam, setActiveTeam] = useState<TeamItem | null>(null);
  const [addUserIds, setAddUserIds] = useState<string[]>([]);

  const users = usersQuery.data ?? [];
  const teams = teamsQuery.data?.teams ?? [];

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !leadUserId) {
      toast.error("Team name and Team Lead are required");
      return;
    }
    createTeam.mutate(
      {
        name: name.trim(),
        description: description.trim() || null,
        leadUserId,
        color,
        memberIds: selectedMemberIds,
      },
      {
        onSuccess: () => {
          toast.success("Team & Kanban board created");
          setCreateOpen(false);
          setName("");
          setDescription("");
          setLeadUserId("");
          setSelectedMemberIds([]);
        },
        onError: (err) => toast.error("Failed to create team", { description: err.message }),
      },
    );
  };

  const currentTeam = activeTeam ? teams.find((t) => t.id === activeTeam.id) ?? activeTeam : null;

  return (
    <div className="w-full space-y-5 pb-10">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-22 md:text-26 font-bold font-outfit text-text tracking-tight">
            Teams & Squads
          </h1>
          <p className="text-13 text-text-muted mt-0.5">
            Organize recruiters and team leads into scoped Kanban boards and workload views
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-13 font-semibold shadow-xs hover:opacity-90 cursor-pointer self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>New Team</span>
        </button>
      </div>

      {teamsQuery.isError && (
        <div className="p-4 rounded-xl border border-red-500/40 bg-red-500/10 flex items-center justify-between gap-3 text-red-600 dark:text-red-400">
          <div className="flex items-center gap-2 text-13 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>Failed to load teams.</span>
          </div>
          <button
            type="button"
            onClick={() => void teamsQuery.refetch()}
            className="px-3 py-1 rounded-lg border border-red-500/40 text-12 font-bold cursor-pointer inline-flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {teamsQuery.isPending ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="h-44 rounded-2xl border border-border bg-surface animate-pulse" />
          ))}
        </div>
      ) : teams.length === 0 ? (
        <div className="p-10 rounded-2xl border border-dashed border-border bg-surface text-center space-y-2">
          <Users className="w-8 h-8 mx-auto text-text-muted opacity-50" />
          <p className="text-14 font-semibold text-text">No teams created yet</p>
          <p className="text-12 text-text-muted">
            Create your first team to unlock team-scoped Kanban boards and workload tracking.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {teams.map((team) => (
            <div
              key={team.id}
              className="p-5 rounded-2xl border border-border bg-surface flex flex-col justify-between gap-4 hover:border-primary/40 transition-colors"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3.5 h-3.5 rounded-full shrink-0"
                      style={{ backgroundColor: team.color }}
                    />
                    <h2 className="text-16 font-bold font-outfit text-text truncate">{team.name}</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTeam(team);
                      setAddUserIds([]);
                    }}
                    className="p-1.5 rounded-lg text-text-muted hover:text-text hover:bg-surface-muted cursor-pointer"
                    title="Manage team & members"
                  >
                    <Settings2 className="w-4 h-4" />
                  </button>
                </div>

                {team.description && (
                  <p className="text-12 text-text-muted line-clamp-2">{team.description}</p>
                )}

                <div className="flex items-center gap-2 pt-1 text-12">
                  <span className="text-text-muted">Lead:</span>
                  <span className="font-semibold text-text truncate">
                    {team.leadName ?? "Unassigned"}
                  </span>
                </div>
              </div>

              <div className="pt-3 border-t border-border/60 flex items-center justify-between text-12">
                <div className="flex items-center gap-3">
                  <span className="font-semibold text-text">{team.memberCount} members</span>
                  <span className="text-text-muted">·</span>
                  <span className="text-text-muted">{team.openTasksCount} open tasks</span>
                </div>
                {team.overdueTasksCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/10 text-rose-600 dark:text-rose-400">
                    {team.overdueTasksCount} overdue
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create Team Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create New Team">
        <form onSubmit={handleCreate} className="space-y-3.5">
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Team Name *</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Recruitment, Inside Sales, Support"
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface text-13 text-text"
            />
          </div>
          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">Description</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Team responsibilities..."
              className="w-full px-3 py-2 rounded-xl border border-border bg-surface text-13 text-text"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-11 font-semibold text-text-muted mb-1">Team Lead *</label>
              <select
                required
                value={leadUserId}
                onChange={(e) => setLeadUserId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-border bg-surface text-13 text-text"
              >
                <option value="">Select lead...</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({humanize(u.role)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-11 font-semibold text-text-muted mb-1">Color</label>
              <div className="flex items-center gap-2 pt-1.5">
                {TEAM_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-6 h-6 rounded-full cursor-pointer transition-transform ${
                      color === c ? "scale-110 ring-2 ring-offset-2 ring-primary" : ""
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="block text-11 font-semibold text-text-muted mb-1">
              Initial Members ({selectedMemberIds.length} selected)
            </label>
            <div className="max-h-36 overflow-y-auto rounded-xl border border-border bg-surface-muted/30 p-2 space-y-1">
              {users.map((u) => {
                const checked = selectedMemberIds.includes(u.id);
                return (
                  <label
                    key={u.id}
                    className="flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-surface-muted text-12 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedMemberIds((prev) =>
                          checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                        )
                      }
                    />
                    <span className="font-medium text-text">{u.name}</span>
                    <span className="text-11 text-text-muted ml-auto">{humanize(u.role)}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="px-3.5 py-2 rounded-xl border border-border text-12 font-semibold text-text cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createTeam.isPending}
              className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-12 font-semibold cursor-pointer disabled:opacity-50"
            >
              {createTeam.isPending ? "Creating…" : "Create Team"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Manage Team Members SlideOver */}
      {currentTeam && (
        <SlideOver
          open={Boolean(currentTeam)}
          onClose={() => setActiveTeam(null)}
          title={currentTeam.name}
          subtitle={`${currentTeam.memberCount} members · Lead: ${currentTeam.leadName ?? "—"}`}
        >
          <div className="space-y-5">
            <div>
              <label className="block text-11 font-semibold uppercase tracking-wider text-text-muted mb-1">
                Change Team Lead
              </label>
              <select
                value={currentTeam.leadUserId}
                onChange={(e) =>
                  updateTeam.mutate(
                    { id: currentTeam.id, data: { leadUserId: e.target.value } },
                    { onSuccess: () => toast.success("Team lead updated") },
                  )
                }
                className="w-full px-3 py-2 rounded-xl border border-border bg-surface text-13 text-text"
              >
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({humanize(u.role)})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">
                Add Members
              </p>
              <div className="max-h-36 overflow-y-auto rounded-xl border border-border bg-surface-muted/30 p-2 space-y-1">
                {users
                  .filter((u) => !currentTeam.members.some((m) => m.userId === u.id))
                  .map((u) => {
                    const checked = addUserIds.includes(u.id);
                    return (
                      <label
                        key={u.id}
                        className="flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-surface-muted text-12 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setAddUserIds((prev) =>
                              checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                            )
                          }
                        />
                        <span className="font-medium text-text">{u.name}</span>
                        <span className="text-11 text-text-muted ml-auto">{humanize(u.role)}</span>
                      </label>
                    );
                  })}
              </div>
              {addUserIds.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    addMembers.mutate(
                      { teamId: currentTeam.id, userIds: addUserIds },
                      {
                        onSuccess: () => {
                          toast.success(`Added ${addUserIds.length} member(s)`);
                          setAddUserIds([]);
                        },
                      },
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-12 font-semibold cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Add Selected ({addUserIds.length})</span>
                </button>
              )}
            </div>

            <div className="space-y-2">
              <p className="text-11 font-semibold uppercase tracking-wider text-text-muted">
                Current Members ({currentTeam.members.length})
              </p>
              <div className="divide-y divide-border/60 rounded-xl border border-border">
                {currentTeam.members.map((m) => (
                  <div key={m.userId} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar name={m.name} size="sm" />
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 text-13 font-semibold text-text">
                          <span className="truncate">{m.name}</span>
                          <UserPresenceDot userId={m.userId} />
                        </p>
                        <UserStatusMessage userId={m.userId} />
                        <p className="text-11 text-text-muted truncate">
                          {humanize(m.role)}
                          {m.userId === currentTeam.leadUserId ? " · Team Lead" : ""}
                        </p>
                      </div>
                    </div>
                    {m.userId !== currentTeam.leadUserId ? (
                      <button
                        type="button"
                        onClick={() =>
                          removeMember.mutate(
                            { teamId: currentTeam.id, userId: m.userId },
                            { onSuccess: () => toast.success(`Removed ${m.name}`) },
                          )
                        }
                        className="p-1.5 rounded-lg text-text-muted hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                        title="Remove from team"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </SlideOver>
      )}
    </div>
  );
}
