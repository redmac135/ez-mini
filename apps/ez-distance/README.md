# ez-distance

See who is close to whom. A page is one plain text, so a whole network can be copied, pasted and kept anywhere; the map is drawn from it.

```
Maya, Ben, Jo          people
Maya --- Ben           a tie: one to four dashes for know, friends, close, best friends
Maya -- Ben, Jo        Maya to each of them
Maya - Ben ---- Jo     a chain
Maya x Ben             tension
#Band: Jo, Zoe*        a group; * marks a leader
rm Maya                removes a person (rm Maya -- Ben a tie, rm #Band a group)
// anything            a note
```

Lines run top to bottom and a later line wins. Names match whatever their case. Lines it can't read are listed under the text with the reason. Clicking a person on the map lists everyone else with four bars and an x, so any tie is one click; those edits, renames and removals rewrite only the lines they touch (`src/lib/distance/document.ts`). Tidy rewrites the whole text in a standard order.

## The layout

`src/lib/distance/layout.ts`:

1. Each tie has a target length: best 0.6, close 0.85, friends 1.2, know 1.75 units. Two people in the same group with no tie get 1.3, so groups gather.
2. Every pair gets a target distance: the shortest path through those ties.
3. Stress majorization (SMACOF with per-person majorizing updates) places people so screen distances match targets, weighting near pairs most (w = 1/d²). It starts from classical MDS, so the same page always draws the same way.
4. After an edit it starts from the current picture with a pull back to each old spot, so nothing reshuffles; dragging someone lets them settle from where they were dropped. Tidy the map solves from scratch.
5. Tension is a one-sided minimum distance. Separate circles are packed around the main one; people with no ties sit in a row. Names are nudged until none overlap.

`src/lib/distance/shapes.ts` draws groups as padded hulls (Outline) or bubble-set contours traced with marching squares (Bubble), and Suggest groups runs Louvain clustering on the ties to outline clusters nobody has named. 200 people take under a second.

## Storage and sync

Local-first: pages are written to IndexedDB (`distance` database) and work offline. Signed in, they sync through the Worker API (`/v1/distance/pages`) page by page, the newer edit winning; a page's text and where everyone was drawn travel together. Signing in offers to add pages saved while signed out to the account.

Run it with `pnpm --filter @ez/apps-distance dev` (port 1357).

The API needs `supabase/migrations/20261224000000_distance_pages.sql` applied and the `distance` schema added to Supabase's **Exposed schemas**. Production also needs the Cloudflare Pages project `ez-distance` with the domain `distance.ethanzhao.ca`.
