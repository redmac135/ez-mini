"""Builds the connect city list and world map from Natural Earth data (public domain).

    python3 scripts/generate-places.py <folder with the Natural Earth GeoJSON files> <output folder>

Needs ne_10m_populated_places.geojson and ne_50m_land.geojson from
https://github.com/nvkelso/natural-earth-vector/tree/master/geojson. Copy the outputs to
packages/places/src/places-data.ts (shared through @ez/places, so journey can name
the city you're in too) and static/world-land.svg.

The shared city list now comes from packages/places/scripts/generate-places.py (GeoNames);
only the map, static/world-land.svg, still comes from this script.
"""
import json, math, sys
src, out_dir = sys.argv[1], sys.argv[2]

# Natural Earth projection, same constants as packages/places/src/index.ts
def proj(lon, lat):
    l, p = math.radians(lon), math.radians(lat)
    p2 = p*p; p4 = p2*p2
    x = l*(0.8707 - 0.131979*p2 + p4*(-0.013791 + p4*(0.003971*p2 - 0.001529*p4)))
    y = p*(1.007226 + p2*(0.015085 + p4*(-0.044475 + 0.028874*p2 - 0.005916*p4)))
    return x, y
W = 960
S = (W/2)/proj(180,0)[0]
TOP = proj(0, 84)[1]*S      # crop north of 84N
BOTTOM = proj(0, -58)[1]*S  # crop Antarctica
H = TOP - BOTTOM
def px(lon, lat):
    x, y = proj(lon, lat)
    return W/2 + x*S, TOP - y*S
print('scale', S, 'top', TOP, 'height', H)

def simplify(pts, tol):
    # Ramer-Douglas-Peucker
    if len(pts) < 3: return pts
    keep = [False]*len(pts); keep[0]=keep[-1]=True
    stack=[(0,len(pts)-1)]
    while stack:
        a,b=stack.pop()
        ax,ay=pts[a]; bx,by=pts[b]; dx,dy=bx-ax,by-ay; L=math.hypot(dx,dy) or 1e-9
        best=-1; bi=-1
        for i in range(a+1,b):
            x,y=pts[i]
            d=abs(dy*x-dx*y+bx*ay-by*ax)/L if (dx or dy) else math.hypot(x-ax,y-ay)
            if d>best: best=d; bi=i
        if best>tol: keep[bi]=True; stack+= [(a,bi),(bi,b)]
    return [p for p,k in zip(pts,keep) if k]

land = json.load(open(f'{src}/ne_50m_land.geojson'))
parts=[]
for f in land['features']:
    g=f['geometry']; polys = g['coordinates'] if g['type']=='MultiPolygon' else [g['coordinates']]
    for poly in polys:
        ring=poly[0]
        if max(lat for _,lat in ring) < -58: continue
        pts=[px(lon,max(-58,lat)) for lon,lat in ring]
        pts=simplify(pts,0.12)
        if len(pts)<4: continue
        xs=[p[0] for p in pts]; ys=[p[1] for p in pts]
        if (max(xs)-min(xs))*(max(ys)-min(ys)) < 0.3: continue
        d='M'+'L'.join(f'{x:.1f} {y:.1f}'.replace('.0 ',' ').replace('.0','') if False else f'{round(x,1):g} {round(y,1):g}' for x,y in pts)+'Z'
        parts.append(d)
svg=f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H:.1f}"><path fill="#e8e8e6" d="{"".join(parts)}"/></svg>\n'
open(f'{out_dir}/world-land.svg','w').write(svg)
print('svg bytes', len(svg))

# Places
pp=json.load(open(f'{src}/ne_10m_populated_places.geojson'))['features']
SHORT={'United States of America':'USA','United Kingdom':'UK','United Arab Emirates':'UAE'}
rows=[]
for f in pp:
    p=f['properties']
    rows.append(dict(name=p['NAME'], admin=p.get('ADM1NAME') or '', cc=p['ISO_A2'], country=SHORT.get(p['ADM0NAME'],p['ADM0NAME']),
        lat=p['LATITUDE'], lon=p['LONGITUDE'], tz=p.get('TIMEZONE') or '', pop=p.get('POP_MAX') or 0))
# fill missing zones from the nearest place in the same country that has one
for r in rows:
    if r['tz']: continue
    best=None
    for o in rows:
        if o['tz'] and o['country']==r['country']:
            d=(o['lat']-r['lat'])**2+(o['lon']-r['lon'])**2
            if best is None or d<best[0]: best=(d,o['tz'])
    if best: r['tz']=best[1]
rows.sort(key=lambda r:-r['pop'])
seen={}
for r in rows: seen[(r['name'],r['country'])]=seen.get((r['name'],r['country']),0)+1
zones=sorted({r['tz'] for r in rows if r['tz']})
zi={z:i for i,z in enumerate(zones)}
lines=[]
for r in rows:
    label = f"{r['name']}, {r['admin']}, {r['country']}" if seen[(r['name'],r['country'])]>1 and r['admin'] else f"{r['name']}, {r['country']}"
    for ch in '|\n': assert ch not in label
    lines.append('|'.join([label, f"{r['lat']:.3f}".rstrip('0').rstrip('.'), f"{r['lon']:.3f}".rstrip('0').rstrip('.'), str(zi.get(r['tz'],'')) ]))
ts = ('// Generated from Natural Earth 10m populated places (public domain) by apps/ez-connect/scripts/generate-places.py.\n'
      '// Do not edit by hand. Each line: label|latitude|longitude|zone index, biggest cities first.\n'
      f'export const ZONES = {json.dumps(zones)};\n'
      f'export const PLACES = {json.dumps(chr(10).join(lines), ensure_ascii=False)};\n')
open(f'{out_dir}/places-data.ts','w').write(ts)
print('places', len(lines), 'bytes', len(ts.encode()), 'missing tz', sum(1 for r in rows if not r['tz']))
