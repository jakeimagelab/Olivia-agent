-- Apply manually after 20261117_person_select_hybrid_delivery.sql.
-- Existing events and their review deliveries keep their current behavior.

alter table public.person_select_events
  add column if not exists delivery_mode text not null default 'review'
    constraint person_select_events_delivery_mode_check check (delivery_mode in ('review', 'gallery')),
  add column if not exists delivery_published_at timestamptz,
  add column if not exists brand_settings jsonb not null default '{}'::jsonb;

alter table public.person_select_deliveries
  add column if not exists delivery_kind text
    constraint person_select_deliveries_delivery_kind_check
    check (
      delivery_kind is null
      or (delivery_kind in ('portrait', 'closeup') and person_id is not null)
      or (delivery_kind in ('speaker', 'sketch', 'group') and person_id is null)
    );

-- A gallery import must never replace a review delivery with the same name.
drop index if exists public.person_select_deliveries_person_file_idx;
create unique index if not exists person_select_deliveries_person_file_idx
  on public.person_select_deliveries (event_id, person_id, normalized_file_name)
  where person_id is not null and delivery_kind is null;

drop index if exists public.person_select_deliveries_shared_file_idx;
create unique index if not exists person_select_deliveries_shared_file_idx
  on public.person_select_deliveries (event_id, coalesce(group_label, ''), normalized_file_name)
  where person_id is null and delivery_kind is null;

create unique index if not exists person_select_deliveries_gallery_person_file_idx
  on public.person_select_deliveries (event_id, delivery_kind, person_id, normalized_file_name)
  where person_id is not null and delivery_kind is not null;

create unique index if not exists person_select_deliveries_gallery_shared_file_idx
  on public.person_select_deliveries (event_id, delivery_kind, coalesce(group_label, ''), normalized_file_name)
  where person_id is null and delivery_kind is not null;

notify pgrst, 'reload schema';
