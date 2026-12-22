-- ez-phase: expand
-- Journey: a place picked from search keeps its Google place id, so a map can find it again
-- later. Google's terms allow keeping the id but not the position, which is why no coordinates
-- are stored. Only added, so the previous Worker keeps working.
alter table journey.entries
	add column if not exists place_id text;

alter table journey.entries drop constraint if exists journey_entries_place_id_length;
alter table journey.entries
	add constraint journey_entries_place_id_length check (place_id is null or char_length(place_id) <= 512);
