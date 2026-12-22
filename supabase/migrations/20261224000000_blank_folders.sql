-- ez-phase: expand
-- Blank: folders for pages (issue #52). Folders and where a page is filed are each account's
-- own: a page shared with someone sits in their Shared with me until they file it, and the
-- owner's folder names never reach the people a page is shared with.
--
-- Both tables sync like Connect records: the newer `updated_at` wins, and a folder is never
-- removed by the app, only marked `deleted_at`, so the delete reaches every device. Only adds
-- objects, so the previous Worker keeps working.

create table if not exists blank.folders (
	id uuid primary key,
	user_id uuid not null references auth.users (id) on delete cascade,
	parent_id uuid,
	name text not null,
	created_at timestamptz not null,
	updated_at timestamptz not null,
	sync_updated_at timestamptz not null default clock_timestamp(),
	deleted_at timestamptz,
	constraint blank_folders_name_length check (char_length(btrim(name)) between 1 and 80),
	constraint blank_folders_not_own_parent check (parent_id is null or parent_id <> id)
);

-- Where this account files a page: one row per account and page. A null folder is the top
-- level (Pages, or Shared with me for a page shared with the account).
create table if not exists blank.page_placements (
	user_id uuid not null references auth.users (id) on delete cascade,
	page_id uuid not null,
	folder_id uuid,
	updated_at timestamptz not null,
	sync_updated_at timestamptz not null default clock_timestamp(),
	primary key (user_id, page_id)
);

create or replace function blank.set_folder_sync_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
	new.sync_updated_at = clock_timestamp();
	return new;
end;
$$;

drop trigger if exists set_blank_folder_sync_updated_at on blank.folders;
create trigger set_blank_folder_sync_updated_at
	before insert or update on blank.folders
	for each row execute function blank.set_folder_sync_updated_at();

drop trigger if exists set_blank_page_placement_sync_updated_at on blank.page_placements;
create trigger set_blank_page_placement_sync_updated_at
	before insert or update on blank.page_placements
	for each row execute function blank.set_folder_sync_updated_at();

create index if not exists blank_folders_user_sync_updated_idx
	on blank.folders (user_id, sync_updated_at);

create index if not exists blank_page_placements_user_sync_updated_idx
	on blank.page_placements (user_id, sync_updated_at);

alter table blank.folders enable row level security;
alter table blank.page_placements enable row level security;

drop policy if exists "Users can read their folders" on blank.folders;
create policy "Users can read their folders"
	on blank.folders for select to authenticated
	using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their folders" on blank.folders;
create policy "Users can insert their folders"
	on blank.folders for insert to authenticated
	with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their folders" on blank.folders;
create policy "Users can update their folders"
	on blank.folders for update to authenticated
	using ((select auth.uid()) = user_id)
	with check ((select auth.uid()) = user_id);

drop policy if exists "Users can read their page placements" on blank.page_placements;
create policy "Users can read their page placements"
	on blank.page_placements for select to authenticated
	using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their page placements" on blank.page_placements;
create policy "Users can insert their page placements"
	on blank.page_placements for insert to authenticated
	with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their page placements" on blank.page_placements;
create policy "Users can update their page placements"
	on blank.page_placements for update to authenticated
	using ((select auth.uid()) = user_id)
	with check ((select auth.uid()) = user_id);

grant select, insert, update on blank.folders to authenticated;
grant select, insert, update on blank.page_placements to authenticated;
revoke all on blank.folders from anon;
revoke all on blank.page_placements from anon;
