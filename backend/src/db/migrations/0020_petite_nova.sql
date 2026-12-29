-- Note: mfa_* columns are already present (added in 0017_lovely_miracleman.sql).
-- The snapshot divergence was caused by an unresolved merge conflict in 0018_snapshot.json;
-- that conflict has been resolved by preserving the HEAD side.
-- This migration adds only the new token_version column.
ALTER TABLE "users" ADD COLUMN "token_version" integer DEFAULT 1 NOT NULL;
