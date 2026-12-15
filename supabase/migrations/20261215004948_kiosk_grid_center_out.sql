-- Fill available slots from the center block outward, with a stable per-project tie-break.
create or replace function public.kiosk_assign_photo_grid_slot(p_project_id uuid, p_photo_id uuid)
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
      select cell, column_number,
        greatest(5 - row_number, row_number - 8, 0) ^ 2
          + greatest(4 - column_number, column_number - 7, 0) ^ 2 as distance,
        case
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
    ), free_cells as (
      select photo_cells.*, occupied.cells
      from photo_cells cross join occupied
      where not (cell = any(occupied.cells))
    )
    select candidate.cell into v_slot
    from free_cells as candidate
    left join free_cells as neighbor
      on neighbor.cell = candidate.cell + 1 and candidate.column_number < 10
    where v_span = 1 or neighbor.cell is not null
    order by
      -- Preserve intact pairs for groups. Reuse any adjacent cells if none remain.
      case when v_span = 2 and candidate.mate is distinct from neighbor.cell then 1 else 0 end,
      case
        when v_photo.grid_slot = candidate.cell or (v_span = 2 and v_photo.grid_slot = neighbor.cell) then 0
        when v_span = 1 and (candidate.mate is null or candidate.mate = any(candidate.cells)) then 1
        else 2
      end,
      case when v_span = 2 then least(candidate.distance, neighbor.distance) else candidate.distance end,
      md5(p_project_id::text || ':' || candidate.cell::text),
      candidate.cell
    limit 1;
  end if;

  update public.kiosk_photos as photo set grid_slot = v_slot, grid_span = v_span
    where photo.project_id = p_project_id and photo.id = p_photo_id
      and (photo.grid_slot, photo.grid_span) is distinct from (v_slot, v_span);
end;
$$;
