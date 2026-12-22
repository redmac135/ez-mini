"""Builds the API's city list (packages/places/src/cities-data.ts) from GeoNames.

    python3 packages/places/scripts/generate-places.py <cities15000.json> <countries.json> \
        <us_states.json> <ne_10m_populated_places.geojson> packages/places/src/cities-data.ts

The cities are GeoNames' cities15000 (every place with at least 15,000 people, about 34,000,
CC BY 4.0, geonames.org), read from the JSON copies in the geonamescache Python package
(cities15000.json, countries.json, us_states.json). GeoNames gives states and provinces as codes,
so their names come from Natural Earth's populated places (public domain), by the nearest
Natural Earth place in the same country. Neighbourhoods of a much bigger city are left out.
Every place the earlier Natural Earth list had keeps its label, so cities saved before match. A name is followed by its state or province only
where the country has two places with that name ("London, Ontario, Canada").

The short list kept on the device (src/places-data.ts) and the world map
(static/world-land.svg) come from apps/ez-connect/scripts/generate-places.py.
"""
import json, math, sys
from collections import Counter, defaultdict

cities_path, countries_path, states_path, ne_path, out_path = sys.argv[1:6]
cities = list(json.load(open(cities_path, encoding='utf-8')).values())
countries = json.load(open(countries_path, encoding='utf-8'))
states = json.load(open(states_path, encoding='utf-8'))
ne = json.load(open(ne_path, encoding='utf-8'))['features']

SHORT_NE = {'United States of America': 'USA', 'United Kingdom': 'UK', 'United Arab Emirates': 'UAE'}
SHORT = {'US': 'USA', 'GB': 'UK', 'AE': 'UAE'}
# Country names as Natural Earth spells them, as the earlier list did, so saved cities still match.
ne_country = defaultdict(Counter)
for f in ne:
    p = f['properties']
    if p.get('ISO_A2') and p.get('ADM0NAME'):
        ne_country[p['ISO_A2']][SHORT_NE.get(p['ADM0NAME'], p['ADM0NAME'])] += 1
country_name = {c['iso']: SHORT.get(c['iso'], c['name']) for c in countries.values()}
for cc, names in ne_country.items():
    country_name[cc] = names.most_common(1)[0][0]

# Region names: US states by code, everywhere else by majority of the nearest Natural Earth place.
ne_by_cc = defaultdict(list)
for f in ne:
    p = f['properties']
    if p.get('ADM1NAME') and p.get('ISO_A2'):
        ne_by_cc[p['ISO_A2']].append((p['LATITUDE'], p['LONGITUDE'], p['ADM1NAME']))

def km(a_lat, a_lon, b_lat, b_lon):
    r = math.pi / 180
    h = (math.sin((b_lat - a_lat) * r / 2) ** 2
         + math.cos(a_lat * r) * math.cos(b_lat * r) * math.sin((b_lon - a_lon) * r / 2) ** 2)
    return 2 * 6371 * math.asin(min(1, math.sqrt(h)))

votes = defaultdict(Counter)
for c in cities:
    best = None
    for lat, lon, name in ne_by_cc.get(c['countrycode'], []):
        d = km(c['latitude'], c['longitude'], lat, lon)
        if d < 80 and (best is None or d < best[0]):
            best = (d, name)
    if best:
        votes[(c['countrycode'], c['admin1code'])][best[1]] += 1
region_name = {key: counter.most_common(1)[0][0] for key, counter in votes.items()}
for code, state in states.items():
    region_name[('US', code)] = state['name']

rows = []
for c in cities:
    cc = c['countrycode']
    if cc not in country_name:
        continue
    rows.append(dict(name=c['name'].strip(), cc=cc, country=country_name[cc],
                     region=region_name.get((cc, c['admin1code']), ''),
                     lat=c['latitude'], lon=c['longitude'], tz=c.get('timezone') or '',
                     pop=c.get('population') or 0))
rows.sort(key=lambda r: -r['pop'])

# GeoNames counts big-city neighbourhoods as places of their own. Leave out a place that sits
# within 12 km of one at least five times its size, so a spot downtown names the city, not its
# neighbourhood; separate cities next to a big one, like Mississauga by Toronto, stay.
grid = defaultdict(list)
kept = []
for r in rows:
    gx, gy = int(r['lat'] * 5), int(r['lon'] * 5)
    near = False
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for o in grid[(gx + dx, gy + dy)]:
                if o['pop'] >= 5 * r['pop'] and km(r['lat'], r['lon'], o['lat'], o['lon']) < 12:
                    near = True
                    break
            if near: break
        if near: break
    if near:
        continue
    kept.append(r)
    grid[(gx, gy)].append(r)
