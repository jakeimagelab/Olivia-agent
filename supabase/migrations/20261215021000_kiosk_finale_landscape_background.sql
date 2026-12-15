alter table public.kiosk_projects
  add column if not exists grid_landscape_background_asset_id uuid;
