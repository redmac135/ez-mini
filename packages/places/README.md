# @ez/places

About 7,300 cities from Natural Earth's populated places (public domain), each with its position
and time zone. Connect uses it for the city picker, its map and sorting by distance; journey uses
it to name the city you're in as an entry's default place, without asking any lookup service.

The list is a separate chunk (`loadPlaces()`), so an app's startup never waits for it.
`apps/ez-connect/scripts/generate-places.py` rebuilds `src/places-data.ts`.
