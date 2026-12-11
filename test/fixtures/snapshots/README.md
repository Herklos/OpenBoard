# Snapshot fixtures

Each `format-<n>/` directory holds a short real journal (`events.ndjson`) and the `snapshot.json` that the OpenBoard code of that format wrote from it. The files were not written by hand.

| Format | Commit that wrote it | What that commit records |
| --- | --- | --- |
| 2 | `a054f49c9cf86cbdfe514a9a25c863975ed50a2f` | `format: 2` in `src/projections.ts` |
| 3 | `e210b6a7edfa96ae462380ab0f2c1a03ebd1c0d7` | `format: 3` in `src/projections.ts` |
| 4 | `f6b19a0618383905b250d8618300fb017d6cf1b6` | `format: 4` in `src/projections.ts` |

Each tree was extracted with `git archive` of that commit, a spec row was filed and submitted through that commit's `Board`, and `snapshotOf` wrote the file. The journal beside the snapshot is that run's `events.ndjson`.
