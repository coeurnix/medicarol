# Data releases

`npm run data -- release` writes each release here as `data/releases/<release-id>/` (git-ignored, large):

- `load.sql.gz` — the full knowledge base as SQL (compressed archive)
- `load.sql` — the same SQL, loaded into D1 with `wrangler d1 execute --file` (recreated from the archive when needed)

The small, reviewable record of every release is committed in `data/manifests/<release-id>.json`: source
artifacts and their dates/hashes, table row counts, validation results, notes, and the D1 Time Travel bookmark
taken before loading (used by `npm run data -- rollback`).

To restore a release that is no longer in D1's 30-day Time Travel window, rebuild it from the manifest's
artifacts or keep its `load.sql.gz` in durable storage.
