-- Restrict Auth signup to one configured Admin email. No email is inserted by this migration;
-- the owner must configure app_settings before the first signup (secure default: all signups fail).
create table public.app_settings (
  key text primary key,
  value text not null check (char_length(value) <= 254),
  updated_at timestamptz not null default now()
);

alter table public.app_settings enable row level security;
revoke all on table public.app_settings from anon, authenticated;
grant select on table public.app_settings to service_role;

create or replace function public.handle_worldstream_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  allowed_email text;
begin
  select setting.value into allowed_email
  from public.app_settings as setting
  where setting.key = 'admin_email';

  if allowed_email is null or pg_catalog.btrim(allowed_email) = '' then
    raise exception 'Admin signup is not configured' using errcode = '42501';
  end if;

  if pg_catalog.lower(coalesce(new.email, '')) <> pg_catalog.lower(pg_catalog.btrim(allowed_email)) then
    raise exception 'Registration is closed for this email' using errcode = '42501';
  end if;

  insert into public.app_users (id, email, role)
  values (new.id, coalesce(new.email, ''), 'admin');
  return new;
end;
$$;

revoke all on function public.handle_worldstream_new_user() from PUBLIC, anon, authenticated;
