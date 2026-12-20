-- =====================================================================
-- SOCIAL MEDIA COMMAND CENTER — database schema (Supabase / Postgres)
-- Run this whole file once in Supabase > SQL Editor > New query > Run.
-- It is safe to run again: it only creates what is missing.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

-- One row per person who can sign in. Created automatically on sign-up / invite.
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text,
  full_name   text,
  role        text not null default 'viewer'
              check (role in ('admin','editor','viewer','disabled')),
  created_at  timestamptz not null default now()
);

-- One row per business workspace (The Glam Realtor, West Tech Energy, ...).
create table if not exists public.clients (
  id               uuid primary key default gen_random_uuid(),
  slug             text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  name             text not null check (length(name) between 1 and 120),
  short_name       text not null check (length(short_name) between 1 and 60),
  label            text,                          -- name shown in the sidebar switcher
  subtitle         text,                          -- e.g. "Real Estate"
  template         text not null default 'general'
                   check (template in ('realestate','energy','general')),
  default_platform text not null default 'Instagram',
  color            text not null default '#D5B5B4' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  pillars          text[] not null default '{}',
  notice           text,                          -- banner shown in the workspace
  profile          jsonb not null default '{}'::jsonb,   -- handle, voice, audience, brand...
  findings         jsonb not null default '{}'::jsonb,   -- "What's Working"
  report_notes     jsonb not null default '{}'::jsonb,   -- report challenges/opportunities/recs
  sort_order       int not null default 0,
  archived         boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Which non-admin users may open which business. Admins see everything.
create table if not exists public.client_access (
  client_id  uuid not null references public.clients(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (client_id, user_id)
);

-- Every piece of content, one table, separated by business (client_id) and kind.
--   ideas = Ideas, dev = Content Development, film = Filming, cal = Calendar,
--   res = Research, met = weekly analytics, aud = Post audits, camp = Campaigns
create table if not exists public.items (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients(id) on delete cascade,
  kind        text not null check (kind in ('ideas','dev','film','cal','res','met','aud','camp')),
  data        jsonb not null default '{}'::jsonb check (pg_column_size(data) < 200000),
  title       text generated always as (coalesce(nullif(data->>'title',''), data->>'kind', data->>'week')) stored,
  status      text generated always as (data->>'status') stored,
  item_date   text generated always as (nullif(coalesce(data->>'date', data->>'week'), '')) stored,
  created_by  uuid default auth.uid() references public.profiles(id) on delete set null,
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists items_client_kind_idx on public.items (client_id, kind);
create index if not exists items_client_date_idx on public.items (client_id, item_date);

-- Recent-activity feed shown on the dashboard.
create table if not exists public.activity (
  id         bigint generated always as identity primary key,
  client_id  uuid references public.clients(id) on delete cascade,
  user_id    uuid default auth.uid() references public.profiles(id) on delete set null,
  message    text not null check (length(message) <= 500),
  created_at timestamptz not null default now()
);
create index if not exists activity_client_idx on public.activity (client_id, created_at desc);

-- Personal preferences (selected business, theme, report type).
create table if not exists public.user_settings (
  user_id    uuid primary key default auth.uid() references public.profiles(id) on delete cascade,
  prefs      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Workspace-wide settings (app name, tagline, default theme). Single row.
create table if not exists public.app_settings (
  id         int primary key default 1 check (id = 1),
  settings   jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into public.app_settings (id, settings)
values (1, '{"appName":"SOCIAL STUDIO","tagline":"MARKETING COMMAND CENTER","palette":"warm"}')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 2. Permission helpers (used by the security policies below)
-- ---------------------------------------------------------------------
create or replace function public.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select role = 'admin' from public.profiles where id = auth.uid()), false)
$$;

create or replace function public.can_read_client(cid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_admin() or exists (
    select 1 from public.client_access a
    join public.profiles p on p.id = a.user_id
    where a.user_id = auth.uid() and a.client_id = cid and p.role in ('editor','viewer'))
$$;

create or replace function public.can_edit_client(cid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_admin() or exists (
    select 1 from public.client_access a
    join public.profiles p on p.id = a.user_id
    where a.user_id = auth.uid() and a.client_id = cid and p.role = 'editor')
$$;

-- ---------------------------------------------------------------------
-- 3. Triggers
-- ---------------------------------------------------------------------

-- Create a profile row whenever a user is created in Supabase Auth.
-- New users start as 'viewer' with access to nothing until an admin grants it.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, role)
  values (new.id, new.email, 'viewer')
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Profiles for any users that existed before this script ran.
insert into public.profiles (id, email)
select id, email from auth.users
on conflict (id) do nothing;

-- Keep updated_at / updated_by current.
create or replace function public.touch_row() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  if tg_table_name = 'items' then new.updated_by := auth.uid(); end if;
  return new;
end $$;

drop trigger if exists items_touch on public.items;
create trigger items_touch before update on public.items for each row execute function public.touch_row();
drop trigger if exists clients_touch on public.clients;
create trigger clients_touch before update on public.clients for each row execute function public.touch_row();
drop trigger if exists user_settings_touch on public.user_settings;
create trigger user_settings_touch before update on public.user_settings for each row execute function public.touch_row();
drop trigger if exists app_settings_touch on public.app_settings;
create trigger app_settings_touch before update on public.app_settings for each row execute function public.touch_row();

-- Never allow the last administrator to be demoted or removed.
create or replace function public.protect_last_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'admin'
     and (tg_op = 'DELETE' or new.role <> 'admin')
     and not exists (select 1 from public.profiles where role = 'admin' and id <> old.id) then
    raise exception 'You cannot remove the last administrator.';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists profiles_protect_admin on public.profiles;
create trigger profiles_protect_admin before update or delete on public.profiles
  for each row execute function public.protect_last_admin();

-- Editors may change a business's content and brand profile,
-- but only admins may rename, archive, reorder or re-template it.
create or replace function public.guard_client_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() and auth.uid() is not null then
    if (new.slug, new.name, new.short_name, new.label, new.subtitle, new.template,
        new.default_platform, new.color, new.pillars, new.notice, new.sort_order, new.archived)
       is distinct from
       (old.slug, old.name, old.short_name, old.label, old.subtitle, old.template,
        old.default_platform, old.color, old.pillars, old.notice, old.sort_order, old.archived) then
      raise exception 'Only an administrator can change business settings.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists clients_guard on public.clients;
create trigger clients_guard before update on public.clients
  for each row execute function public.guard_client_update();

-- ---------------------------------------------------------------------
-- 4. Row Level Security — nobody sees anything unless a policy allows it
-- ---------------------------------------------------------------------
alter table public.profiles      enable row level security;
alter table public.clients       enable row level security;
alter table public.client_access enable row level security;
alter table public.items         enable row level security;
alter table public.activity      enable row level security;
alter table public.user_settings enable row level security;
alter table public.app_settings  enable row level security;

-- profiles: you can read your own; admins read and manage all.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
drop policy if exists profiles_admin_update on public.profiles;
create policy profiles_admin_update on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists profiles_admin_delete on public.profiles;
create policy profiles_admin_delete on public.profiles for delete to authenticated
  using (public.is_admin() and id <> auth.uid());

-- clients
drop policy if exists clients_select on public.clients;
create policy clients_select on public.clients for select to authenticated
  using (public.can_read_client(id));
drop policy if exists clients_insert on public.clients;
create policy clients_insert on public.clients for insert to authenticated
  with check (public.is_admin());
drop policy if exists clients_update on public.clients;
create policy clients_update on public.clients for update to authenticated
  using (public.can_edit_client(id)) with check (public.can_edit_client(id));
drop policy if exists clients_delete on public.clients;
create policy clients_delete on public.clients for delete to authenticated
  using (public.is_admin());

-- client_access
drop policy if exists access_select on public.client_access;
create policy access_select on public.client_access for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists access_admin_write on public.client_access;
create policy access_admin_write on public.client_access for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- items
drop policy if exists items_select on public.items;
create policy items_select on public.items for select to authenticated
  using (public.can_read_client(client_id));
drop policy if exists items_insert on public.items;
create policy items_insert on public.items for insert to authenticated
  with check (public.can_edit_client(client_id));
drop policy if exists items_update on public.items;
create policy items_update on public.items for update to authenticated
  using (public.can_edit_client(client_id)) with check (public.can_edit_client(client_id));
drop policy if exists items_delete on public.items;
create policy items_delete on public.items for delete to authenticated
  using (public.can_edit_client(client_id));

-- activity
drop policy if exists activity_select on public.activity;
create policy activity_select on public.activity for select to authenticated
  using (client_id is null and public.is_admin() or public.can_read_client(client_id));
drop policy if exists activity_insert on public.activity;
create policy activity_insert on public.activity for insert to authenticated
  with check (user_id = auth.uid() and (public.can_edit_client(client_id) or (client_id is null and public.is_admin())));
drop policy if exists activity_admin_delete on public.activity;
create policy activity_admin_delete on public.activity for delete to authenticated
  using (public.is_admin());

-- user_settings: only your own row.
drop policy if exists settings_own on public.user_settings;
create policy settings_own on public.user_settings for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- app_settings: any active user reads; only admins change.
drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings for select to authenticated
  using (coalesce(public.my_role(), 'disabled') <> 'disabled');
drop policy if exists app_settings_update on public.app_settings;
create policy app_settings_update on public.app_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------
-- 5. Grants — signed-out visitors (anon) get nothing at all
-- ---------------------------------------------------------------------
revoke all on public.profiles, public.clients, public.client_access, public.items,
              public.activity, public.user_settings, public.app_settings from anon;
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.clients, public.client_access,
      public.items, public.activity, public.user_settings to authenticated;
grant select, update on public.app_settings to authenticated;

revoke execute on function public.my_role(), public.is_admin(),
  public.can_read_client(uuid), public.can_edit_client(uuid) from public, anon;
grant execute on function public.my_role(), public.is_admin(),
  public.can_read_client(uuid), public.can_edit_client(uuid) to authenticated;
revoke execute on function public.handle_new_user(), public.protect_last_admin(),
  public.guard_client_update() from public, anon, authenticated;
