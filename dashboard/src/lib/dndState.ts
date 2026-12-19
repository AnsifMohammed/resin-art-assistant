/**
 * Lightweight client-side Do Not Disturb flag synced with `useMyStatus()`.
 * Checks expiry against `Date.now()` so incoming toast suppression automatically
 * resumes as soon as a timed DND expires, even before a background sweep arrives.
 */
interface DndState {
  active: boolean;
  expiresAtMs: number | null;
}

let state: DndState = { active: false, expiresAtMs: null };

export function setActiveDndState(active: boolean, expiresAt: string | null | undefined): void {
  if (!active) {
    state = { active: false, expiresAtMs: null };
    return;
  }
  const parsed = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  state = {
    active: true,
    expiresAtMs: Number.isFinite(parsed) ? parsed : null,
  };
}

export function isDndActive(nowMs: number = Date.now()): boolean {
  if (!state.active) return false;
  if (state.expiresAtMs !== null && nowMs >= state.expiresAtMs) {
    state = { active: false, expiresAtMs: null };
    return false;
  }
  return true;
}
