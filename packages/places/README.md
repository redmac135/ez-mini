# @ez/places

Two city lists, each place with its position and time zone.

- **On the device** (`src/places-data.ts`): about 7,300 cities from Natural Earth's populated
  places (public domain). Connect searches it for the city picker, its map and sorting by
  distance, and journey uses it to name the city you're in, all offline. It is a separate chunk
  (`loadPlaces()`), so an app's startup never waits for it.
  `apps/ez-connect/scripts/generate-places.py` rebuilds it.
- **On the API** (`src/cities-data.ts`, `@ez/places/cities`): about 29,000 cities and towns, every
  place in GeoNames' cities15000 list (places with at least 15,000 people) without the
  neighbourhoods of bigger cities, plus every Natural Earth place, whose labels still win so
  cities saved before match. The API searches it (`GET /places/cities`) and names the city at a
  position (`GET /places/cities/nearest`), and apps add those answers when they are online.
  `scripts/generate-places.py` rebuilds it; its header says where the inputs come from.

City data © GeoNames (geonames.org), licensed under CC BY 4.0.

`searchPlaces` lists the biggest match first. Given a position it lists places within 300 km first,
then the same country, then the rest, and always keeps the biggest match. Journey searches that way;
connect doesn't, since its cities are where other people live.