rows = kept

# Every Natural Earth place keeps the label the earlier list gave it ("New York, USA",
# "Cologne, Germany"), so cities saved before still match: a GeoNames place that is the same
# town takes that label, and Natural Earth places GeoNames lacks are added as they were.
def fold(text):
    import unicodedata
    return ''.join(ch for ch in unicodedata.normalize('NFKD', text) if not unicodedata.combining(ch)).lower().strip()

ne_rows = []
for f in ne:
    p = f['properties']
    ne_rows.append(dict(name=p['NAME'], region=p.get('ADM1NAME') or '', cc=p.get('ISO_A2') or '',
                        country=SHORT_NE.get(p['ADM0NAME'], p['ADM0NAME']), lat=p['LATITUDE'],
                        lon=p['LONGITUDE'], tz=p.get('TIMEZONE') or '', pop=p.get('POP_MAX') or 0))
ne_same = Counter((r['name'], r['country']) for r in ne_rows)
for r in ne_rows:
    r['label'] = (f"{r['name']}, {r['region']}, {r['country']}"
                  if ne_same[(r['name'], r['country'])] > 1 and r['region'] else f"{r['name']}, {r['country']}")

names_of = {}
for c in cities:
    names_of[(c['countrycode'], round(c['latitude'], 4), round(c['longitude'], 4))] = \
        {fold(c['name'])} | {fold(n) for n in c.get('alternatenames') or []}
for r in rows:
    r['names'] = names_of.get((r['cc'], round(r['lat'], 4), round(r['lon'], 4)), {fold(r['name'])})

by_cell = defaultdict(list)
for r in rows:
    by_cell[(int(r['lat']), int(r['lon']))].append(r)
extra = []
for n in sorted(ne_rows, key=lambda r: -r['pop']):
    want = fold(n['name'])
    best = None
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for r in by_cell[(int(n['lat']) + dx, int(n['lon']) + dy)]:
                if r.get('label') or r['cc'] != n['cc']:
                    continue
                d = km(n['lat'], n['lon'], r['lat'], r['lon'])
                if d < 30 and (want in r['names'] or d < 3) and (best is None or r['pop'] > best['pop']):
                    best = r
    if best:
        best['label'] = n['label']
        best['pop'] = max(best['pop'], n['pop'])
        best['tz'] = best['tz'] or n['tz']
    else:
        extra.append(dict(n))
rows = sorted(rows + extra, key=lambda r: -r['pop'])

same_name = Counter((r['name'], r['cc']) for r in rows if not r.get('label'))
labels, lines = {r['label'] for r in rows if r.get('label')}, []
zones = sorted({r['tz'] for r in rows if r['tz']})
zi = {z: i for i, z in enumerate(zones)}
for r in rows:
    label = r.get('label')
    if not label:
        short = f"{r['name']}, {r['country']}"
        regional = f"{r['name']}, {r['region']}, {r['country']}" if r['region'] else ''
        label = regional if same_name[(r['name'], r['cc'])] > 1 and regional else short
        if label in labels and regional and regional not in labels:
            label = regional
        # Two places that still read the same: keep the bigger one, which comes first.
        if label in labels:
            continue
        labels.add(label)
    for ch in '|\n"\\':
        assert ch not in label, label
    lines.append('|'.join([label, f"{r['lat']:.2f}".rstrip('0').rstrip('.'),
                           f"{r['lon']:.2f}".rstrip('0').rstrip('.'), str(zi.get(r['tz'], ''))]))

ts = ('// Generated from GeoNames cities15000 (CC BY 4.0, geonames.org), with state and province names\n'
      '// from Natural Earth (public domain), by packages/places/scripts/generate-places.py.\n'
      '// Do not edit by hand. Each line: label|latitude|longitude|zone index, biggest places first.\n'
      'export const ZONES = [\n' + ''.join(f"\t'{z}',\n" for z in zones).rstrip(',\n') + '\n];\n\n'
      'export const PLACES =\n\t' + json.dumps('\n'.join(lines), ensure_ascii=False) + ';\n')
open(out_path, 'w', encoding='utf-8').write(ts)
print('places', len(lines), 'zones', len(zones), 'bytes', len(ts.encode('utf-8')))
