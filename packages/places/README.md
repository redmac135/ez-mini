# @ez/places

About 29,000 cities and towns, each with its position and time zone: every place in GeoNames'
cities15000 list (places with at least 15,000 people), without the neighbourhoods of bigger
cities, plus every place in Natural Earth's populated places (public domain), whose names and
labels the earlier list used and which still win, so cities saved before still match. State and
province names, used only where a country has two places with the same name, come from Natural
Earth too. Connect uses the list for the city
picker, its map and sorting by distance; journey uses it to name the city you're in as an entry's
default place, without asking any lookup service.

City data © GeoNames (geonames.org), licensed under CC BY 4.0.

The list is a separate chunk (`loadPlaces()`), so an app's startup never waits for it.
`scripts/generate-places.py` rebuilds `src/places-data.ts`; its header says where the inputs
come from.
