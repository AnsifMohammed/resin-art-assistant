import { api } from "./client.ts";

export interface TeamMemberSummary {
  teamId: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
}

export interface TeamItem {
  id: string;
  businessId: string;
  name: string;
  description: string | null;
  leadUserId: string;
  leadName: string | null;
  leadEmail: string | null;
  color: string;
  active: boolean;
  boardId: string | null;
  memberCount: number;
  members: TeamMemberSummary[];
  openTasksCount: number;
  overdueTasksCount: number;
  createdAt: string;
}

export const listTeams = () => api.get<{ teams: TeamItem[] }>("/teams");

export const createTeam = (body: {
  name: string;
  description?: string | null;
  leadUserId: string;
  color?: string;
  memberIds?: string[];
}) => api.post<{ team: TeamItem; boardId: string }>("/teams", body);

export const updateTeam = (
  id: string,
  body: {
    name?: string;
    description?: string | null;
    leadUserId?: string;
    color?: string;
    active?: boolean;
  },
) => api.patch<{ team: TeamItem }>(`/teams/${encodeURIComponent(id)}`, body);

export const addTeamMembers = (teamId: string, userIds: string[]) =>
  api.post<{ added: number }>(`/teams/${encodeURIComponent(teamId)}/members`, { userIds });

export const removeTeamMember = (teamId: string, userId: string) =>
  api.delete<{ ok: boolean }>(`/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`);
