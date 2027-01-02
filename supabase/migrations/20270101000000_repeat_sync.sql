-- ez-phase: expand
-- ez-repeat's tables, which were made by hand before this folder existed, and the sync cursor that
-- the other apps have. In production only the cursor, its triggers and the grants are new: the rest
-- is there already and stays as it is. In a new database this makes the tables whole.
--
-- `sync_updated_at` is when the server last stored a row, so a device can ask for what changed.
-- `updated_at` becomes what it is in the other apps: when the person made the edit, by their device.
-- The old trigger put the server's time there, so an edit made offline earlier could beat a newer one.
-- The previous Worker works with both, because it only stores and returns `updated_at`.

create schema if not exists repeat;

grant usage on schema repeat to authenticated, service_role;

create table if not exists repeat.habits (
	id uuid primary key default gen_random_uuid(),
	user_id uuid not null default auth.uid()
		references auth.users (id) on update cascade on delete cascade,
	title text not null default '',
	target_count integer not null default 1,
	recurrence jsonb not null default '{"type": "days", "interval": 1}'::jsonb,
	replaces_habit_id uuid references repeat.habits (id) on update cascade on delete set null,
	archived_at timestamptz,
	deleted_at timestamptz,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	constraint habits_user_id_id_key unique (user_id, id),
	constraint habits_title_not_blank check (length(trim(both from title)) > 0),
	constraint habits_target_count_positive check (target_count > 0),
	constraint habits_recurrence_shape check (
		jsonb_typeof(recurrence) = 'object'
		and recurrence ? 'type'
		and recurrence ->> 'type' in ('days', 'weeks', 'daysOfWeek')
		and (
			recurrence ->> 'type' <> 'daysOfWeek'
			or (recurrence ? 'days' and jsonb_typeof(recurrence -> 'days') = 'array')
		)
	)
);

create table if not exists repeat.completions (
	user_id uuid not null default auth.uid()
		references auth.users (id) on update cascade on delete cascade,
	habit_id uuid not null,
	completed_on date not null,
	count integer not null default 0,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	primary key (habit_id, completed_on),
	constraint completions_user_habit_fkey foreign key (user_id, habit_id)
		references repeat.habits (user_id, id) on update cascade on delete cascade,
	constraint completions_count_nonnegative check (count >= 0)
);

create index if not exists habits_user_active_idx
	on repeat.habits (user_id, archived_at, deleted_at);
create index if not exists habits_replaces_idx
	on repeat.habits (replaces_habit_id) where replaces_habit_id is not null;
create index if not exists completions_user_day_idx
	on repeat.completions (user_id, completed_on);

-- The cursor.
alter table repeat.habits
	add column if not exists sync_updated_at timestamptz not null default clock_timestamp();
alter table repeat.completions
	add column if not exists sync_updated_at timestamptz not null default clock_timestamp();

create or replace function repeat.set_sync_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
	new.sync_updated_at = clock_timestamp();
	return new;
end;
$$;

drop trigger if exists repeat_habits_updated_at on repeat.habits;
drop trigger if exists set_repeat_habit_sync_updated_at on repeat.habits;
create trigger set_repeat_habit_sync_updated_at
	before insert or update on repeat.habits
	for each row execute function repeat.set_sync_updated_at();

drop trigger if exists repeat_completions_updated_at on repeat.completions;
drop trigger if exists set_repeat_completion_sync_updated_at on repeat.completions;
create trigger set_repeat_completion_sync_updated_at
	before insert or update on repeat.completions
	for each row execute function repeat.set_sync_updated_at();

create index if not exists habits_user_sync_updated_idx
	on repeat.habits (user_id, sync_updated_at);
create index if not exists completions_user_sync_updated_idx
	on repeat.completions (user_id, sync_updated_at);

alter table repeat.habits enable row level security;
alter table repeat.completions enable row level security;

drop policy if exists "user can view own habits" on repeat.habits;
create policy "user can view own habits" on repeat.habits
	for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "user can insert own habits" on repeat.habits;
create policy "user can insert own habits" on repeat.habits
	for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "user can update own habits" on repeat.habits;
create policy "user can update own habits" on repeat.habits
	for update to authenticated
	using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "user can view own completions" on repeat.completions;
create policy "user can view own completions" on repeat.completions
	for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "user can insert own completions" on repeat.completions;
create policy "user can insert own completions" on repeat.completions
	for insert to authenticated with check ((select auth.uid()) = user_id);
drop policy if exists "user can update own completions" on repeat.completions;
create policy "user can update own completions" on repeat.completions
	for update to authenticated
	using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select, insert, update on repeat.habits, repeat.completions to authenticated;
revoke all on repeat.habits, repeat.completions from anon;
