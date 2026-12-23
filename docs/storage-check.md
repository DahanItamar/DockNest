# Storage check and space limit

Two Storage page tools for the backups you already have: a check that reads every backup on your storage, and an
optional size limit for each storage destination.

## Storage check

The storage check reads every backup package and every saved copy from the storage it is on and compares it with the
fingerprint DockNest saved when the backup was made. Nothing is restored, moved or changed on your servers.

- **Off by default.** Open **Storage**, then **Schedule check**, and turn on **Check automatically**. Choose weekly
  (a day of the week) or monthly (a day from the 1st to the 28th) and a time. The time is in UTC.
- **Check now** runs the same check once. **Stop check** stops it; what was already read keeps its result.
- **A full check reads** shows how much data one check reads. Cloud providers may charge for reading (egress), so a
  monthly check may suit a large bucket.
- When a backup, restore, move or other job is waiting, the check puts the file it is reading back and lets the job
  run first, up to three times per file. Then it finishes that file before the job starts.
- A restart of DockNest continues the check where it stopped.

### Results

| Result | Meaning | What DockNest does |
| --- | --- | --- |
| OK | The package matches its fingerprint | A main package is marked verified again |
| Damaged | The package was read in full but no longer matches | A main package is no longer counted as verified. A copy is marked as failed; **Retry** on the copy replaces it |
| Missing | The file is gone from the storage | Same as damaged |
| Not reached | The storage could not be reached, its DockNest folder is missing, or the folder is there but none of the backups DockNest expects are in it (for example a disk that is not mounted) | Nothing is changed. One "Storage check couldn't run" alert per check and destination |
| Skipped | A cloud drive no longer shows the file to DockNest (see [cloud drives](cloud-drives.md)) | Nothing is changed |

If a damaged or missing backup was the base of incremental backups, and no good copy of it exists, the backups that
build on it are also no longer counted as verified.

A file counts as missing only when the same check found at least one other backup on that destination, so an empty or
unmounted folder is never reported as lost backups.

### When storage was away

Without reading the packages, DockNest also looks every few minutes whether each backup is still there with the right
size. This works with the storage check off.

- Storage that cannot be reached changes nothing. Backups stay verified, and the look is repeated later.
- A backup stops being verified only when its file has a different size, or when it is missing while another backup on
  the same storage is found.
- Releases up to 3.0.11 also marked good backups as not verified while their storage was away. DockNest finds these and
  reads each one in full, one at a time, when no job is waiting. A backup that passes is verified again and the audit
  log shows "Backup verified again". A backup that does not match is recorded as failed and is not read again by this
  repair. If the storage is still away, DockNest tries again after 15 minutes, then less often, at least once a day.
  Cloud providers may charge for this one read. **Check now** does the same work at once.

The Storage page shows a red banner and a **Damaged backups** list while a damaged or missing backup is still kept.
For a copy, **Retry copy** makes the copy again from a good main package; the old copy is only replaced after the main
package passes its own check. For a main package, **Back up again** starts a new backup of that app; the damaged backup
stays until a new backup replaces it and retention removes it. Each storage card shows when it was last checked and the
result. While a check runs, its progress updates with the rest of the page.

## Space limit

Each storage destination can have an optional limit, set from the card's menu: **Space limit**. When the backups
DockNest keeps there go over the limit, DockNest removes the oldest backups it no longer needs until they fit.

- It never removes a pinned backup or the newest backup of an app on this storage (the newest verified one there, or
  the newest one if none is verified). A main package and a copy both count as being on the storage.
- Incremental backups are removed as a whole chain, newest first, and only when every backup in the chain may go.
- A backup that also has a verified copy on other storage keeps that copy: only the file on this destination is
  removed.
- Recovery kits from [Self Backup](docknest-self-backup.md) count toward the limit but are never removed by it.
- A limit never stops a backup.
- Before saving, the dialog shows how many backups the new limit removes and asks you to confirm. If the newest
  backups alone need more than the limit, the dialog says so and the limit cannot be saved.

The limit is checked after each backup and copy, and during DockNest's regular maintenance. It stops and deletes nothing more
when:

- the newest backups alone need more than the limit ("Can't stay under the limit safely"),
- the storage cannot be reached,
- the storage refuses a delete (append-only SFTP or S3 Object Lock), or
- a main package that would be removed, or the copy it relies on, is missing or has a different size. Run a storage
  check to find which backup.

Each case raises one "Space limit not met" alert. A delete the storage refused is not retried later by the limit or by
retention: the backup stays until a later check deletes it with the limit still in place. When the limit is raised or
removed while it runs, it stops as soon as the storage fits. Limits cannot be set on append-only storage.

The storage card shows the use now and the size of the newest backups from the last time the limit was checked. The
dialog works out a fresh figure when you open it.

The bar on the card is the brand colour under 85 percent of the limit, the warning colour from 85 percent and red over
the limit. The text always states the percentage.

## Alerts

| Event | When |
| --- | --- |
| `backup.damaged` | A check found a backup or copy damaged or missing, once per check and app, and again only when the result changes. Damage that also breaks the incremental backups built on it is a separate alert |
| `storage.check_couldnt_run` | A check could not reach a storage destination, once per check and destination |
| `storage.limit_unmet` | A space limit could not be met, once per change of reason |

The notification center also shows "Old backups removed for the space limit" (info) when a limit removed backups.

## API

| Method and path | Who | Purpose |
| --- | --- | --- |
| `GET /api/storage-checks` | Administrator, operator | Schedule, estimate, running and recent checks, results per destination, damaged backups |
| `PUT /api/storage-checks/settings` | Administrator | `{enabled, cadence: weekly or monthly, day, time: "HH:MM"}` |
| `POST /api/storage-checks/runs` | Administrator, operator | Start a check now (409 if one is running; at most 6 per hour per person) |
| `POST /api/storage-checks/runs/:id/stop` | Administrator, operator | Stop a running check |
| `GET /api/storage-targets/:id/limit?bytes=` | Administrator | Preview: use, newest backups kept, what a limit would remove (at most 60 per minute) |
| `PUT /api/storage-targets/:id/limit` | Administrator, recent sign-in | `{limitBytes, confirmDeletes}`; `limitBytes: null` removes the limit |

## Upgrading

Migration 29 adds new tables only. Release 3.0.10 still opens a database that has them, so going back to it is safe;
it ignores the check schedule and the limits.
