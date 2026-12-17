import { and, asc, eq, inArray } from "drizzle-orm";
import { customAlphabet } from "nanoid";
import { db } from "../db/index.ts";
import { taskBoards, taskColumns, teamMembers, teams } from "../db/schema.ts";
import type { JwtPayload } from "../middleware/authenticate.ts";

const nanoid = customAlphabet("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz", 16);
export const newId = (prefix: string) => `${prefix}_${nanoid()}`;

// ─── Lexicographic Fractional Indexing (base-62) ───────────────────────────────
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;

function charToIdx(ch: string | undefined): number {
  if (!ch) return 0;
  const idx = DIGITS.indexOf(ch);
  return idx === -1 ? 0 : idx;
}

/**
 * Generates a lexicographically ordered key strictly between `a` and `b`.
 * Pass `null` for open bounds (`a = null` prepends, `b = null` appends).
 */
export function generateKeyBetween(a: string | null | undefined, b: string | null | undefined): string {
  const left = a ?? "";
  const right = b ?? "";

  if (!left && !right) return "V";

  if (!left) {
    // Before `right`
    let i = 0;
    while (i < right.length && right[i] === DIGITS[0]) i++;
    if (i === right.length) return `${right}0`; // degenerate edge
    const c = charToIdx(right[i]);
    if (c > 1) {
      return right.slice(0, i) + DIGITS[Math.floor(c / 2)];
    }
    return right.slice(0, i) + DIGITS[0] + "V";
  }

  if (!right) {
    // After `left`
    const first = charToIdx(left[0]);
    if (first < BASE - 1) {
      const next = Math.min(BASE - 1, first + Math.max(1, Math.floor((BASE - 1 - first) / 2)));
      if (next > first) return DIGITS[next]!;
    }
    return `${left}V`;
  }

  // Strictly between `left` and `right` (if equal/inverted, fall back safely)
  if (left >= right) return `${left}V`;

  const maxLen = Math.max(left.length, right.length);
  let prefix = "";
  for (let i = 0; i < maxLen; i++) {
    const li = i < left.length ? charToIdx(left[i]) : 0;
    const ri = i < right.length ? charToIdx(right[i]) : BASE;
    if (li === ri) {
      prefix += DIGITS[li];
      continue;
    }
    if (ri - li > 1) {
      return prefix + DIGITS[Math.floor((li + ri) / 2)];
    }
    prefix += DIGITS[li];
    // Find midpoint in suffix after `left[0..i]`
    const suffix = left.slice(i + 1);
    return prefix + generateKeyBetween(suffix || null, null);
  }
  return `${left}V`;
}

// ─── Default Board Columns ────────────────────────────────────────────────────

export const DEFAULT_COLUMNS: Array<{
  name: string;
  key: string;
  position: number;
  isDone: boolean;
  color: string;
}> = [
  { name: "Backlog", key: "backlog", position: 0, isDone: false, color: "#64748B" },
  { name: "To Do", key: "todo", position: 1, isDone: false, color: "#0EA5E9" },
  { name: "In Progress", key: "in_progress", position: 2, isDone: false, color: "#6366F1" },
  { name: "In Review", key: "in_review", position: 3, isDone: false, color: "#8B5CF6" },
  { name: "Done", key: "done", position: 4, isDone: true, color: "#10B981" },
];

export async function createBoardWithDefaultColumns(
  businessId: string,
  opts: { teamId?: string | null; name: string; isDefault?: boolean },
) {
  const boardId = newId("brd");
  const [board] = await db
    .insert(taskBoards)
    .values({
      id: boardId,
      businessId,
      teamId: opts.teamId ?? null,
      name: opts.name,
      isDefault: opts.isDefault ?? false,
    })
    .returning();

  const cols = await db
    .insert(taskColumns)
    .values(
      DEFAULT_COLUMNS.map((c) => ({
        id: newId("col"),
        boardId,
        businessId,
        name: c.name,
        key: c.key,
        position: c.position,
        isDone: c.isDone,
        color: c.color,
      })),
    )
    .returning();

  cols.sort((a, b) => a.position - b.position);
  return { board: board!, columns: cols };
}

export async function ensureDefaultBusinessBoard(businessId: string) {
  const [existing] = await db
    .select()
    .from(taskBoards)
    .where(and(eq(taskBoards.businessId, businessId), eq(taskBoards.isDefault, true)));

  if (existing) {
    const cols = await db
      .select()
      .from(taskColumns)
      .where(eq(taskColumns.boardId, existing.id))
      .orderBy(asc(taskColumns.position));
    return { board: existing, columns: cols };
  }

  return createBoardWithDefaultColumns(businessId, {
    teamId: null,
    name: "General Board",
    isDefault: true,
  });
}

// ─── JWT-derived Team Scope ───────────────────────────────────────────────────

export interface TeamScope {
  isFullAccess: boolean;
  /** Null for super_admin & hr_manager (all teams). For team_lead & employee, exact allowed team IDs. */
  teamIds: string[] | null;
}

export async function getVisibleTeamScope(user: JwtPayload): Promise<TeamScope> {
  if (user.role === "super_admin" || user.role === "hr_manager") {
    return { isFullAccess: true, teamIds: null };
  }

  if (user.role === "team_lead") {
    const leadTeams = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.businessId, user.businessId), eq(teams.leadUserId, user.sub), eq(teams.active, true)));
    return { isFullAccess: false, teamIds: leadTeams.map((t) => t.id) };
  }

  // employee: boards of the teams they belong to
  const memberTeams = await db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .innerJoin(teams, eq(teamMembers.teamId, teams.id))
    .where(and(eq(teamMembers.businessId, user.businessId), eq(teamMembers.userId, user.sub), eq(teams.active, true)));

  return { isFullAccess: false, teamIds: memberTeams.map((t) => t.teamId) };
}

export async function getTeamMemberUserIds(businessId: string, teamIds: string[]): Promise<string[]> {
  if (teamIds.length === 0) return [];
  const rows = await db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.businessId, businessId), inArray(teamMembers.teamId, teamIds)));
  return Array.from(new Set(rows.map((r) => r.userId)));
}
