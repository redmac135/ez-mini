-- ez-phase: expand
-- ez-distance: one table of synced pages per account. A page is a name, the text that
-- describes who is close to whom, and where everyone was last drawn; they live in `data` and
-- the API Worker checks their shape. Rows are never removed by the app: a delete is a
-- `deleted_at` tombstone so it syncs to every device. Only adds objects, so the previous Worker
-- keeps working.

create schema if not exists distance;

grant usage on schema distance to authenticated, service_role;

create table if not exists distance.pages (
	id uuid primary key,
	user_id uuid not null references auth.users (id) on delete cascade,
	data jsonb not null default '{}'::jsonb,
	created_at timestamptz not null,
	updated_at timestamptz not null,
	sync_updated_at timestamptz not null default clock_timestamp(),
	deleted_at timestamptz,
	constraint distance_pages_data_object check (jsonb_typeof(data) = 'object'),
	constraint distance_pages_data_size check (pg_column_size(data) <= 65536)
);

create or replace function distance.set_page_sync_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
	new.sync_updated_at = clock_timestamp();
	return new;
end;
$$;

drop trigger if exists set_distance_page_sync_updated_at on distance.pages;
create trigger set_distance_page_sync_updated_at
	before insert or update on distance.pages
	for each row execute function distance.set_page_sync_updated_at();

create index if not exists distance_pages_user_created_idx
	on distance.pages (user_id, created_at, id);

create index if not exists distance_pages_user_sync_updated_idx
	on distance.pages (user_id, sync_updated_at);

alter table distance.pages enable row level security;

drop policy if exists "Users can read their distance pages" on distance.pages;
create policy "Users can read their distance pages"
	on distance.pages for select to authenticated
	using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their distance pages" on distance.pages;
create policy "Users can insert their distance pages"
	on distance.pages for insert to authenticated
	with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their distance pages" on distance.pages;
create policy "Users can update their distance pages"
	on distance.pages for update to authenticated
	using ((select auth.uid()) = user_id)
	with check ((select auth.uid()) = user_id);

grant select, insert, update on distance.pages to authenticated;
revoke all on distance.pages from anon;
