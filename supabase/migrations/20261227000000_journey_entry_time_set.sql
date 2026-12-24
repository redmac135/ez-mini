-- ez-phase: expand
-- Journey: an entry can be given a time of its own, apart from when it was written. The time
-- itself goes in created_at, which already orders entries; this says it was chosen. Entries from
-- before, and from clients that don't send it, have no chosen time. Only added, so the previous
-- Worker keeps working.
alter table journey.entries
	add column if not exists time_set boolean not null default false;
