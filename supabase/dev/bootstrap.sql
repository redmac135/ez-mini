-- The parts of the production schema that predate supabase/migrations, created the way they
-- were observed in production (see supabase/tests/blank_page_sync_production_fixture.sql), so
-- the migrations apply to the local development database exactly as they did in production.
-- Only for the disposable database of supabase/dev; never run it anywhere else.
\set ON_ERROR_STOP on
create schema if not exists blank;
grant usage on schema blank to authenticated, anon, service_role;

create table if not exists blank.pages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on update cascade on delete cascade,
  title text not null default '', content text not null default '',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
alter table blank.pages enable row level security;
drop policy if exists pages_select on blank.pages;
drop policy if exists pages_insert on blank.pages;
drop policy if exists pages_update on blank.pages;
create policy pages_select on blank.pages for select to authenticated using (auth.uid() = user_id);
create policy pages_insert on blank.pages for insert to authenticated with check (auth.uid() = user_id);
create policy pages_update on blank.pages for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists blank_pages_updated_at on blank.pages;
create trigger blank_pages_updated_at before update on blank.pages for each row execute function public.set_updated_at();
grant all privileges on blank.pages to anon, authenticated, service_role;

-- The Worker's /settings route. Blank 4 no longer uses it, but the route still exists.
create table if not exists blank.user_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  active_page_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table blank.user_settings enable row level security;
drop policy if exists user_settings_own on blank.user_settings;
create policy user_settings_own on blank.user_settings for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update on blank.user_settings to authenticated;
