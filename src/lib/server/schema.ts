// Relational schema. Applied automatically on first request (idempotent).
// Snapshot tables are keyed by dataset_id so analyses stay traceable to the exact extract.

export const SCHEMA_VERSION = 1;

export const SCHEMA_SQL = `
create extension if not exists pgcrypto;

create table if not exists schema_version (
  version int primary key,
  applied_at timestamptz not null default now()
);

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique,
  display_name text not null,
  password_hash text not null,
  roles text[] not null,
  active boolean not null default true,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table users add column if not exists must_change_password boolean not null default false;

create table if not exists app_secrets (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

create table if not exists app_config (
  version serial primary key,
  config jsonb not null,
  updated_by text not null,
  updated_at timestamptz not null default now()
);

create table if not exists datasets (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('AGR_TCODES','USOBT_C','AGR_1251')),
  status text not null check (status in ('loading','active','superseded','failed')),
  label text not null,
  file_name text not null,
  extract_date date,
  system_id text,
  column_mapping jsonb not null,
  raw_row_count int not null default 0,
  rejected_row_count int not null default 0,
  row_count int not null default 0,
  duplicate_count int not null default 0,
  quality jsonb not null default '{}'::jsonb,
  uploaded_by text not null,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  rows_purged boolean not null default false
);
create index if not exists datasets_kind_status on datasets (kind, status);

create table if not exists agr_tcodes (
  dataset_id uuid not null references datasets(id) on delete cascade,
  role text not null,
  tcode text not null,
  type text not null default '',
  row_hash bigint not null
);
create unique index if not exists agr_tcodes_dedupe on agr_tcodes (dataset_id, row_hash);
create index if not exists agr_tcodes_by_tcode on agr_tcodes (dataset_id, tcode);
create index if not exists agr_tcodes_by_role on agr_tcodes (dataset_id, role);

create table if not exists usobt_c (
  dataset_id uuid not null references datasets(id) on delete cascade,
  tcode text not null,
  type text not null default '',
  object text not null,
  field text not null,
  low text not null default '',
  high text not null default '',
  row_hash bigint not null
);
create unique index if not exists usobt_c_dedupe on usobt_c (dataset_id, row_hash);
create index if not exists usobt_c_by_tcode on usobt_c (dataset_id, tcode);

create table if not exists agr_1251 (
  dataset_id uuid not null references datasets(id) on delete cascade,
  role text not null,
  object text not null,
  auth text not null default '',
  field text not null,
  low text not null default '',
  high text not null default '',
  deleted boolean not null default false,
  row_hash bigint not null
);
create unique index if not exists agr_1251_dedupe on agr_1251 (dataset_id, row_hash);
create index if not exists agr_1251_by_role on agr_1251 (dataset_id, role, object, field);

create table if not exists analyses (
  id uuid primary key default gen_random_uuid(),
  title text not null default '',
  status text not null check (status in ('completed','failed','finalized')),
  created_by text not null,
  created_at timestamptz not null default now(),
  input jsonb not null,
  dataset_refs jsonb not null,
  config_version int not null,
  config_snapshot jsonb not null,
  algorithm_version text not null,
  result jsonb not null,
  llm jsonb not null default '{"status":"not_run"}'::jsonb,
  duration_ms int not null default 0,
  finalized_by text,
  finalized_at timestamptz,
  final_role_name text
);
create index if not exists analyses_created on analyses (created_at desc);

-- Append-only: the latest row per (analysis_id, item_key) is the current decision.
create table if not exists decisions (
  id bigserial primary key,
  analysis_id uuid not null references analyses(id) on delete cascade,
  item_key text not null,
  action text not null check (action in ('accept','edit','reject')),
  values jsonb,
  role_name text,
  comment text not null default '',
  wildcard_acknowledged boolean not null default false,
  reviewer text not null,
  decided_at timestamptz not null default now()
);
create index if not exists decisions_by_analysis on decisions (analysis_id, item_key, id desc);

create table if not exists llm_calls (
  id bigserial primary key,
  analysis_id uuid not null references analyses(id) on delete cascade,
  batch int not null,
  attempt int not null,
  provider text not null,
  model text not null,
  prompt_version text not null,
  prompt_sha256 text not null,
  prompt_chars int not null,
  status text not null,
  response text,
  validation_errors jsonb not null default '[]'::jsonb,
  latency_ms int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists llm_calls_by_analysis on llm_calls (analysis_id, id);

-- Audit log is never updated; retention deletes only rows older than the audit retention period.
create table if not exists audit_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  entity text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb
);
create index if not exists audit_log_at on audit_log (at desc);
create index if not exists audit_log_entity on audit_log (entity, entity_id);
`;
