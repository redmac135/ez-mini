# @ez/media

Photos for any ez app's Markdown. A photo lives in the text as one line,
`![caption](photo:<id>)`, so it syncs with the entry or page that holds it.

- `photoMarkdown`, `findPhotoRefs`, `createPhotoId`: the text format.
- `shrinkPhoto`: resizes on the device (longest side 2048 px, JPEG) before anything is stored.
- `readPhotoTakenAt`: the time a JPEG says it was taken, so a library photo can go on its own day.
- `createPhotoLibrary`: keeps photos in IndexedDB first (works offline), uploads them through
  the API (`PUT /v1/photos/<id>`) when signed in, and gives the editor an object URL for each id.

The API stores the bytes in R2 under the account's own prefix; see `apps/api/src/photos/routes.ts`.
