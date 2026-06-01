alter table candidates add column if not exists key_status text;
alter table candidates add column if not exists key_version text;
alter table candidates add column if not exists key_updated_at text;
alter table candidates add column if not exists key_notes text;
alter table candidates add column if not exists key_uncertain_sections text;
alter table candidates add column if not exists score_history jsonb not null default '[]'::jsonb;
alter table candidates add column if not exists manual_red_flags jsonb not null default '[]'::jsonb;
alter table candidates add column if not exists red_flag_notes text;

-- Rollback notes:
-- These columns are additive. If rollback is required after exporting data,
-- drop the columns above from candidates. Existing candidate IDs, tokens,
-- submissions, audio references, and route structure are not changed.
