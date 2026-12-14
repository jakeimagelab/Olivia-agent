alter table public.kiosk_projects
  add column grid_mode_enabled boolean not null default false,
  add column grid_slogan text not null default '',
  add column grid_background_asset_id uuid;

alter table public.kiosk_photos
  add column width integer check (width > 0),
  add column height integer check (height > 0),
  add column grid_span_override smallint check (grid_span_override in (1, 2)),
  add column grid_slot smallint check (grid_slot between 1 and 120),
  add column grid_span smallint not null default 1 check (grid_span in (1, 2));

create unique index kiosk_photos_grid_slot_idx on public.kiosk_photos(project_id, grid_slot)
  where grid_slot is not null;

-- Slots are 1-based row-major positions in the 10 x 12 grid.
-- Pair the cells horizontally around the center block. Singles take isolated cells
-- or the free half of a pair first, leaving intact pairs for later group photos.
create function public.kiosk_assign_photo_grid_slot(p_project_id uuid, p_photo_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_enabled boolean;
  v_photo public.kiosk_photos%rowtype;
  v_slot smallint;
  v_span smallint;
begin
  select project.grid_mode_enabled into v_enabled
    from public.kiosk_projects as project
    where project.id = p_project_id for update;
  if not found then return; end if;

  select * into v_photo from public.kiosk_photos as photo
    where photo.project_id = p_project_id and photo.id = p_photo_id;
  if not found then return; end if;

  v_span := coalesce(v_photo.grid_span_override, case when v_photo.width > v_photo.height then 2 else 1 end);
  if v_photo.grid_slot is not null and (v_photo.grid_span = v_span or v_span = 1) then
    v_slot := v_photo.grid_slot;
  elsif v_enabled or v_photo.grid_slot is not null then
    with positions as (
      select cell, (cell - 1) / 10 + 1 as row_number, (cell - 1) % 10 + 1 as column_number
      from generate_series(1, 120) as cell
    ), photo_cells as (
      select cell, case
        when row_number between 5 and 8 then
          case column_number
            when 1 then cell + 1 when 2 then cell - 1
            when 9 then cell + 1 when 10 then cell - 1
          end
        when column_number % 2 = 1 then cell + 1
        else cell - 1
      end as mate
      from positions where not (row_number between 5 and 8 and column_number between 4 and 7)
    ), occupied as (
      select coalesce(array_agg(photo.grid_slot + used.added_cell), '{}'::integer[]) as cells
      from public.kiosk_photos as photo
      cross join lateral generate_series(0, photo.grid_span - 1) as used(added_cell)
      where photo.project_id = p_project_id and photo.id <> p_photo_id and photo.grid_slot is not null
    )
    select cell into v_slot
    from photo_cells cross join occupied
    where not (cell = any(occupied.cells))
      and (v_span = 1 or (mate = cell + 1 and not (mate = any(occupied.cells))))
    order by
      case
        when v_photo.grid_slot in (cell, mate) then 0
        when v_span = 1 and (mate is null or mate = any(occupied.cells)) then 1
        else 2
      end,
      md5(p_project_id::text || ':' || least(cell, coalesce(mate, cell))::text),
      cell
    limit 1;
  end if;

  update public.kiosk_photos as photo set grid_slot = v_slot, grid_span = v_span
    where photo.project_id = p_project_id and photo.id = p_photo_id
      and (photo.grid_slot, photo.grid_span) is distinct from (v_slot, v_span);
end;
$$;

-- Keep the older upload RPC intact while atomically recording image dimensions and
-- allocating the new upload's position under the same project lock.
create function public.kiosk_ingest_photo(
  p_project_id uuid,
  p_token_hash text,
  p_file_name text,
  p_asset_id uuid,
  p_ocr_text text,
  p_matched_name text,
  p_match_status text,
  p_width integer,
  p_height integer
)
returns table (photo_id uuid, retired_asset_id uuid)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_photo_id uuid;
  v_retired_asset_id uuid;
begin
  perform 1 from public.kiosk_projects as project
    where project.id = p_project_id and project.upload_token_hash = p_token_hash for update;
  if not found then return; end if;

  select legacy.photo_id, legacy.retired_asset_id into v_photo_id, v_retired_asset_id
    from public.kiosk_ingest_photo(p_project_id, p_token_hash, p_file_name, p_asset_id,
      p_ocr_text, p_matched_name, p_match_status) as legacy;
  if not found then return; end if;

  update public.kiosk_photos as photo set width = p_width, height = p_height
    where photo.project_id = p_project_id and photo.id = v_photo_id;
  perform public.kiosk_assign_photo_grid_slot(p_project_id, v_photo_id);
  return query select v_photo_id, v_retired_asset_id;
end;
$$;

create function public.kiosk_set_photo_grid_span(
  p_project_id uuid,
  p_photo_id uuid,
  p_grid_span smallint
)
returns table (id uuid, grid_span_override smallint, grid_slot smallint, grid_span smallint)
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1 from public.kiosk_projects as project where project.id = p_project_id for update;
  if not found then return; end if;

  update public.kiosk_photos as photo set grid_span_override = p_grid_span
    where photo.project_id = p_project_id and photo.id = p_photo_id;
  if not found then return; end if;

  perform public.kiosk_assign_photo_grid_slot(p_project_id, p_photo_id);
  return query
    select photo.id, photo.grid_span_override, photo.grid_slot, photo.grid_span
    from public.kiosk_photos as photo where photo.project_id = p_project_id and photo.id = p_photo_id;
end;
$$;

create function public.kiosk_fill_grid_when_enabled()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_photo_id uuid;
begin
  for v_photo_id in
    select photo.id from public.kiosk_photos as photo
    where photo.project_id = new.id and photo.grid_slot is null
    order by photo.created_at, photo.id
  loop
    perform public.kiosk_assign_photo_grid_slot(new.id, v_photo_id);
  end loop;
  return new;
end;
$$;

create trigger kiosk_fill_grid_when_enabled
after update of grid_mode_enabled on public.kiosk_projects
for each row when (new.grid_mode_enabled and not old.grid_mode_enabled)
execute function public.kiosk_fill_grid_when_enabled();

revoke all on function public.kiosk_assign_photo_grid_slot(uuid, uuid),
  public.kiosk_ingest_photo(uuid, text, text, uuid, text, text, text, integer, integer),
  public.kiosk_set_photo_grid_span(uuid, uuid, smallint),
  public.kiosk_fill_grid_when_enabled() from public, anon, authenticated;
grant execute on function public.kiosk_assign_photo_grid_slot(uuid, uuid),
  public.kiosk_ingest_photo(uuid, text, text, uuid, text, text, text, integer, integer),
  public.kiosk_set_photo_grid_span(uuid, uuid, smallint),
  public.kiosk_fill_grid_when_enabled() to service_role;

notify pgrst, 'reload schema';
