# History API

`GET /api/state` still returns the latest 1000 backups, 500 jobs, 500 restores and 250 audit events for the current interface, with the same fields as before. Older jobs that are not finished, or that need attention, follow after the 500 newest. `limited.backups` and `limited.jobs` are `true` when older entries exist that are not in the list. Rows with identical timestamps are now ordered by id, descending, the same way as the endpoints below. For older entries, or to load history a page at a time, use the history endpoints below. They need the same signed-in session as `/api/state`.

`GET /api/state` also has `backupStates`, an object with one entry per app id. Unlike the lists, it covers the whole history, so use it for the state of an app:

* `lastBackup`: `id`, `capturedAt`, `size`, `targetId`, `downtimeSeconds` and `integrity` (`passed`, `failed`, `partial`, `declared` or `not-tested`) of the newest backup, or `null`.
* `lastGoodBackup`: `id` and `capturedAt` of the newest backup that passed its integrity check, or `null`.
* `hasCheckedBackup`: `true` when at least one backup passed its integrity check.
* `locked`: `true` while any job of the app needs recovery. New backups of the app are refused until it is resolved, whatever newer jobs exist.
* `failedBackupJob`: `id`, `status` (`failed` or `recovery_required`) and `createdAt` of the last finished backup job when it did not succeed, otherwise `null`.
* `attentionJob`: the open `recovery_required` job of a locked app, whatever newer jobs exist. Otherwise the newest job of the app when its status is `failed`, in the same shape as `jobs`, otherwise `null`. Restore tests, self-heal and domain checks do not count.
* `restoredCopy`: only when the app is locked and an administrator restored it because its server was gone: `serverId` and `at` of the newest finished restore.

The history endpoints:

| Endpoint | Ordered by (newest first) |
| --- | --- |
| `GET /api/backups` | `captured_at`, then `id` |
| `GET /api/jobs` | `created_at`, then `id` |
| `GET /api/restores` | `created_at`, then `id` |
| `GET /api/audit` | `created_at`, then `id` |

Query parameters:

* `limit`: 1 to 200, default 50.
* `cursor`: the `nextCursor` value from the previous page. Leave it out for the first page.

`GET /api/backups` also takes these filters. They can be combined, and they work with `limit` and `cursor`:

* `siteId`: only backups of this app.
* `chainId`: only backups of this incremental chain.
* `search`: up to 120 characters. Up to 8 different words, and every word has to match; more words are refused with an error. A word matches the backup id, the app id, the app name and the capture time in UTC, for example `2026-03-01`.

`GET /api/backups/apps` returns `{ "apps": [...] }` with `siteId`, `count`, `bytes` and `latestCapturedAt` for every app that has backups, removed apps included.

The response is `{ "items": [...], "nextCursor": "..." }`. On the last page, `nextCursor` is `null`. Items have the same shape as the matching `/api/state` lists. Backups include their `verification` evidence but never their storage path. `parentCapturedAt` is the capture time of the backup an incremental backup depends on, or `null` when there is none. An invalid `limit` or `cursor` returns `400`.

The cursor holds the timestamp and id of the last item on the page, and the next page starts strictly after it. Entries added while you page through history therefore do not repeat or shift items you have already loaded. Without filters, each request is a single range scan on a `(timestamp, id)` index. Verification evidence for a whole page of backups is read in one query.
