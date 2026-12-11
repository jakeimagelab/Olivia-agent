create table public.kiosk_projects (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text not null,
  event_name text not null,
  event_datetime text not null default '',
  venue text not null default '',
  brand_color text not null default '#1FA9C6' check (brand_color ~ '^#[A-Fa-f0-9]{6}$'),
  logo_asset_id uuid,
  upload_token_hash text not null check (upload_token_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now()
);

create function public.kiosk_name_key(value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(normalize(coalesce(value, ''), NFC), '[[:space:] 　]+', '', 'g');
$$;

create table public.kiosk_photos (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.kiosk_projects(id) on delete cascade,
  file_name text not null,
  asset_id uuid not null,
  ocr_text text not null default '',
  ocr_key text generated always as (public.kiosk_name_key(ocr_text)) stored,
  matched_name text,
  matched_name_key text generated always as (public.kiosk_name_key(matched_name)) stored,
  match_status text not null check (match_status in ('확정', '확인필요', '중복확인')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, file_name)
);

create index kiosk_photos_project_created_idx on public.kiosk_photos(project_id, created_at desc, id desc);
create index kiosk_photos_matched_name_idx on public.kiosk_photos(project_id, matched_name_key);

create table public.kiosk_requests (
  id uuid primary key,
  project_id uuid not null references public.kiosk_projects(id) on delete cascade,
  name text not null,
  organization text not null default '',
  phone text not null,
  email text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create index kiosk_requests_project_created_idx on public.kiosk_requests(project_id, created_at desc, id desc);

create table public.kiosk_request_items (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.kiosk_requests(id) on delete cascade,
  photo_id uuid not null references public.kiosk_photos(id) deferrable initially deferred,
  file_name text not null,
  position integer not null check (position >= 1),
  unique (request_id, position),
  unique (request_id, photo_id)
);

create index kiosk_request_items_photo_idx on public.kiosk_request_items(photo_id);

alter table public.kiosk_projects enable row level security;
alter table public.kiosk_photos enable row level security;
alter table public.kiosk_requests enable row level security;
alter table public.kiosk_request_items enable row level security;
revoke all on public.kiosk_projects, public.kiosk_photos, public.kiosk_requests, public.kiosk_request_items
  from public, anon, authenticated;
grant select, insert, update, delete on public.kiosk_projects, public.kiosk_photos, public.kiosk_requests,
  public.kiosk_request_items to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photo-kiosk', 'photo-kiosk', false, 4000000, array['image/jpeg', 'image/webp']);

-- Stage the new objects before updating the row. Return the retired version only after the upsert.
create function public.kiosk_ingest_photo(
  p_project_id uuid,
  p_token_hash text,
  p_file_name text,
  p_asset_id uuid,
  p_ocr_text text,
  p_matched_name text,
  p_match_status text
)
returns table (photo_id uuid, retired_asset_id uuid)
language plpgsql
set search_path = ''
as $$
declare
  v_retired_asset uuid;
begin
  perform 1 from public.kiosk_projects as project
    where project.id = p_project_id and project.upload_token_hash = p_token_hash
    for update;
  if not found then
    return;
  end if;

  select photo.asset_id into v_retired_asset
    from public.kiosk_photos as photo
    where photo.project_id = p_project_id and photo.file_name = p_file_name;

  return query
    insert into public.kiosk_photos as photo
      (project_id, file_name, asset_id, ocr_text, matched_name, match_status)
    values (p_project_id, p_file_name, p_asset_id, p_ocr_text, p_matched_name, p_match_status)
    on conflict (project_id, file_name) do update
    set asset_id = excluded.asset_id, ocr_text = excluded.ocr_text,
      matched_name = excluded.matched_name, match_status = excluded.match_status, updated_at = now()
    returning photo.id, v_retired_asset;
end;
$$;

create function public.kiosk_find_photos(p_project_id uuid, p_name text)
returns table (id uuid, file_name text, asset_id uuid, created_at timestamptz)
language sql
stable
set search_path = ''
as $$
  with name_key as (select public.kiosk_name_key(p_name) as value),
  use_exact as (
    select exists (
      select 1 from public.kiosk_photos as photo, name_key
      where photo.project_id = p_project_id and photo.matched_name_key = name_key.value
    ) as value
  )
  select photo.id, photo.file_name, photo.asset_id, photo.created_at
  from public.kiosk_photos as photo, name_key, use_exact
  where photo.project_id = p_project_id and name_key.value <> ''
    and case when use_exact.value then photo.matched_name_key = name_key.value
      else strpos(photo.ocr_key, name_key.value) > 0 end
  order by photo.created_at desc, photo.id desc;
$$;

-- Save the exact submitted photo IDs and database filenames in the same transaction.
create function public.kiosk_submit_request(
  p_id uuid,
  p_project_id uuid,
  p_name text,
  p_organization text,
  p_phone text,
  p_email text,
  p_photo_ids uuid[]
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_saved integer;
begin
  if coalesce(cardinality(p_photo_ids), 0) = 0 then
    return false;
  end if;

  insert into public.kiosk_requests (id, project_id, name, organization, phone, email)
    values (p_id, p_project_id, p_name, p_organization, p_phone, p_email)
    on conflict (id) do nothing;

  if not found then
    return exists (
      select 1 from public.kiosk_requests as request
      where request.id = p_id and request.project_id = p_project_id
        and request.name = p_name and request.organization = p_organization
        and request.phone = p_phone and request.email = p_email
        and p_photo_ids = (
          select array_agg(item.photo_id order by item.position)
          from public.kiosk_request_items as item where item.request_id = p_id
        )
    );
  end if;

  insert into public.kiosk_request_items (request_id, photo_id, file_name, position)
    select p_id, photo.id, photo.file_name, requested.position::integer
    from unnest(p_photo_ids) with ordinality as requested(id, position)
    join public.kiosk_photos as photo on photo.id = requested.id and photo.project_id = p_project_id;
  get diagnostics v_saved = row_count;

  if v_saved <> cardinality(p_photo_ids) then
    raise exception using errcode = '22023', message = 'Invalid kiosk request photo IDs';
  end if;
  return true;
end;
$$;

revoke all on function public.kiosk_name_key(text) from public, anon, authenticated;
revoke all on function public.kiosk_ingest_photo(uuid, text, text, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.kiosk_find_photos(uuid, text) from public, anon, authenticated;
revoke all on function public.kiosk_submit_request(uuid, uuid, text, text, text, text, uuid[]) from public, anon, authenticated;
grant execute on function public.kiosk_name_key(text),
  public.kiosk_ingest_photo(uuid, text, text, uuid, text, text, text),
  public.kiosk_find_photos(uuid, text),
  public.kiosk_submit_request(uuid, uuid, text, text, text, text, uuid[]) to service_role;
