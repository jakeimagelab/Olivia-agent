create table public.bridge_selections (
  id uuid primary key default gen_random_uuid(),
  folder_key text not null unique,
  nas_path text,
  local_label text not null,
  source text not null check (source in ('olivia', 'adobe', 'both')),
  selected_files text[] not null default '{}',
  ratings jsonb not null default '{}',
  color_labels jsonb not null default '{}',
  excluded text[] not null default '{}',
  selection_state jsonb not null default '{}',
  client_id uuid references public.clients(id) on delete set null,
  workflow_run_id uuid references public.workflow_runs(id) on delete set null,
  updated_at timestamptz not null default now()
);

create index bridge_selections_recent_idx on public.bridge_selections (updated_at desc);
alter table public.bridge_selections enable row level security;
revoke all on public.bridge_selections from public, anon, authenticated;
grant select, insert, update, delete on public.bridge_selections to service_role;

-- The comparison and write are atomic, including when two clients first open the same folder.
create function public.save_bridge_selection(snapshot jsonb)
returns setof public.bridge_selections
language sql
security invoker
set search_path = ''
as $$
  insert into public.bridge_selections as existing (
    folder_key, nas_path, local_label, source, selected_files, ratings, color_labels,
    excluded, selection_state, client_id, workflow_run_id, updated_at
  )
  select folder_key, nas_path, local_label, source, selected_files, ratings, color_labels,
    excluded, selection_state, client_id, workflow_run_id, updated_at
  from jsonb_populate_record(null::public.bridge_selections, snapshot)
  on conflict (folder_key) do update set
    nas_path = excluded.nas_path,
    local_label = excluded.local_label,
    source = excluded.source,
    selected_files = excluded.selected_files,
    ratings = excluded.ratings,
    color_labels = excluded.color_labels,
    excluded = excluded.excluded,
    selection_state = excluded.selection_state,
    client_id = coalesce(excluded.client_id, existing.client_id),
    workflow_run_id = coalesce(excluded.workflow_run_id, existing.workflow_run_id),
    updated_at = excluded.updated_at
  where existing.updated_at < excluded.updated_at
  returning existing.*;
$$;

revoke all on function public.save_bridge_selection(jsonb) from public, anon, authenticated;
grant execute on function public.save_bridge_selection(jsonb) to service_role;
