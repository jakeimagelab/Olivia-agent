alter table public.kiosk_projects
  add column if not exists search_enabled boolean not null default true,
  add column if not exists mail_request_enabled boolean not null default true;

notify pgrst, 'reload schema';
