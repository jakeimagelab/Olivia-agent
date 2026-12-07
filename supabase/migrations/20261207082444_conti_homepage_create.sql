alter table public.conti_runs
  add column if not exists hospital_name text,
  add column if not exists source_info jsonb,
  add column if not exists staff jsonb not null default '[]'::jsonb,
  add column if not exists profile_outfits jsonb not null default '[]'::jsonb;

create table if not exists public.conti_shoot_days (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.conti_runs(id) on delete cascade,
  label text not null,
  date date,
  place text not null default '',
  sort integer not null default 0
);

create index if not exists conti_shoot_days_run_idx on public.conti_shoot_days(run_id, sort);
alter table public.conti_shoot_days enable row level security;
revoke all on table public.conti_shoot_days from public, anon, authenticated;
grant select, insert, update, delete on table public.conti_shoot_days to service_role;
drop policy if exists "service role manages conti shoot days" on public.conti_shoot_days;
create policy "service role manages conti shoot days" on public.conti_shoot_days
  for all to service_role using (true) with check (true);

alter table public.conti_scenes
  add column if not exists shoot_day_id uuid references public.conti_shoot_days(id) on delete set null;
create index if not exists conti_scenes_shoot_day_idx on public.conti_scenes(shoot_day_id)
  where shoot_day_id is not null;

notify pgrst, 'reload schema';
