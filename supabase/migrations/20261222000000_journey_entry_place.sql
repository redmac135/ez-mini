-- ez-phase: expand
-- Journey: an entry can carry a place, and an entry written for an earlier day records when it
-- was actually written. Both are optional and only added, so the previous Worker keeps working.
alter table journey.entries
	add column if not exists place text,
	add column if not exists written_at timestamptz;

alter table journey.entries drop constraint if exists journey_entries_place_length;
alter table journey.entries
	add constraint journey_entries_place_length check (place is null or char_length(place) <= 200);
