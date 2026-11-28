-- Performance Elite: perfil e métricas privados por conta.
-- Execute em Supabase Dashboard > SQL Editor. Seguro para reexecução.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default 'João' check (char_length(name) between 1 and 80),
  weight numeric(5,1) not null default 90 check (weight between 1 and 500),
  height numeric(5,1) not null default 186 check (height between 30 and 300),
  photo text not null default '',
  sleep_goal numeric(4,1) check (sleep_goal between 0 and 24),
  updated_at timestamptz not null default now()
);

alter table public.profiles add column if not exists sleep_goal numeric(4,1)
  check (sleep_goal between 0 and 24);

-- Cada registro de métricas tem seu próprio id e horário exato.
create table if not exists public.metrics (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  recorded_on date not null default current_date,
  recorded_at timestamptz not null default now(),
  hrv_ms numeric(6,2) check (hrv_ms between 0 and 500),
  rhr_bpm numeric(5,2) check (rhr_bpm between 20 and 250),
  sleep_hours numeric(4,2) check (sleep_hours between 0 and 24),
  "sleep_%" smallint check ("sleep_%" between 0 and 100),
  recovery_pct numeric(5,2) check (recovery_pct between 0 and 100),
  energy_pct numeric(5,2) check (energy_pct between 0 and 100),
  awakenings smallint check (awakenings between 0 and 50),
  deep_sleep numeric(4,2) check (deep_sleep between 0 and 24),
  sleep_hr_bpm numeric(5,2) check (sleep_hr_bpm between 20 and 250),
  spo2_avg numeric(5,2) check (spo2_avg between 50 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Adiciona colunas caso metrics já exista.
alter table public.metrics add column if not exists recorded_at timestamptz;
alter table public.metrics add column if not exists "sleep_%" smallint
  check ("sleep_%" between 0 and 100);
alter table public.metrics add column if not exists recovery_pct numeric(5,2)
  check (recovery_pct between 0 and 100);
alter table public.metrics add column if not exists energy_pct numeric(5,2)
  check (energy_pct between 0 and 100);
alter table public.metrics add column if not exists awakenings smallint
  check (awakenings between 0 and 50);
alter table public.metrics add column if not exists deep_sleep numeric(4,2)
  check (deep_sleep between 0 and 24);
alter table public.metrics add column if not exists sleep_hr_bpm numeric(5,2)
  check (sleep_hr_bpm between 20 and 250);
alter table public.metrics add column if not exists spo2_avg numeric(5,2)
  check (spo2_avg between 50 and 100);

-- Mantém os horários de linhas antigas sem depender de uma coluna notes.
update public.metrics
set recorded_at = coalesce(updated_at, recorded_on::timestamptz, created_at, now())
where recorded_at is null;
alter table public.metrics alter column recorded_at set default now();
alter table public.metrics alter column recorded_at set not null;

-- Remove a antiga regra de um registro por dia.
alter table public.metrics drop constraint if exists metrics_one_record_per_day;
alter table public.metrics drop constraint if exists metrics_user_id_recorded_on_key;
drop index if exists public.metrics_user_date_idx;
create index if not exists metrics_user_recorded_at_idx
  on public.metrics (user_id, recorded_at desc);

-- Apaga apenas resíduos explicitamente marcados pela antiga ferramenta demo.
-- A verificação dinâmica permite rodar isto mesmo se metrics não tiver notes.
do $cleanup$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'metrics' and column_name = 'notes'
  ) then
    execute 'delete from public.metrics where notes like ''SIMULACAO:%''';
  end if;
end;
$cleanup$;

-- Remove RPCs da antiga ferramenta de simulação, caso tenham sido instaladas.
drop function if exists public.simulate_own_recovery_history(date, date, jsonb);
drop function if exists public.simulate_recovery_history(date, date, jsonb);

-- Segurança: cada conta acessa somente suas próprias linhas.
alter table public.profiles enable row level security;
alter table public.metrics enable row level security;

grant select, insert, update on table public.profiles to authenticated;
grant select, insert, update, delete on table public.metrics to authenticated;

drop policy if exists "profiles select own" on public.profiles;
create policy "profiles select own" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

drop policy if exists "profiles insert own" on public.profiles;
create policy "profiles insert own" on public.profiles
  for insert to authenticated with check ((select auth.uid()) = id);

drop policy if exists "profiles update own" on public.profiles;
create policy "profiles update own" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop policy if exists "metrics select own" on public.metrics;
create policy "metrics select own" on public.metrics
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "metrics insert own" on public.metrics;
create policy "metrics insert own" on public.metrics
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "metrics update own" on public.metrics;
create policy "metrics update own" on public.metrics
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "metrics delete own" on public.metrics;
create policy "metrics delete own" on public.metrics
  for delete to authenticated using ((select auth.uid()) = user_id);

notify pgrst, 'reload schema';