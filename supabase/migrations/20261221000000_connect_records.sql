-- ez-phase: expand
-- Easy Connect: one table of synced records per account. A record is a contact or an
-- interaction (a check-in or a meetup); its fields live in `data` and the API Worker checks
-- their shape. Rows are never removed by the app: a delete is a `deleted_at` tombstone so it
-- syncs to every device. Only adds objects, so the previous Worker keeps working.

create schema if not exists connect;

grant usage on schema connect to authenticated, service_role;

create table if not exists connect.records (
	id uuid primary key,
	user_id uuid not null references auth.users (id) on delete cascade,
	kind text not null,
	data jsonb not null default '{}'::jsonb,
	created_at timestamptz not null,
	updated_at timestamptz not null,
	sync_updated_at timestamptz not null default clock_timestamp(),
	deleted_at timestamptz,
	constraint connect_records_kind check (kind in ('contact', 'interaction')),
	constraint connect_records_data_object check (jsonb_typeof(data) = 'object'),
	constraint connect_records_data_size check (pg_column_size(data) <= 32768)
);

create or replace function connect.set_record_sync_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
	new.sync_updated_at = clock_timestamp();
	return new;
end;
$$;

drop trigger if exists set_connect_record_sync_updated_at on connect.records;
create trigger set_connect_record_sync_updated_at
	before insert or update on connect.records
	for each row execute function connect.set_record_sync_updated_at();

create index if not exists connect_records_user_created_idx
	on connect.records (user_id, created_at, id);

create index if not exists connect_records_user_sync_updated_idx
	on connect.records (user_id, sync_updated_at);

alter table connect.records enable row level security;

drop policy if exists "Users can read their Connect records" on connect.records;
create policy "Users can read their Connect records"
	on connect.records for select to authenticated
	using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their Connect records" on connect.records;
create policy "Users can insert their Connect records"
	on connect.records for insert to authenticated
	with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their Connect records" on connect.records;
create policy "Users can update their Connect records"
	on connect.records for update to authenticated
	using ((select auth.uid()) = user_id)
	with check ((select auth.uid()) = user_id);

grant select, insert, update on connect.records to authenticated;
revoke all on connect.records from anon;
