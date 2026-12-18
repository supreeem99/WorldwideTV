-- WorldStream TV unified app: private channels, closed signup bootstrap, and private icons.
-- Apply 20261218210000_restrict_admin_signup.sql and configure admin_email before signup.
create table public.app_users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  role text not null default 'viewer' check (role in ('admin', 'viewer')),
  created_at timestamptz not null default now()
);

create table public.channels (
  id text primary key check (char_length(id) between 1 and 80),
  name text not null check (char_length(name) between 1 and 120),
  url text not null,
  category text not null default '' check (char_length(category) <= 60),
  country text not null default '' check (char_length(country) <= 60),
  format text not null default 'MPEG-TS' check (format in ('HLS', 'MPEG-TS', 'Video')),
  icon_path text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index channels_created_at_idx on public.channels(created_at desc);

alter table public.app_users enable row level security;
alter table public.channels enable row level security;

-- Browser/direct API roles receive no table access. Only the Node server uses service_role.
revoke all on table public.app_users from anon, authenticated;
revoke all on table public.channels from anon, authenticated;
grant select on table public.app_users to service_role;
grant select, insert, update, delete on table public.channels to service_role;

-- Secure bootstrap: signup stays closed until the restriction migration and email policy are applied.
create or replace function public.handle_worldstream_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Admin signup is not configured' using errcode = '42501';
  return new;
end;
$$;

revoke all on function public.handle_worldstream_new_user() from PUBLIC, anon, authenticated;

create trigger on_auth_user_created_worldstream
after insert on auth.users
for each row execute function public.handle_worldstream_new_user();

-- Icons are normalized to PNG by the server and served through /api/icons/:id.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('channel-icons', 'channel-icons', false, 2097152, array['image/png'])
on conflict (id) do update set
  public = false,
  file_size_limit = 2097152,
  allowed_mime_types = array['image/png'];

create policy "Service role manages WorldStream icons"
on storage.objects for all to service_role
using (bucket_id = 'channel-icons')
with check (bucket_id = 'channel-icons');
