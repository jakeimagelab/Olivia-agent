alter table public.kiosk_projects
  add column grid_columns smallint not null default 10 check (grid_columns between 1 and 30),
  add column grid_rows smallint not null default 12 check (grid_rows between 1 and 30),
  add column grid_center_column smallint not null default 4 check (grid_center_column >= 1),
  add column grid_center_row smallint not null default 5 check (grid_center_row >= 1),
  add column grid_center_width smallint not null default 4 check (grid_center_width >= 1),
  add column grid_center_height smallint not null default 4 check (grid_center_height >= 1),
  add column grid_theme text not null default 'dark' check (grid_theme in ('dark', 'light')),
  add column photo_enlarge_enabled boolean not null default false,
  add column photo_qr_enabled boolean not null default false,
  add constraint kiosk_projects_grid_center_fits check (
    grid_center_column + grid_center_width - 1 <= grid_columns
    and grid_center_row + grid_center_height - 1 <= grid_rows
    and grid_center_width * grid_center_height < grid_columns * grid_rows
  );

alter table public.kiosk_photos
  drop constraint kiosk_photos_grid_slot_check,
  add constraint kiosk_photos_grid_slot_check check (grid_slot between 1 and 900);

-- Fill available slots from the center block outward, with a stable per-project tie-break.
create or replace function public.kiosk_assign_photo_grid_slot(p_project_id uuid, p_photo_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_project public.kiosk_projects%rowtype;
  v_enabled boolean;
  v_photo_cells integer;
  v_stride integer;
  v_photo public.kiosk_photos%rowtype;
  v_slot smallint;
  v_span smallint;
begin
  select project.* into v_project
    from public.kiosk_projects as project
    where project.id = p_project_id for update;
  if not found then return; end if;
  v_enabled := v_project.grid_mode_enabled;

  select * into v_photo from public.kiosk_photos as photo
    where photo.project_id = p_project_id and photo.id = p_photo_id;
  if not found then return; end if;

  v_span := coalesce(v_photo.grid_span_override, case when v_photo.width > v_photo.height then 2 else 1 end);
  if (v_project.grid_columns, v_project.grid_rows, v_project.grid_center_column, v_project.grid_center_row,
      v_project.grid_center_width, v_project.grid_center_height, v_project.grid_theme)
     <> (10, 12, 4, 5, 4, 4, 'dark') then
    -- Store group spans only if the canonical portrait screen gives the cells a portrait shape.
    if (1004 - 4 * (v_project.grid_columns - 1)) * v_project.grid_rows
       >= ((case when v_project.grid_theme = 'light' then 1282 else 1286 end)
           - 4 * (v_project.grid_rows - 1)) * v_project.grid_columns then
      v_span := 1;
    end if;
    if v_photo.grid_slot is not null and (v_photo.grid_span = v_span or v_span = 1) then
      v_slot := v_photo.grid_slot;
    elsif v_enabled or v_photo.grid_slot is not null then
      v_photo_cells := v_project.grid_columns * v_project.grid_rows
        - v_project.grid_center_width * v_project.grid_center_height;
      -- The light reference fills slots with stride 37. Pick the next coprime stride
      -- for layouts where 37 would skip cells.
      select stride into v_stride
      from generate_series(37, 37 + v_photo_cells - 1) as strides(stride)
      where gcd(stride, v_photo_cells) = 1
      order by stride limit 1;

      with positions as (
        select cell, (cell - 1) / v_project.grid_columns + 1 as row_number,
          (cell - 1) % v_project.grid_columns + 1 as column_number
        from generate_series(1, v_project.grid_columns * v_project.grid_rows) as cells(cell)
      ), photo_cells as (
        select cell, column_number, row_number() over (order by cell) - 1 as cell_index,
          greatest(v_project.grid_center_row - row_number,
            row_number - (v_project.grid_center_row + v_project.grid_center_height - 1), 0) ^ 2
          + greatest(v_project.grid_center_column - column_number,
            column_number - (v_project.grid_center_column + v_project.grid_center_width - 1), 0) ^ 2 as distance
        from positions
        where not (row_number between v_project.grid_center_row and v_project.grid_center_row + v_project.grid_center_height - 1
          and column_number between v_project.grid_center_column and v_project.grid_center_column + v_project.grid_center_width - 1)
      ), occupied as (
        select photo.grid_slot + used.added_cell as cell
        from public.kiosk_photos as photo
        cross join lateral generate_series(0, photo.grid_span - 1) as used(added_cell)
        where photo.project_id = p_project_id and photo.id <> p_photo_id and photo.grid_slot is not null
      ), free_cells as (
        select candidate.*
        from photo_cells as candidate
        where not exists (select 1 from occupied where occupied.cell = candidate.cell)
      ), scatter as (
        select (step * v_stride) % v_photo_cells as cell_index, step
        from generate_series(0, v_photo_cells - 1) as steps(step)
      )
      select candidate.cell into v_slot
      from free_cells as candidate
      join scatter on scatter.cell_index = candidate.cell_index
      left join free_cells as neighbor
        on neighbor.cell = candidate.cell + 1 and candidate.column_number < v_project.grid_columns
      where v_span = 1 or neighbor.cell is not null
      order by
        case when v_photo.grid_slot = candidate.cell then 0 else 1 end,
        case when v_project.grid_theme = 'light' then scatter.step
          when v_span = 2 then least(candidate.distance, neighbor.distance) else candidate.distance end,
        md5(p_project_id::text || ':' || candidate.cell::text),
        candidate.cell
      limit 1;
    end if;

    update public.kiosk_photos as photo set grid_slot = v_slot, grid_span = v_span
      where photo.project_id = p_project_id and photo.id = p_photo_id
        and (photo.grid_slot, photo.grid_span) is distinct from (v_slot, v_span);
    return;
  end if;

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

-- Changing a project's layout invalidates only its slots. Reapply the chosen
-- order to existing photos, while enabling a grid alone keeps old assignments.
create or replace function public.kiosk_fill_grid_when_enabled()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_photo_id uuid;
begin
  if (new.grid_columns, new.grid_rows, new.grid_center_column, new.grid_center_row,
      new.grid_center_width, new.grid_center_height, new.grid_theme)
     is distinct from
     (old.grid_columns, old.grid_rows, old.grid_center_column, old.grid_center_row,
      old.grid_center_width, old.grid_center_height, old.grid_theme) then
    update public.kiosk_photos set grid_slot = null
      where project_id = new.id and grid_slot is not null;
  end if;
  if not new.grid_mode_enabled then return new; end if;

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

drop trigger kiosk_fill_grid_when_enabled on public.kiosk_projects;
create trigger kiosk_fill_grid_when_enabled
after update of grid_mode_enabled, grid_columns, grid_rows, grid_center_column, grid_center_row,
  grid_center_width, grid_center_height, grid_theme on public.kiosk_projects
for each row when (
  (new.grid_mode_enabled and not old.grid_mode_enabled)
  or (new.grid_columns, new.grid_rows, new.grid_center_column, new.grid_center_row,
      new.grid_center_width, new.grid_center_height, new.grid_theme)
     is distinct from
     (old.grid_columns, old.grid_rows, old.grid_center_column, old.grid_center_row,
      old.grid_center_width, old.grid_center_height, old.grid_theme)
)
execute function public.kiosk_fill_grid_when_enabled();

notify pgrst, 'reload schema';
