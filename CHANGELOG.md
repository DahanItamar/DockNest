# Changelog

All notable changes to DockNest are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and DockNest uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html). [docs/upgrading.md](docs/upgrading.md) describes what stays stable within a major version and the deprecation policy. Detailed notes for each release live in [docs/releases](docs/releases).

## [Unreleased]

## [3.0.13] - 2026-12-27

### Added

- You decide per folder what a backup does with it. Include copies it, as before. External storage leaves it out: you connect the storage again when you restore, and DockNest never puts an empty folder in its place. Temporary data leaves it out, and the folder starts empty after a restore. This also makes it possible to back up an app that uses a network folder (NFS, SMB): it waits for your choice, and the rest of the app is backed up as usual. Existing apps keep their backups as they are, with one exception: an app or a static website that keeps data where a network share or other special storage (for example mergerfs) is mounted over a local disk, on the same folder or on a folder above it. Its backups are now refused before the app is stopped, until an app has a choice for the folder or the data is on a local disk ([upgrade notes](docs/upgrading.md)). Folders used by a database container, Compose and configuration files, and SQLite files named in the app settings cannot be left out. When a folder you leave out on a local disk holds another SQLite file near its top, the readiness check says so. When the storage behind a left-out folder does not answer, the backup is refused before the app is stopped. When the storage behind a left-out folder changes, backups stop until you confirm the choice again. Suggested by [@rhino53150](https://github.com/rhino53150) in [#487](https://github.com/DahanItamar/DockNest/issues/487).

### Fixed

- The result of a backup job now names the mounts and the `.ssh` and `.gnupg` folders that the backup left out. Only the readiness check named them before.
- The first setup page said the setup token is in `/opt/docknest`. It now says `data/setup.token` in the DockNest folder on the server, wherever you installed it.
- The lines shown for adding a **Local folder** destination named a service that does not exist, and DockNest said to put them in `compose.yaml`, which blocks later upgrades. They now set up both `api` and `worker` and go in `compose.override.yaml`. If you added such lines to `compose.yaml`, move them to `compose.override.yaml`, under both `api` and `worker`.
- The message about an unreadable setup token now says to run setup and upgrades as root or as the user with UID 1000, and that the `chown` command, for both `data/master.key` and `data/setup.token`, is for a root install.
- When DockNest cannot open or write to a **Local folder**, the message now says to make it readable or writable by UID 1000, and a read-only mount is named as such.
- The **Shared system password** form on the Access page asked for 4 to 16 characters, but DockNest accepts 12 to 128. Passwords of 4 to 11 characters were refused, and more than 16 could not be typed. The form now asks for 12 to 128 characters.
- The calendar no longer shows the previous month's days, notes or error for a moment after you change the month.
- Restoring a rootless app that mounts a single file no longer fails with "A restore folder cannot be a link or missing".
- When several mounts share one path on a server, DockNest judges a folder by the one that is visible.
- The Map showed a green check on an app that had never been backed up, or whose last restore test had failed. Such an app now shows a warning with the reason, as does one whose newest backup failed its check, and it counts under **Need attention**.
- A move is refused when the app leaves out data that a restore needs, because the move cannot copy it. Before, the new copy could start without that data.
- The search for keys no longer opens network folders or folders you left out of backups.
- A selected search box or form field now shows one focus outline instead of two overlapping ones, on the Maintenance page and in the filter bar of the list pages. On the Maintenance page you can now also see which accent color or design preview has the keyboard focus.
- **Data safety:** Remove old copy with **Also delete the old data** could also delete files on a network share, a second disk or another folder that was mounted inside a data folder of the old app, and data that the backup had left out. DockNest now keeps such a folder or volume, and everything on network storage, and names what stays on the old server. When it cannot read what is mounted, it deletes no data.
- Remove old copy no longer hangs for up to 15 minutes when a network share on the old server does not answer. DockNest asks the storage first, names the one that is silent and stops before it removes anything.
- Safe Edit: undoing an image change could delete files on a network share, a second disk or another folder that was mounted inside the data of the app, or on a share mounted over the data folder itself. An image change is now refused when other storage is mounted there. The message names the folder and says what to do: choose **External storage** or **Temporary data** for it under **Folders** in the app settings, add the container that uses it to the app first, or unmount it when it cannot be left out there. A rollback that finds such storage stops before it touches the app, and says what to unmount.
- Safe Edit: undoing an image change could also clear a local disk that was mounted over the data folder after the safety copy, or write into an empty folder when the disk with the data was missing. The undo now stops before it touches the app, names the folder and says what to do. **Try again** works when the storage is as it was.
- Safe Edit: a network share that does not answer could leave the app stopped while DockNest waited for it. DockNest now asks the storage before it stops the app, after the safety copy and before it starts the app again, and names the folder that is silent. If the share goes silent while the app is stopped, the app stays stopped until the share answers or you unmount it. The app is also not started when its storage is gone and the folder does not exist.
- Safe Edit: an image change is refused when the app keeps data on a Docker volume that is mounted only while a container uses it (a volume with a device or type option, but not a volume in memory). Before, its data was missing from the safety copy.
- Safe Edit: undoing an image change failed when a folder deeper inside the data, for example `data/library/films`, was left out of the backups. The other data is now put back and that folder stays as it is. The undo also keeps that folder when the new version renamed it or moved it to another place on the same disk inside the data of the app, or put a link in its place, and the Roll back step says where the folder is now. When the undo cannot put the other data back without touching that folder, or cannot look through all the data for it, it stops before anything is cleared and names the folder. [What it cannot recognise](docs/safe-edit-guide.md#the-data-safety-copy).
- Undo or Cancel of a move and Remove launch stop before they delete a data folder in which other storage is mounted.
- Remove old copy also keeps the data when DockNest cannot read what the backups of the move left out, and it keeps the folder of a static site when its settings were changed after the move.
- When Remove old copy failed halfway, a second try reported success but left the rest of the old data. A second try now finishes the rest, or tells what was already deleted when you choose to keep the data. For a removal that failed on 3.0.12 or earlier, DockNest may not be able to tell which data belonged to the app. It then says so and asks you to check the old server by hand.
- Server cleanup no longer offers or removes an unused volume with other storage mounted inside, and it keeps the volumes that Remove old copy left on the server.
- The alert "Change needs you" now says what really happened. When a change had passed its health check and only the maintenance page could not be turned off afterwards, it said that the app could not be put back. It now tells you whether the change was made, was undone, was not made or could not be checked, when the app may be stopped, and what to do. The Safe Edit window no longer gives the wrong reason either. "Change undone" no longer says that a change did not come up when DockNest only lost contact with the server or restarted.
- After you restore the backup of a change and the server stops answering, you now get one "Change needs you" alert instead of one about every 36 minutes.

### Security

- **Privacy: this changes what new backups of static websites contain.** `.ssh` and `.gnupg` folders inside the folder of a static website are no longer copied. Before, they were in the backup and in its ZIP download, which is not encrypted. The rest of the website, including `.htaccess` and `.well-known`, is copied as before. The job result and the readiness check name each folder left out, and a link named `.ssh` or `.gnupg`, which used to stop the backup, is now left out and named too. Backups made before still hold such a folder and still restore: [what to do with them](docs/upgrading.md#key-folders-inside-static-websites-3013).

See [docs/releases/2026-12-27-v3.0.13.md](docs/releases/2026-12-27-v3.0.13.md).

## [3.0.12] - 2026-12-24

### Added

- Maintenance can end by itself: give it a time limit (5 minutes to 24 hours) when you turn it on. DockNest opens the app only when it is healthy; a one-time container that had finished before you turned maintenance on does not count. When it is not, the page stays up, you get one alert, and DockNest tries again for about two hours. Without a limit it stays on until you turn it off.
- DockNest can put the maintenance page on all apps with one request, shows the result per app and can repeat only the ones that failed.
- The Maintenance page is new. It lists your apps with what visitors see on each, turns the page on and off, publishes to all apps, and has a design editor with import and export of your own designs.
- Nine designs for the maintenance page: Notice, Poster, Door sign, Letter, Status board, Terminal, Split, Quiet and Ticket.
- Designs of your own for the maintenance page, up to 50: choose layout, card, corners, font, sizes, button and background (a color, a gradient or a picture), and put the parts in your order. The text stays easy to read on every color and picture. Changing a design shows every app that uses it as having an old design until you publish again. Deleting one returns its apps to the design it started from.
- Administrators can import an HTML page as a maintenance design. DockNest rebuilds it without scripts, forms and anything from other servers, and lists what was removed. Outside styles, web fonts and SVG drawings are lost, and the words of the page are not checked.
- When an app cannot pass its checks, you can open it anyway after a normal try to turn maintenance off failed on them. The message names the containers that are not running. The history names who did it.
- New alert events: Maintenance did not end, and Maintenance ended after such a problem. Existing alert lines do not get them by themselves; tick them on a line on the Map. Administrators always see them in Notifications.
- Find on the map: press / or the search button to find an app, server, backup storage, domain or group by name. The Map opens the layer or group needed to show it, and Done puts the view back as it was.
- Need attention on the map: a button shows how many things are marked as needing attention and steps through them one by one, with the reason for each. On a phone it shows them as a list.
- If this goes down: the panel of a server or a backup storage on the Map now shows what happens to each app if you lose it: recoverable, at risk, lost or unknown, with the reason, where the backup is kept and a suggested restore order. It says when DockNest itself runs on that server. It changes nothing. A backup counts as being elsewhere only with proof, for example a known cloud provider or another server that DockNest has scanned; otherwise it says Unknown and what to do about it. Each backup now records whether DockNest can restore it automatically, so apps are Unknown until their first backup after the update. Operators see it for servers only.

### Changed

- The maintenance page visitors see is redrawn: clearer text, colors that are always easy to read, and a layout that fits phones and long texts. A design you saved keeps your words, color and layout. Pages already on your servers stay as they are until you publish them again.
- A title, message or business name written in a right-to-left script is shown in its own direction on the maintenance page.

### Fixed

- An app that was locked because its server died in the middle of a backup can now be restored to another server. An administrator confirms that the old server is gone, and DockNest checks that it does not answer. The old copy stays locked until Review recovery.
- The notification about a finished or failed restore names the server that got the copy, not the one the app runs on.
- An app note or another change you have not saved stays when an update locks DockNest. After the update, DockNest tells you to go back and save it before you reload the page.
- The filter on Backups finds a date the way the page shows it, such as 24/12/2026 or 12/2026. 2026-12-24 still works.
- A damaged or incomplete record of an app or a job no longer leaves an empty window. DockNest shows "This page stopped working" with Reload page, and Backups still opens when an app has no name.
- One job whose saved details are damaged no longer makes every page fail to load. The job is shown without its details.
- On Backups, the menu of the last recovery point is no longer cut off. All its actions can be reached, also on a phone.
- A picture renamed to .html is refused when you import it as a maintenance page.
- Changing the server while editing an app no longer empties its public website URL.
- An open maintenance page now returns to the website by itself with every proxy setup, at the same address the visitor had open. Before, it could stay open after the app was back. Neither the page nor its Try again button sends a form the visitor had filled in a second time.
- The smaller text on the maintenance page had too little contrast.
- When DockNest cannot use its database, for example because the disk is full, the message is a plain sentence instead of internal text.
- A backup no longer turns off maintenance that you turned on yourself. The same is true for the watchdog that brings an app back after an interrupted backup, for boot recovery, for a move that continues after a restart, and for Safe Edit. Boot recovery that is already installed on a server keeps the old behaviour until you install it again there.
- Turning on maintenance for an app whose page is not set up is now refused with that reason. Before, DockNest said it was on while visitors still saw the app.
- When the health address of an app shows the maintenance page itself, DockNest notices it while turning maintenance on and opens the app again. Before, maintenance could then never be turned off.
- Turning maintenance on or off no longer keeps the browser waiting: it runs as a job of the app, and the Jobs page shows the result. While a backup or another job of the same app runs, DockNest says so and asks you to try again when it ends. Jobs of other apps do not matter. The history names the person who did it.
- An app cannot be removed, moved, or given another server, domain or maintenance folder while its maintenance page is on. Before, the page could stay up for good. When its server cannot be reached, you can remove the app or give it another server after you confirm that the page may still be showing on the old one. DockNest asks the server once more before it does that.
- When the server's answer to a maintenance change is lost, DockNest keeps asking until it knows whether the page is on. A time limit you gave still counts from when you turned maintenance on, and you get one alert if DockNest cannot find out in time.
- Self-heal knows that an app is in maintenance from the real state on the server, not from the last button press.
- The Recovery Guide says "Restore it first" for an app whose database another app uses, also when the two apps share a folder or one depends on the other in Compose. Before, it said that they do not depend on another app.
- The Recovery Guide names the storage that a backup leaves out. When the app needs it, the guide says so before the step that starts the app. Before, it said nothing about it.
- The Recovery Guide uses the newest backup that can be used. It skips a backup that is damaged, not verified or being deleted, takes a verified copy when the main file cannot be used, and says plainly when no backup can be used.
- The Recovery Guide says on which storage the backups it uses really are, and names that storage in the download step. Before, it always named the default storage, so an app with another main storage was shown in the wrong place.
- In the Recovery Guide, you can now reach and scroll a wide command with the keyboard. "If it is down" no longer points to restore steps for an app that has no usable backup.
- For an app that needs recovery, the Recovery Guide now starts with Review recovery, because DockNest refuses a restore until then. When the server is gone for good, it points to Restore to another server, or to the steps without DockNest when that is not possible.
- The Recovery Guide counts the app keys of the backup it uses, and says "this backup". Before, the count could belong to another backup.
- The Recovery Guide puts settings files back where the backup recorded them and starts the app with the Compose files and the project name its containers were started with, so that it finds its restored volumes. Before, it used today's list of files, which could be wrong for an older backup. When the backup does not prove which files or project to use, it stops and says so. An incremental backup now also gives its saved images their names back, so that Compose does not download other ones.
- The Recovery Guide gives podman commands for apps that run in Podman, and says how to change the file owners of a rootless app. For a backup that DockNest cannot restore automatically, it says why and points to the steps without DockNest.
- The Recovery Guide says step by step how to connect storage that a backup leaves out before a restore with DockNest. An unreadable list of that storage no longer takes the whole guide away.
- For an incremental backup of an app without Compose, the Recovery Guide now creates the container before it starts it. When an image or a volume is missing, or the backup does not hold enough to create the container, nothing starts and the guide says so. Before, it only printed the start command.
- With the Tab key, a card on the Map that is outside the view is now moved into view.
- Apps with separate folders are no longer shown as linked because another container, such as a Restic backup, mounts the folder above them. A read-only mount of that folder makes no links, and neither does a container you label `docknest.shared-mount=ignore`. The false links could also hide the "Restore it first" database order in the Recovery Guide. Scan each server once after the update, for example by opening Add app and selecting it, so DockNest sees which mounts are read-only. Reported by [@rhino53150](https://github.com/rhino53150) in [#473](https://github.com/DahanItamar/DockNest/issues/473).
- Undoing a move after the old app was stopped now starts the old app again. Until now that step always failed, so the app stayed offline until someone started it by hand.
- When starting an app on its new server fails, DockNest first stops the new copy, then starts the old app, then removes the copy. An unrelated job or problem on the new server no longer keeps the app offline. If the copy was never started, the old app starts at once.
- If DockNest cannot confirm that the new copy is stopped, it no longer starts the old app by itself. The move needs your attention, and Undo asks for the app name, because both copies could then run at the same time and send mail or run scheduled jobs. DockNest removes the copy as soon as the new server answers.
- An app without a domain counts as moved once its copy runs on the new server: if finishing the move then fails, you get Switch back instead of an Undo that left both copies running. The move dialog now also shows Switch back when a move needs attention after the switch.
- Finish without the old server, which the guide already described, is now in the move dialog, with Disable old copy for when that server is back.
- A move whose new server is gone for good no longer waits for ever and blocks new moves and installs. Finish without the new server ends it once the old app runs, asks for the app name and names the containers and folders to remove by hand if that server returns.
- Trying a move again after its undo ran into the time limit now continues the undo. Before, it could start the new copy from an older final backup while the old app was running. The message also names the step that took too long.
- Switch back works when the new server is gone: it asks for the app name, warns that the copy there may still run, and starts the old app. A name you type allows one start only; after a failed start DockNest asks again.
- If the old server is lost in the middle of a move, End move, app stays off ends an undo that cannot start the app there, and Finish without the old server starts the new copy again when a Switch back cannot go on. Both are offered only when the old server does not answer.
- Ending a move with the app off never deletes the copy on the new server, because it may hold the newest data. DockNest stops it, keeps it, names its containers, volumes and full folder paths, and says that its automatic restart is off and its maintenance page is on, so you can start or remove it yourself.
- A move of an app is no longer marked done when its copy is not on the new server any more. The move says that the app does not run and offers Switch back, or Try again once the copy is back. A copy that you started again with `docker compose up -d`, or whose finished setup container was cleaned up, still counts as there.
- A server that answers but refuses the login, drops the connection or stays silent during sign-in, or a stored key that cannot be read, no longer counts as gone. DockNest asks you to test the connection instead of offering to finish without that server.
- When the backup storage fails while a move or a restore sends the backup to a server, the message names the storage instead of a failed server connection.
- Cancel after Try again now also removes a test copy that a timed-out step left on the new server.
- The warning that an old copy may start again stays until you disable or forget that copy, also after 7 days and after a stopped Switch back.
- Moves that were already stuck before this update can be ended, and their messages name only buttons that are offered.
- A new server that was installed again (its host key changed) no longer blocks a move for good. DockNest never accepts the new key by itself.
- Forget the old copy: when the old server of a finished move is gone for good, an administrator can end the wait for it, so the app can be moved again. It deletes nothing and names what may be left there.
- A move whose new server is lost while the test copy is made stops trying after 30 minutes, and Cancel ends it at once.
- Move alerts say when an old or new copy was left behind, or when the app does not run after a move was ended.
- The move dialog keeps following a finished move while its old copy is being disabled or removed, and shows why that failed.
- Switch back, Undo and ending a move also stop a copy that was created again with `docker compose up -d` on the new server. If DockNest cannot confirm that a container there belongs to the app, it does not touch it, does not start the old app by itself and tells you what to stop.
- Undoing a move never removes the copied data while another container uses it, for example a copy that was created again by hand. DockNest names the container and removes nothing.
- A container on the new server that already uses the app's folder, for example a file browser, no longer makes a move fail after the app was stopped. The check before the move names it, and DockNest checks again right before the final copy, while the app still runs.
- An app that was switched back can be moved to the same server again. The maintenance page left on there by the Switch back made every later move fail; a page left by an older DockNest version is found by the check before the move, which names the file to delete.
- Switch back checks that the old server answers before it stops the new copy, and gives the old app its restart settings back even when the move had stopped halfway through turning them off.
- While a move has the app stopped, no other app starts work on either server, so the start on the new server no longer waits for someone else's backup. The final copy stops the app only when both servers are free.
- Time spent waiting in the queue no longer counts as time a move step takes. A move whose copy cannot start for more than 6 hours ends and withdraws that copy, and Cancel withdraws it too, so it can no longer stop the app later.
- While a Safe Edit applies and checks a change, no other app, install or launch starts work on that server, so a change that does not come up is rolled back without waiting for another backup.
- Saving app settings is refused with a clear message when the app got a job, started to move or was changed while DockNest was still checking the new paths.
- A backup disk or storage that is away for a short time no longer turns good backups into Unverified. Only a file that is really missing or has a different size does, and a different size is read twice before it counts. When a storage reports another wrong size at every reading, the Storage page asks for a check. Backups an earlier release marked this way are read and verified again in quiet moments on local folders and SFTP. For S3 and cloud drives, where downloads may cost money, the Storage page shows how many need a check and offers Check now.
- A scheduled backup no longer waits until a long copy or storage check has finished. The copy or check pauses for it, up to three times.
- When the database is locked while DockNest checks the schedule or confirms that it is the only worker, it starts nothing new, waits a moment and tries again. Only three failures in a row restart the worker, after the running jobs have finished. Before, one failure was enough.
- An SFTP storage or app server that drops the connection, or stops answering for five minutes, now ends the file operation with an error. Before, a read that was cut off could wait for ever and hold up every backup until DockNest was restarted. Flushing, renaming or deleting a file may take up to 60 minutes, because a slow disk can need that long. **Test connection** never waits longer than five minutes for one answer, also when it deletes older test files, and says that the storage did not answer in time. Files it could not delete earlier, which are older test files and DockNest's own unfinished backup files (`.partial` and `.migration-partial`), are tried again at each test that finds the storage allows deletes. A test file that is left when the connection drops during the test is now cleaned up too.
- A server that accepts the sign-in but does not start a command no longer holds up the queue for ever. After two minutes DockNest ends the connection and treats the step like one that lost its connection, because the command may have run. A command that has started is not limited by this. While DockNest waits for such a server, the time limit of a move step still ends the step, and a NAS shows this reason, or that the connection was lost, instead of "Not connected" or "Docker was not found".
- **Test connection** can no longer delete the unfinished file of a backup copy that is being written at that moment. Before, this could happen on an SFTP storage that had refused deletes earlier, and that copy failed and had to be made again.
- A backup copy on a network disk with very large file numbers is no longer taken for the main backup itself. Before, DockNest could refuse to make or clean up that copy.
- Signing in to a cloud drive says when another program uses the port it needs. Before, it asked you to check that rclone is installed.
- The Storage page shows when a storage answers but none of its backups are on it any more, and one alert is raised. It also opens quickly with a very long check history.
- An integrity check of a backup that was interrupted by a restart of DockNest now ends as failed. It no longer needs a recovery review and no longer stops other backups on that server. An integrity check that cannot reach the storage, or cannot read one file, says so and no longer marks the backup as Unverified. It also says whether a main file is missing or damaged.
- A restore test no longer fails, and no longer marks a good backup as Unverified, when the storage of the backup or of a backup it builds on is away. It ends as Couldn't run. A restore or a move still refuses in that case, and now says that the storage could not be read.
- When a restore test or a storage check finds that no good file of a base backup is left, the incremental backups that build on it are no longer shown as Verified.
- Deleting the copies on a storage now also warns when they are the last good copies of damaged backups, and counts the incremental backups that build on them. It says which backups are deleted and which stay listed but can no longer be restored.
- Incremental backups stay Verified, and can be restored, when a backup they build on is damaged but has a good copy on another storage. Before, an integrity check marked them Unverified for good. The space limit no longer removes that copy.
- A backup file with a different size than expected now raises the Backup damaged alert, also on S3 and cloud drives.
- Restore tests no longer wait for ever. A test shows what it waits for, does not start while an app on the test server is moved or changed by a Safe Edit, and ends as Couldn't run with the reason after 24 hours, or after 7 days behind other tests or jobs, or for changing reasons.
- DockNest asks before a changed app note or an unsaved Map move is dropped: when you close or switch panels, leave the Map, sign out or reload. A note you are typing stays when the window is resized or the app list refreshes. If the app is removed meanwhile, the question shows your text so you can copy it. When your session ends, DockNest cannot ask.
- Operators no longer see "Backup storage: Not backed up yet" for an app that has backups. The Map says the storage is not shown.
- On a large Map the first server is in view when the Map opens and after Fit to screen, and the view no longer jumps after you drag a card. A card placed very far away can be outside the view, so that the first server stays in it.
- A Map group removed in another tab or by another user now disappears on Refresh, and Rename or Remove say it was already removed.
- On installs with many backups, the Map and the Dashboard no longer show an app as not backed up, or lose its failed backup warning, because newer backups or jobs of other apps filled the list. The Dashboard also says when the last recovery point of an app is older than the ones it lists.
- The Map shows "Needs recovery" on an app that has a job waiting for a recovery check, on the card, in the phone list and in the details. Apps & Schedules shows it too, with Review recovery instead of Back up now, and the Dashboard keeps its alert when a newer job of that app exists. Before, the app looked healthy while its new backups were refused.
- An app that needs recovery no longer offers actions that DockNest would refuse. The Dashboard, Backups, restore tests, job details and the app settings offer Review recovery instead. The Map offers it instead of Move, Edit, Mark as known-good, Add file and Remove launch, and the Storage page instead of Back up again. Check readiness and Remove app are off and say why. Schedule, storage and restore test settings can still be changed.
- Backups, app settings, Mark as known-good, Remove launch, Safe Edit, restore tests and the move check now say that an app needs recovery and where to review it. Before, they said that the app was busy and asked to try again when it finishes, which never happened by itself.
- When a storage test fails, the Storage page and the Map now say that the last test failed and when, until a newer test passes or you sign in to the drive again. A drive that needs a new sign-in shows Needs sign-in on the Map. Backups to that destination still run as before.
- Backups lists every recovery point again. On installs with more than 1,000 backups, apps whose backups were all older were missing, so they could not be found or restored there. The filter now also finds apps by name and matches each word on its own (up to eight), such as an app and a month, and a list that is not complete says so.
- Jobs keeps old jobs that are not finished or still need attention in the list, however many newer jobs there are.
- An incremental backup no longer says "Depends on a missing backup" when the backup it depends on exists but is an old one, and its chain is shown in full.
- On installs with many backups, the Dashboard says from which date its counts and charts start, and job details show the expected downtime for every app.
- When Map groups cannot be loaded, the Map says so and offers Try again. Until they load, groups cannot be changed and a filtered export is not made.
- On a phone, pressing Escape several times no longer leaves an app that cannot be opened.
- After you confirm a backup disk, the message appears only when the storage card has been updated.
- An API token whose apps were removed now says so.
- The token API answers `needsRecovery: true` with `APP_BUSY` when an app needs a person to review its recovery, so a script knows that trying again does not help.
- Lines in an exported Map reach the app cards, and alert nodes show their own icon instead of a trash can.
- Long right-to-left names in an exported Map are shortened on the correct side.
- API tokens shows one error with Try again when the list cannot be loaded, and expiry dates are no longer followed by a stray "…".
- The captions of the Storage summary cards are shown in full.
- Boot recovery: an install that was interrupted or ran out of disk space no longer blocks every later install on that server, and a failed install keeps the previous copy.
- Safe Edit: a key file cut short by a crash or a full disk on the server no longer makes every later edit on that server fail.
- Self-heal: when the connection is lost after a restart was sent, the history says the result is unknown and the restart may have run. Before, it said the restart was skipped because the server could not be reached. Such a try still counts toward the restart limit, is in the audit log, and no longer uses up the alert for the first restart. A restart that was cut off because DockNest itself stopped also says that the result is unknown, not that it failed. When the server reports an error before the restart, the history says that nothing was restarted. Long reasons in the history are shown in full, also on a phone.
- Map: when you close a panel and go straight to another app, the focus stays there. Before, it could jump back and open the first app again.
- Server cleanup: when the connection is lost after a cleanup was sent, DockNest says that some items may already have been removed and asks you to scan again. The Audit log says the same. Before, it said the server could not be reached and recorded that nothing was removed. A cleanup that DockNest refuses because it cannot tell what to keep now gives that reason, and the Audit log no longer calls a refused cleanup "Server cleaned up".
- Boot recovery is no longer shown as installed on the new server after a move. It counts only on the server it was installed on, and switching the move back shows it again. When DockNest cannot prove which server an earlier install was made on, it reports the install as unproven and outdated until you install it again.
- `scripts/upgrade.sh`: when an earlier upgrade stopped halfway and left its lock behind, the message now says so, shows how to check that no upgrade is running, and names the folders to remove.

### Security

- A Map export with a group filter on holds only that group's apps and what they use. It names no other app, group, server or alert channel, and leaves out the storage totals and server free space, which cover everything. Before, the file showed every app, group and server. Check filtered exports that you already shared with others.

## [3.0.11] - 2026-12-22

### Added

- Map groups: put apps into named groups such as a client or a project. Groups show as frames on the Map and as headings in the phone list, collapse to one node, and can be filtered. Administrators manage groups; deleting a group never touches its apps and has an Undo.
- Notes per app: administrators can keep a plain-text note on an app, with an optional review date. Operators can read it. An app whose review date has passed shows Needs review. The Recovery Guide prints the notes. Notes are not for passwords.
- Scheduled storage check: DockNest can read every backup and copy on your storage, weekly or monthly or with Check now, and compare it with its saved fingerprint. A damaged or missing backup is shown on the Storage page with Back up again, a damaged copy can be replaced with Retry copy, and new alerts report it. Off by default. See [storage check](docs/storage-check.md).
- Backups on different servers can run at the same time. Set Backups at the same time (1 to 4) in Backup defaults; each server still runs one backup at a time, and the Jobs page shows how many run and wait, and what each waiting job waits for. A queued move keeps its place: newer jobs on its servers wait for it. The default stays 1, so nothing changes until you raise it.
- Optional space limit per storage destination. DockNest removes the oldest backups it no longer needs to stay under it, never a pinned backup or the newest backup of an app on that storage, shows what a new limit removes before you save it, and alerts you instead of deleting when the limit cannot be met safely.
- The Map has layers: Apps, Backups, Domains and Alerts, chosen with one control above the Map. Servers and apps are always shown. The Backups layer replaces the Coverage button, the Domains layer replaces the Domains button, and your choice is remembered in this browser.
- Export on the desktop Map saves it as a PNG or SVG file. The file holds names and links only, and only the layer you are looking at.
- The Map now opens on Apps; pick Backups, Domains or Alerts above it.
- Select an app on the Map and its linked apps stay lit while the rest dims.
- Safe Edit (including undo), removing a launched app and turning on self-heal now list the linked apps that may be affected, and say "Linked apps unknown, scan the server." when the server was never scanned. A move lists network links as information too, and the Back up now confirmation still opens only when there is a warning.
- A Calendar tab on the Jobs page shows each day of the month coloured by its worst result, with an icon and a short word, and lists the backups and restore tests planned next. Select a day to see its jobs and open their details. See [docs/backup-calendar.md](docs/backup-calendar.md).
- Restore tests now compare the owners, groups, permissions and links of the restored files with the backup. Differences show as a warning with a "Show differences" list and do not fail the test. Setuid, setgid and file capabilities that DockNest removes on purpose are listed as expected. See [docs/restore-tests-guide.md](docs/restore-tests-guide.md#files-and-permissions).
- Each storage destination and its node on the Map show Delete protection: Protected, Not protected, Unknown or Not applicable. Protected is shown only when DockNest has proven it: an Object Lock read back from the newest S3 backup, or an SFTP account the last test found append-only. A new Delete protection lost alert appears in the app when a protected destination stops being protected, and can be sent on a DockNest alert line. See [docs/storage-backends.md](docs/storage-backends.md#delete-protection).
- API tokens on the Access page let a script or another tool start a backup or a restore test without sharing your login. Each token works only for the apps and actions you pick, is shown once, always expires within 365 days and can be revoked at any time. DockNest keeps only a fingerprint of it. See [docs/api-tokens.md](docs/api-tokens.md).

### Changed

- Map toolbar is simpler: Undo and Redo are icon buttons, Tidy up and Export moved into a More menu, Save changes and Cancel appear only when something is unsaved, and a New group button is always visible.

### Fixed

- Map: after you move cards, lines from a server to its apps and alert rule lines go around the cards in their way instead of running through them. Lines that were already clear keep their shape.
- Map: the group menu (Rename, Collapse, Remove) now opens with a solid background above the map, stays readable at any zoom, and no longer blends into the apps behind it.
- Large installs no longer hit the request limit: the Overview reads the restore test state of every app in one request instead of one per app, checks every 5 seconds only while a test runs and every 30 seconds otherwise, and pauses while the browser tab is hidden. The restore test summary and recovery time stay fast with many apps and a long test history.
- Delete copies now also removes the file of a copy that the storage check found damaged. It removes only files DockNest wrote for that copy inside that destination and never a main backup. A file someone else put where a copy was is kept. A copy record that points at a main backup (also through another destination on the same folder) or outside its destination is forgotten without touching any file. A copy file that cannot be removed is tried again every 15 minutes, and Remove destination says how many copies could not be deleted, what to check (or that the destination connection settings are missing), and offers Try deleting again. Delete copies asked for while a copy runs starts as soon as that copy stops.
- Two storage destinations pointing at the same folder can no longer remove each other's backups. DockNest refuses to connect a folder destination that uses the folder of another destination (or a folder inside or around it), names both destinations when an app's main and copy use the same folder, and checks that the main backup is still in place before it deletes a copy. While the main destination is offline, copies on other storage can still be deleted; a copy on storage that destination may share is kept, and the Storage page names that destination and how to continue. A damaged copy is still replaced by the next retry after its destination could not be reached, and removing a copy destination from an app also removes the unfinished and damaged copy files DockNest wrote there. Remove the records only keeps a copy that was being deleted when it has become the only copy of a backup, and says so.
- A copy to the same folder of an AWS S3 bucket as the main backup or another copy is now refused, even when the two destinations use different region addresses for that bucket.
- Recovery Guide: on a server that is not x86-64 or arm64, the rclone step now stops with one plain line and no checksum error, and the mount step says to add -t nfs or -t cifs for a network share.
- Storage: when a folder looks unmounted and the sign-in check has expired, "Confirm right disk" now asks you to confirm it is you next to the button and moves focus there. The same applies to Remove destination, Remove the records only and Delete copies.
- API tokens: long app names are shortened with an ellipsis and show the full name on hover, the revoke message now says what a script receives (the token is missing, wrong, expired or revoked), focus moves to the revoked token's row, and the selected expiry choice is easier to see.
- Space limit: the smallest limit is shown as "1.1 GB", and only plain numbers are accepted, so "1e3" is no longer read as 1000 GB.
- Storage check and destination cards no longer count backups that a space limit or retention has already removed, and their totals update as soon as a backup or copy is added or removed. A destination that was checked but no longer holds any backups shows its last check time with "No backups stored here now" instead of "Never checked".
- While a storage check runs, the damaged backups list and the totals show the last finished check, and the progress line shows what the running check has found so far. New findings join the list when the check ends or is stopped.
- The Storage page heading "Remote backup destinations" is now "Backup destinations", because it also lists local folders.
- Adding an app from a NAS server no longer labels a plain container as an Unraid template. Apps are grouped under one heading per manager, and plain containers appear under Other apps without a manager line.
- A Map group that spans two servers now shows the number of apps in each frame instead of the group total.
- On a small install the Map now puts servers side by side, so Fit to screen shows every server and app at a readable size instead of one tall column. Every layer uses the same columns, so a node you moved stays where it was when you switch layers.
- Where you drag a node on the Map is now remembered as a distance from its automatic place, so it stays in the right place when you switch between Apps, Backups, Domains and Alerts. Layouts saved by earlier versions are converted once and keep every card where you put it until you press Tidy up. If a moved node would land on another card after you switch layers, it is shown in the nearest free spot and its saved place is not changed.
- The Map first view starts at the top left, so no server or app is cut off above the map or hidden under the toolbar.
- The Storage page now refreshes the storage check, the damaged list, the banner, the By destination table and the totals after every destination action, such as removing a destination, retrying a copy or changing a space limit, without reloading the page.
- Buttons on the Storage page now start their accessible name with the visible text: Retry copy, Back up again and Use for backups are read as "Retry copy: app to destination", "Back up again: app" and "Use for backups: destination".
- The Audit page shows a plain label for every action DockNest records, including alerts, backup copies, storage check and space limit, restore tests, app moves, app launches and emergency kits, instead of raw text such as "Storage check couldnt run".
- The New group dialog opens with the cursor in the Group name field, the backup schedule dialog opens on its first field (or on the time zone choice when the saved zone is unknown), and a disabled Remove or Space limit menu item now says why, for example "Finish the sign-in check first".
- "1 backup keeps its main copy here" and "1 backup exists only here" now use the singular verb.
- The maintenance preview shows a focus ring when it has the keyboard focus.
- Fit to screen on the Map now fits more of the map and keeps app names readable. On a very large install it starts at the top left, so the first server is in view; scroll or zoom to see the rest.
- The linked apps reason in the Map side panel wraps and shows the full text on hover instead of running past the panel.
- The Jobs page uses plain words for job types and stages (for example Move, Copying files, Transferring), the Jobs count in the menu and the notification bell now match the running and waiting numbers on the page, including edits and restore tests that are waiting for their next step, the waiting reason uses the normal text size, and the details icon lines up on restore test rows.
- The app note limit now reads "Use up to 4,000 characters." because exactly 4,000 characters are allowed.
- The New group dialog on the Map is sized to its content instead of leaving a large empty area.
- The last step of the app wizard now shows the confirmed stop exit code when one is set.
- The Recovery Guide opens again when an app's newest backup is on a local folder or a cloud drive. Its restore steps now say how to mount the folder and copy the backup, or how to connect rclone and download it, without printing any login. If the guide cannot be put together, the page says so in plain words. The app list in the download dialog is sorted by name.
- Adding an app from a NAS server now shows each app's manager (for example "Unraid template · the Docker page keeps managing it") and its web page setting.
- The backup calendar now plans runs scheduled at exactly midnight, and a day cell counts the same planned runs as its list. When several apps run very often, some of their planned runs are left out of the month view and a note says so.
- In the calendar's day list, long failure reasons wrap instead of running under the status, and the summary counts only finished runs.
- The calendar grid works with the keyboard: arrow keys move between days and Escape closes the day list and returns to the day.
- A planned run of an app scheduled in another time zone shows that zone's time next to the time in yours.
- Double-clicking a job in the calendar keeps it open, and closing a job dialog returns focus to the button that opened it.
- An app whose schedule time zone this server does not know (for example from an old install, or a zone removed by a system update) no longer backs up again and again. Its scheduled backups pause, a Backups paused alert asks you to choose a time zone, the app card shows Time zone unknown with a button to fix it, and the calendar names the app as not planned instead of planning it in UTC. A schedule that cannot be read pauses the same way. Saving an unknown time zone is refused with a clear message, and launching a new app no longer copies an unknown time zone from another app. An install that already logged many pause records raises one alert per app, not one per record. Schedules saved without any time zone, by installs from before time zones were required, keep running in UTC as before. When the saved time zone is unknown, the schedule dialog opens its settings and asks you to choose a time zone before it saves anything. Adding an app is refused with a clear message when the saved backup defaults use a time zone this server does not know, and Backup defaults shows a warning until you save a time zone again. A launch records the time zone it used in the audit log.
- A daily run that falls in the half-hour gap when Lord Howe, Australia moves its clocks forward now runs at the end of the gap, like in zones that move by an hour, instead of being skipped that day. In zones whose clocks jump two hours, such as Troll in Antarctica, a run in the gap runs once, not twice. In zones that move by an hour, a schedule with two or more times inside the skipped hour, such as 02:00 and 02:30, now runs each of them, moved forward by the hour, instead of only one. The calendar shows it the same way.
- When the clocks go back, a time that happens twice is backed up once: a schedule with fixed times, such as every day at 01:30, runs only at the first occurrence, also in zones that go back two hours, such as Troll in Antarctica, where it used to run twice. A repeating schedule, such as every 15 minutes or every hour, keeps running in real time through the repeated hour. In the Chatham Islands and on Lord Howe Island, such a schedule no longer queues a backup on every check for up to half an hour, and no longer skips runs right after the change. The calendar shows the same runs the scheduler makes.
- In-app notifications no longer keep the time zone after leaving out the time, as in "could not reach Main disk UTC".
- Storage check notifications are titled by what was found (Backup missing, Backup damaged or Backups damaged) and their text starts with a capital letter. A delete protection alert that cannot confirm protection is titled Delete protection not confirmed.
- Long failure reasons in the calendar and on the Dashboard are cut at a whole word and end with "…". Point at the reason to read all of it.
- The calendar counts the same planned runs for a day whichever month is shown. A day with more planned runs than can be listed shows a + after its count.
- A daily backup in a time zone with a half-hour clock change (for example Lord Howe, Australia) no longer stops being planned around the change. Before, the next run could not be worked out for a day, so the same backup was started again each time the previous run finished, for up to about a day, and the schedule was reported as invalid.
- Long app names written right to left, such as Hebrew, keep their start when they are shortened in the Storage page's By app list, the Jobs list and the Map.
- The Storage page no longer stops working when the By destination table is shown (two or more destinations hold backups, or a backup has a copy) and no destination keeps backups past retention.
- DockNest now loads when the folder of a local folder destination is missing, unmounted, on a different disk or does not answer. The Storage page says which, and Test and backups explain the fix in plain words instead of a system error. DockNest never creates the missing folder and never drops backup records because the disk is away: when the folder looks empty or belongs to another destination, retention and cleanup wait. Test and backups now add a small `.docknest-destination` file to the folder, naming the destination, so DockNest can tell the real disk from an empty mount point. If it is the right disk but its latest backup files were removed, an administrator can select "This is the right disk" on the Storage page. If the folder is gone for good, an administrator can remove the destination and choose "Remove the records only".

### Security

- The Docker image now ships rclone 1.76.1 (was 1.76.0), built with Go 1.27.5, which fixes published denial-of-service and HTTP proxy issues in its Go runtime. Cloud drive connections keep working as before.
- Updated semver, used only by the build tools, to a version that fixes a slow pattern check (GHSA-rfgr-cjwv-66j6).

## [3.0.10] - 2026-12-06

### Fixed

- Refusing to remove an app with an active job or unresolved recovery now says "app" instead of "site" ([#354](https://github.com/DahanItamar/DockNest/issues/354)).
- The Domains field of an app now refuses malformed names such as `shop..example.com` or `-`, and strips a trailing dot when saving.
- The Map now labels the Compose and Git launch action and dialog "New app".
- The Notification center's Folder and Filter sheets keep keyboard focus inside, so Tab and Shift+Tab move between their controls instead of into the page behind the overlay.
- Messages from the server helper now say "app" instead of "site", like the rest of the dashboard since 3.0.8. Static nginx sites keep their name.
- Apps that mount the Docker socket, such as Portainer, can now be backed up. The socket is a runtime dependency: it is never copied, and the backup and readiness check say so. A move checks the new server for the socket first and mounts that server's own socket in the live copy only; the move's test copy, an isolated restore and a restore test run without it and say so. Every other system mount is still refused. Reported by [@moslemaminian](https://github.com/moslemaminian) in [#337](https://github.com/DahanItamar/DockNest/issues/337).
- An app whose image only ships a database program that is not running (for example Redis in an all-in-one image, or MariaDB in an app that stores its data in SQLite) is now backed up as a normal app, and an app set to `generic` is accepted, instead of failing in Preflight with "Redis local native query failed" or "Declared database engine does not match the installed binary". A database that is running in the container is still refused as a plain file copy. Reported by [@moslemaminian](https://github.com/moslemaminian) in [#337](https://github.com/DahanItamar/DockNest/issues/337).

## [3.0.9] - 2026-12-05

### Improved

- An app that is locked after a backup could not restart it no longer holds up the other apps on the same server: their backups, restore tests and other jobs keep running. The locked app itself stays locked until recovery is confirmed.
- When a locked app's next backup is due, DockNest runs the Review recovery checks by itself. If every check passes, the app is unlocked and the backup runs; if not, the app stays locked and Review recovery shows the result of the last automatic check. Suggested by [@moslemaminian](https://github.com/moslemaminian) in [#337](https://github.com/DahanItamar/DockNest/issues/337).
- A locked app now sends reminders after 6 hours, 1 day and 3 days ("App still locked"), instead of a single alert when the backup stopped.
- A backup that was interrupted before it stopped anything (for example when DockNest restarted during the checks before a backup) no longer locks the app for good. Review recovery, and the automatic check, unlock it once the app is running, healthy and reachable; before, it always answered "Recovery journal is missing; offline review required".

### Fixed

- The setup token is accepted when it carries a leading or trailing space or newline, so a token copied out of `data/setup.token` no longer fails as a wrong token.
- When the api container cannot read the setup token file, first administrator setup now names the file and the reason instead of reporting "Invalid setup token." An unreadable or empty token file is a file problem and is reported as one, together with the command that fixes the owner.
- The "Connect your authenticator" page during first administrator setup now stays valid for 30 minutes instead of 5, which leaves time to scan the QR code, try an app and save the recovery codes.
- When that page, or the two-factor step of sign-in, has expired or used up its attempts, DockNest now says so and returns to the start instead of rejecting every code, including correct ones, as "Invalid code." Setup returns to Resume administrator setup; your authenticator entry stays valid.
- Adding an SFTP storage destination now names the actual problem instead of "Storage SSH connection failed before SFTP started": an SSH key protected by a passphrase, a key that could not be read (for example the `.pub` file, or a key that lost its line breaks), a server that closed the connection before sign-in finished, or no shared SSH algorithm. Each failure is also written to the api log.
- An SFTP storage server that closes the connection during sign-in no longer leaves the connection test waiting forever.
- Review recovery now says why an app is still locked instead of "Application health has not recovered": which container is not running or not healthy, or what the health URL or public URL answered, for example "returned HTTP 401 instead of 200" for a page behind a login. A backup that fails to restart an app names the same cause. Reported by [@moslemaminian](https://github.com/moslemaminian) in [#337](https://github.com/DahanItamar/DockNest/issues/337).
- Review recovery lets you correct the app's health URL and public URL while the app is locked, for example when the health URL now asks for a login, and checks again with the new URLs. Before, the app could not be edited until it was unlocked, so a wrong URL kept it locked. The change also applies to future backups and is recorded in Audit.
- Review recovery names the container that is stopped or running when it should not be, says how to turn off a maintenance page that is still on, and says when the public URL refused the connection, did not answer or could not be reached.

## [3.0.8] - 2026-12-02

### New

- Hardening has a Check again link on the Apps page and in the Map app panel, so you can see the result of a fix right away instead of waiting for the next backup. Admins only.

### Fixed

- Each Hardening finding now lists every container that fails the check, not just one, so fixing the named container no longer leaves the same finding behind.
- The app panel and a few messages say "app" instead of "site", for example Open app. Static nginx sites keep their name.

## [3.0.7] - 2026-12-02

### Fixed

- Starting an update right after signing in no longer asks for a second authenticator code. A sign-in or check from the last 5 minutes is enough, and the password and code fields appear only when a new check is needed.
- A 2FA code that was already used now says so ("This code was already used. Wait for the next code...") instead of looking like a wrong code. A code still works only once.

## [3.0.6] - 2026-12-01

### New

- DockNest now reports its health to Docker: `docker ps`, Portainer, Dockge and other tools show the API and worker containers as healthy, or unhealthy if the app stops answering. The check starts after a two-minute grace period, so a slow first start or migration is never reported as a failure.

### Security

- Alert connection settings and environment values for launched sites refuse reserved names such as `__proto__`, `constructor` and `prototype`.
- The Docker image is built on the latest Node.js 24 base image and installs Debian's security updates (zlib, zstd, PAM) when it is built. npm, which DockNest does not use at runtime, is no longer in the image, which removes its bundled vulnerable libraries.
- The NAS helper runtime image includes the fixed musl C library.

## [3.0.5] - 2026-11-29

### New

- Backup defaults now have a Full and an Incremental tab, each with its own schedule, time zone and backups to keep (Incremental also sets how often a full backup is made), and you choose which type new apps use. Your current defaults become the Full tab, and new apps still start as Full until you change that ([#314](https://github.com/DahanItamar/DockNest/issues/314)).
- Add app has a new Backup plan step, and each app's Backup schedule shows the same plan: Automatic backups, the backup type and its settings. Switching type fills in that type's defaults; changes apply to that app only, and "Change defaults" opens Backup defaults. Static websites always use Full.
- Backups of apps using incremental backups are named by kind in Jobs, Backups and the "Backup finished" alert: "Full backup" or "Incremental backup (3 of 5)".

### Changed

- New apps' automatic backups now always start on. Backup defaults no longer has "Start the schedule for new apps", so a saved "off" there no longer applies. You can still turn Automatic backups off for one app in Add app or in its Backup schedule.
- The separate Incremental backups dialog is gone: the app's Backup schedule now holds its backup type, and Back up now makes the next backup of the plan, full or incremental.
- Clearer wording in the Backup schedule dialog: "Backups to keep", "Automatic backups" (which says when the app is backed up), and a description of each backup type.

### Improved

- Screen readers and voice control now hear the names you see: the menu's Dashboard item, the Collapse menu button, the DockNest logo, and the apps and storage in the phone Map list. The selected Month or Year button on the dashboard is easier to read.

### Fixed

- The Update Center no longer says "Resolve recovery review first" while a backup is simply running. It now says the update can start when the job finishes, and shows it as a note instead of an error.

### Security

- A very long value typed into a few settings (a storage folder path, a pasted cloud-drive sign-in token, an SSH key fingerprint, or a Compose file in Safe Edit) can no longer make DockNest unresponsive for everyone while it is checked.
- Recovery Guide restore commands now work when an app's folder path contains "!": pasted into a terminal, they no longer fail with "event not found".
- The Docker image now ships rclone 1.76.0 (was 1.70.3). The older rclone had published critical vulnerabilities, most in rclone features DockNest does not use (serve, remote control), and one in TLS certificate checks of its Go runtime. Cloud drive connections keep working as before.

## [3.0.4] - 2026-11-28

### Fixed

- SFTP storage on a NAS (such as UGREEN UGOS Pro) whose backup folder sits inside a share root no longer fails the connection test with "Permission denied". When the storage really refuses to create the folder or write in it, the message now says what to do ([#306](https://github.com/DahanItamar/DockNest/issues/306)).
- Backups no longer refuse an app because a Docker management UI (Arcane, Dockge, Portainer, Komodo) mounts the projects folder. An outside container that mounts the folder read-only is allowed, so is one whose folder this app's backup excludes, and so is one you label `docknest.shared-mount=ignore`. The message now says how to fix it ([#307](https://github.com/DahanItamar/DockNest/issues/307)).

## [3.0.3] - 2026-11-28

### New

- Backup defaults: set the schedule, time zone, number of backups to keep, and whether the schedule starts on, for every new app. Open it from Settings or from Apps & Schedules. Apps you already added keep their own schedule; nothing changes until you save defaults ([#304](https://github.com/DahanItamar/DockNest/issues/304)).
- Add app shows the schedule the new app will get, and Change sets a different one for that app.

### Improved

- A new schedule editor for Backup defaults, Add app and each app's Schedule: hourly (every 1 to 12 hours), daily, weekly on several days, monthly or cron, with the next three runs shown in the chosen time zone.

## [3.0.2] - 2026-11-25

### Fixed

- The browser tab icon now updates reliably in Chrome when you change your accent colour. It could stay the old colour before.

## [3.0.1] - 2026-11-25

### Fixed

- The browser tab icon now follows your accent colour.
- Connections now has Cloudflare (DNS), so the domain check can read records behind Cloudflare.
- The domain check names the app clearly when no proxy rule routes a domain to it.
- Sites behind a Cloudflare Tunnel no longer show a failed proxy step.

## [3.0.0] - 2026-11-25

Upgrading from 2.16.x: [docs/upgrading.md](docs/upgrading.md#upgrading-to-300). Backups of Podman and rootless apps use backup format 3, which 2.16 cannot restore.

### New

- Recovery time: how long each app took to come back in its newest passed restore test, on the dashboard, the Map and Restore tests. Existing tests already count.
- Client reports: a Clients page; group apps per client and make a monthly PDF of backups, restore tests, recovery time, certificate, hardening grade and domain checks, downloaded or emailed to up to 3 people. Never shows server addresses, logins or paths. See [client reports](docs/client-reports.md).
- Cloud drives as backup storage: Google Drive, OneDrive, Dropbox, WebDAV, SMB shares and a mounted local folder, with Reconnect and an alert when a sign-in expires. See [cloud drives](docs/cloud-drives.md).
- NAS servers: TrueNAS SCALE, as root or a non-root SSH user with passwordless sudo, with a sealed helper container when the NAS has no Python. Unraid and Synology are early access under Settings (off by default); until then they connect as normal Linux servers with Docker. See [NAS servers](docs/nas-servers.md).
- Podman and rootless Docker: servers list their engines, Discover groups apps by engine, and such apps can be backed up, restored and restore-tested in the same kind of engine. Not yet: systemd-managed (quadlet) apps, native databases, several containers in one restore, incremental backups and moves between engines.
- Notification center: a bell and a Notifications page with folders, filters, Archive and toasts for new problems.
- New look: slate neutrals and a teal accent, with an accent colour choice (Teal, Blue, Indigo, Orange, Pink) under Settings > Appearance. Apps (was Sites) and Self Backup are the new names; nothing to change.
- Recovery Guide: numbered steps and exact commands to bring every app back on a new server, as a PDF (Hebrew included), with expected recovery time per app. A login-free copy is saved next to the recovery kit after every Self Backup.
- Recovery kit: checked after every Self Backup and on demand (alert on failure); optional split so K of N trusted people can open it together.
- Keys safe: finds app encryption keys (Laravel, n8n, Rails, authentik, Paperless-ngx, Outline, Gitea, Nextcloud, Vaultwarden and others) and checks they are inside the last backup. Key values never leave the server.
- Backup coverage and linked apps: every container and volume on a server and whether an app backs it up, plus which apps depend on each other.
- Domain checks: follow each domain through DNS, proxy (nginx, Nginx Proxy Manager, Caddy, Traefik), app and certificate; shown on the Map. Domains move with their app.
- Restore check also lists cron jobs, timers, networks, volumes, secrets and certificates a restore on a new server would miss. See [restore check](docs/restore-check.md).
- Redis, Valkey and MongoDB (6.0 to 8.0) apps are detected and backed up; online dumps for PostgreSQL, MySQL, MariaDB, Redis and Valkey (opt-in).
- Portainer and Dockge stacks are found when adding an app; apps started with plain `docker run` get a Compose preview and a readable Compose file inside the backup.
- Alerts: "Backup missed", "Configuration changed", "Client report failed" and a cloud-drive Reconnect alert.
- Append-only SFTP storage is detected, and SFTP capacity fills in automatically.
- Restore tests can read the backup copy on your second storage.

### Improved

- One main button per screen, quiet text links for secondary actions, one actions menu per list row, consistent dialogs, tabs and fields.
- The Map: curved lines, a domain tree, drag anywhere with positions remembered, Fit to screen keeps names readable, new details panels, a Keys padlock, and the storage an app really uses.
- Adding an app hides containers that are already backed up and refuses duplicates.
- A move no longer stops over configuration files outside the app folders; it names them to put back by hand. It also checks for owner and permission problems on the new server and lists domains that need new DNS.
- A backup stopped by a changing folder names that folder.
- Moving a `docker run` app keeps its hostname, limits, DNS, log settings and other options.
- Google Drive makes fewer calls, and a slow test shows "Still checking" instead of failing the page.

### Fixed

- Cloud drives: sign-in links appear, OneDrive lists its drives, the Microsoft and Dropbox `localhost:53682` address and personal Microsoft accounts are accepted, the account name shows (masked), and certificate problems are reported as such.
- Reconnecting Google Drive with a different Google app asks first; a backup Google no longer shows is reported as not visible, not damaged.
- A server where Docker is installed but stopped no longer fails a scan; Podman users without a runtime folder get a plain fix.
- The Recovery Guide shows the whole install command and is denser; the Map no longer leaves stale messages; the move preview has no empty gap.
- A static site that nginx serves from a folder shows an "Add as app" link instead of a failed proxy.

### Security

- A new system password must be 12 to 128 characters (existing passwords keep working). After 20 failed sign-ins from anyone within 15 minutes, sign-in pauses briefly.
- NAS connections no longer need root SSH; the helper runtime image is pinned, checksum-verified and run with no network. Cloud-drive tools are checksum-pinned.
- Google Drive sign-in asks only for access to files DockNest creates.

## [2.16.4] - 2026-11-14

See [docs/releases/2026-11-14-v2.16.4.md](docs/releases/2026-11-14-v2.16.4.md).

### Added

- Edit the SQLite database files of each service in the site settings (Advanced backup settings). Services that declare the same files share one list.
- A failed backup caused by a missing or linked SQLite file now shows the file and the service, with **Remove path** and **Open settings** buttons.
- Jobs: a restore test is one row with its steps folded under it, the failed step highlighted.

### Fixed

- Restore tests now work for sites with fixed container IP addresses, and for sites where one container shares another's network (a sidecar). The test copy ignores the fixed addresses and the sidecar joins its partner's isolated copy.
- Restores, restore tests, moves and Safe Edit no longer refuse a folder or mount path that contains a comma or a double quote.
- Connections settings no longer shows a double line between its two switches.
- Helper containers named like postgres-exporter or redis-commander are no longer mistaken for databases and refused when you back up a site. Anything else that looks like a database, and any container that really runs one, still needs its database settings.
- A backup that fails because a declared SQLite database file is missing or has become a link now names that file, so you know which entry to fix in the site settings.

## [2.16.3] - 2026-11-10

See [docs/releases/2026-11-10-v2.16.3.md](docs/releases/2026-11-10-v2.16.3.md).

### Added

- Safe Edit: an **Undo change** button on a finished edit that replaced the Compose file. It puts the file back as it was, as its own change with a backup first and an automatic rollback. Only the newest change can be undone, and not after the file was edited outside DockNest.
- Safe Edit: remove an environment variable (bin icon next to Replace). Review shows what is removed and which services use it, and DockNest refuses to remove a variable the Compose file needs.
- Safe Edit: an Advanced setting on Review for the time limit (60 to 600 seconds), with a warning for very long or too short limits. A rollback after a timeout now says which limit was used.

### Fixed

- Moving a Compose site whose security settings name a seccomp profile file now checks that the file exists on the new server before the move starts, instead of failing at the end.

### Security

- Safe Edit now checks a changed Compose file in an isolated view of the server that shows only the site's own files, with no network and no Docker access. A change that pulls in services or volumes the file does not list itself is refused. Nothing new is downloaded. A site whose Compose files read files from outside its own folders may now show "Change it by hand" instead of the editor, and so may servers that run Docker from Snap or run inside an unprivileged LXC container.

## [2.16.2] - 2026-11-07

See [docs/releases/2026-11-07-v2.16.2.md](docs/releases/2026-11-07-v2.16.2.md).

### Fixed

- Server cleanup no longer offers build cache on servers where Docker uses the containerd image store (the default from Docker 29). There, Docker counts image layers again as build cache, so the scan showed gigabytes that a clean could not free.

## [2.16.1] - 2026-11-06

See [docs/releases/2026-11-06-v2.16.1.md](docs/releases/2026-11-06-v2.16.1.md).

### Fixed

- Server cleanup now removes the build cache it shows. It used to keep the cache of images that still exist, so most of the "Build cache" figure stayed after every clean. The scan now counts only cache a clean removes: unused and not used in the last day.

## [2.16.0] - 2026-11-03

See [docs/releases/2026-11-03-v2.16.0.md](docs/releases/2026-11-03-v2.16.0.md).

### Added

- Launch a new Docker site from the Map with a Compose file or a Git repository. DockNest checks the source and server, sets up nginx and HTTPS when DNS is ready, then starts backups and optional restore tests.
- Private Git launches can use a read-only deploy key with a confirmed Git host key.
- Alert event **Launch needs you**, sent when a failed launch could not remove everything it made on the server.

### Changed

- `scripts/upgrade.sh` also refuses to go back to a release before 2.16 while a launch is queued, running or needs attention, because older releases cannot resume or remove it.
- The maintenance page now lets certificate renewal checks through, so a renewal during a backup no longer fails. Existing sites get this the next time their maintenance page is set up.

### Fixed

- The Hardening findings window now shows the full container name and fix on every screen size, instead of cutting them off.

## [2.15.0] - 2026-11-03

See [docs/releases/2026-11-03-v2.15.0.md](docs/releases/2026-11-03-v2.15.0.md).

### Added

- Safe Edit (beta): administrators can change a site's Compose file, environment values, published ports and image tag from DockNest. Saving takes a backup first, shows the maintenance page, applies the change and checks the site comes up. If it does not, DockNest puts the previous version back by itself. When the image changed, it also puts the data back in place from a safety copy it made on the server just before the change (the copy is removed afterwards). Environment values are write-only: never shown, stored or logged. See [docs/safe-edit-guide.md](docs/safe-edit-guide.md).
- Two alert events: **Change undone** and **Change needs you**. Existing alert lines do not gain them.
- Self-heal (off by default, per site): when Docker marks a container of a site unhealthy, DockNest restarts it, up to 3 times an hour by default and at least 60 seconds apart, and never while a backup, restore, move, Safe Edit or maintenance is in progress. Two new alert events, "Container restarted" (first restart in a window) and "Self-heal stopped"; existing alert lines do not get them automatically. Works only while DockNest is running. See [docs/self-heal-guide.md](docs/self-heal-guide.md).

### Changed

- `scripts/upgrade.sh` refuses to go back to a release before 2.15 while a Safe Edit is unfinished, and waits for Safe Edit and self-heal steps like for other running work.

## [2.14.0] - 2026-11-02

See [docs/releases/2026-11-02-v2.14.0.md](docs/releases/2026-11-02-v2.14.0.md).

### Added

- Server cleanup on the Storage page: scan a server, see how much space stopped containers, dangling images, unused anonymous volumes and old build cache take, and remove them after you confirm. Anything a site, backup, restore test, move or kept old copy still needs, and DockNest itself, is never removed. See [docs/server-cleanup.md](docs/server-cleanup.md).
- Certificate alerts: get an alert when a site's TLS certificate expires within 14 days (change it under Connections settings) or when certbot fails to renew it. DockNest reads certificate dates only while it already backs up, checks or discovers a site, so nothing new runs on your servers. Tick the two new events on an alert line in the Map. See [docs/alerts.md](docs/alerts.md#certificates).
- Hardening score: each Docker site now gets a security grade from A to F, with a one-line fix for each finding (privileged mode, Docker socket, root user, open ports, memory limit, image tag, healthcheck, privilege escalation, extra capabilities). It shows on each site card and in the Map, updates on server scans and backups, and never changes the site. See [docs/hardening-score.md](docs/hardening-score.md).

### Fixed

- Restores, restore tests and moves now keep the original container's read-only root, dropped capabilities, no-new-privileges, seccomp and AppArmor settings. A copy never runs with fewer protections; when a setting cannot be kept (for example an AppArmor profile missing on the server), DockNest stops with the reason. Hardened sites, such as ones that drop all capabilities and add a few back, can now be restore tested.
- Moving a Compose site that adds only Docker's default capabilities (`cap_add: [CHOWN]`) no longer stops at the Compose check.
- Site cards on the Sites page no longer clip the left icon in the footer at 1440px; narrow cards stack the footer instead.

## [2.13.5] - 2026-11-01

See [docs/releases/2026-11-01-v2.13.5.md](docs/releases/2026-11-01-v2.13.5.md).

### Fixed

- Restore tests and restores now accept containers that add only capabilities every container already has (for example `CHOWN`, `SETUID`, `SETGID`). They used to stop with "Host privileges or shared namespace networking cannot be restored automatically". Containers that add other capabilities, or drop any, are still refused.
- Boot recovery can be installed with a larger server helper (limit raised from 512 KiB to 1 MiB, like the restore test reaper).

## [2.13.4] - 2026-10-31

See [docs/releases/2026-10-31-v2.13.4.md](docs/releases/2026-10-31-v2.13.4.md).

### Changed

- If you installed boot recovery on a site, install it once more after this update (administrators: `POST /api/sites/:id/boot-recovery`); until then it reports `bootRecoveryOutdated`. The server helper was reorganised internally; what it does is unchanged.

## [2.13.3] - 2026-10-30

See [docs/releases/2026-10-30-v2.13.3.md](docs/releases/2026-10-30-v2.13.3.md).

### Fixed

- Boot recovery stopped at the first step after a reboot and left the maintenance page on: since 2.13.2 the shared staging folder lets others pass through (0711), and the boot recovery driver still required 0700. The driver now accepts a pass-through staging folder while job folders and journals stay private to root. Found in a real reboot drill.

## [2.13.2] - 2026-10-30

See [docs/releases/2026-10-30-v2.13.2.md](docs/releases/2026-10-30-v2.13.2.md).

### Fixed

- Boot recovery could not be installed on a server that had already made a backup or held a maintenance page: the staging folder `/var/lib/docknest` was created readable by everyone (0755), and boot recovery requires it private. DockNest now keeps it root-only with pass-through access for others (0711), which nginx needs to reach a maintenance page kept inside it, and fixes existing folders automatically.

## [2.13.1] - 2026-10-30

See [docs/releases/2026-10-30-v2.13.1.md](docs/releases/2026-10-30-v2.13.1.md).

### Changed

- Restore tests are no longer beta. They were validated on real production sites, including a restore from an incremental chain.

### Security

- Updated body-parser, qs and zod to versions that fix denial-of-service issues reported by Dependabot (oversized or malformed requests could slow or crash the API).

## [2.13.0] - 2026-10-30

See [docs/releases/2026-10-30-v2.13.0.md](docs/releases/2026-10-30-v2.13.0.md).

### Added

- Automatic maintenance page for sites behind nginx on the server. Add a site with **Show a maintenance page during backups** ticked, or choose **Set up maintenance page** in Check readiness. DockNest adds its own snippet with one include line per server block, tests nginx, checks the page on your domain, and undoes everything if a step fails.

### Changed

- The maintenance page is now optional for Docker sites. When it is not set up, a backup still runs and the job shows a warning that visitors may see an error for the few seconds the containers are stopped. Check readiness lists it as optional.
- Jobs table: the details icon comes first in the Details column, so it lines up on every row, with Review recovery after it.

### Fixed

- A Docker site without the maintenance page could not be backed up, and the failed attempt locked the site with RESTART_FAILED even though nothing had been stopped. Review recovery could then never unlock it. Leaving maintenance now never fails when the page was never on, and Review recovery unlocks a site once automatic recovery has finished and the live health, container and public checks pass.

## [2.12.2] - 2026-10-30

See [docs/releases/2026-10-30-v2.12.2.md](docs/releases/2026-10-30-v2.12.2.md).

### Fixed

- Docker sites with RAM folders (`tmpfs`) now back up without extra setup. Every RAM folder is recreated empty on restore with its original options, including `/var/run`, folders without size or mode options, and Compose long-syntax `type: tmpfs` mounts. The Edit configuration checkbox is gone. A folder at an unusual path or with options DockNest does not recognize now fails with a message naming the container and folder.

## [2.12.1] - 2026-10-29

See [docs/releases/2026-10-29-v2.12.1.md](docs/releases/2026-10-29-v2.12.1.md).

### Changed

- Update Center: when the updater refuses because of its rate limit, the message now says which limit was reached (60 seconds between runs, or 6 runs per 24 hours) and when you can update again.
- Update Center: a rolled-back or stuck update that the running version has already passed, for example after a manual upgrade, now shows as Superseded instead of a failure.
- The Recovery guide on the backup page uses plus and minus icons instead of text symbols.

### Fixed

- Connections: a New connection click made while the list is still loading now opens the dialog once the list appears.
- Incremental backups: an increment that cannot be confirmed as part of its chain is no longer saved. The backup shows as failed, you get the Backup failed alert, and the next backup is full.
- Incremental backups: re-verifying a backup also checks the backups built on it. A broken chain is shown, its backups are marked unverified, and you get an alert.
- Recovery kit: restore an incremental backup without DockNest from a plain copy of your storage folder. The kit finds the chain, checks it and rebuilds the files, including deleted and renamed folders.
- A command-line upgrade that cannot register the new version with the host updater (for example a checkout that does not belong to root) now ends with the exact `sudo scripts/install-updater.sh --repair` command to run, instead of a note in the middle of the output.
- Install on server refuses to install Docker for a site with several containers when it cannot read which Docker version the server's packages offer, as it already did for a version older than 28.
- An install that apt stops because it would have to remove other software is reported as a conflict.

### Security

- **This changes what new backups contain.** `.ssh` and `.gnupg` folders inside a host folder mounted into a container, such as a home folder, are no longer copied; the rest of the mount is. The job result and the readiness check name each folder left out, so you can recover those keys separately.
- Restores and moves no longer keep setuid or setgid permissions (or file capabilities) on restored files, so a backup cannot plant a program that runs with another user's rights. Folders keep their setgid and sticky bits.

## [2.12.0] - 2026-10-29

See [docs/releases/2026-10-29-v2.12.0.md](docs/releases/2026-10-29-v2.12.0.md).

### Added

- Incremental backups (beta, off by default, per site). By default a full backup is followed by 6 increments (you can change it) that hold only the files that changed in your mounts, so backups of large uploads or database folders take less storage. Every restore point restores to a complete copy, from the main storage or from a backup copy. Images are saved as before, so the saving comes from mount data. The storage report shows what was saved.
- Download chain: an increment downloads as its encrypted packages plus an order file. The recovery kit tool checks the chain before decrypting it.

### Changed

- Nothing changes until you turn incremental backups on for a site. Existing backups stay complete packages.
- Before going back to 2.11, turn incremental backups off for every site, then make a backup. With the option off it is a plain full package that 2.11 restores.
- ZIP download is for full backups; for an increment use Download chain.
- Connect storage starts with a provider (own server or NAS, Hetzner, rsync.net, MinIO, Amazon S3, Cloudflare R2, Backblaze B2, Wasabi or another) and fills in its defaults, including the endpoint from your region or Cloudflare account ID. The footer buttons stay in view on small screens.

## [2.11.1] - 2026-10-28

See [docs/releases/2026-10-28-v2.11.1.md](docs/releases/2026-10-28-v2.11.1.md).

### Changed

- Sign-in asks for the password first, then the authenticator code in six boxes. Paste or autofill fills all six; a recovery code can be typed instead.
- Number fields no longer show up/down arrows.

### Fixed

- Update Center: after an update from the command line, in-app updates no longer fail with "cannot confirm which version is installed". When `scripts/upgrade.sh` already runs as root (a root-owned checkout), it registers the new version with the host updater itself. Otherwise run `sudo scripts/install-updater.sh --repair` after a command-line upgrade; the script and the Update Center both show that command, and `--repair` also clears an earlier refusal.

### Security

- **This changes what new backups contain.** A container's bind mount of password files, sudo rules or SSH keys is no longer copied. Examples are a `.ssh` folder, `/etc/ssh`, `/etc/sudoers.d`, or a system folder such as `/etc` that contains them. The backup keeps running and an empty placeholder takes the mount's place. The job result and the readiness check name each such mount. Recover these files separately. A move refuses such a site, so move it by hand.
- Moves create folders only in application locations: /opt, /srv, /var/www, /var/lib/<app>, a home folder or another top-level data folder. They never write into operating system, package manager or cloud-init state (for example /var/lib/cloud or /var/lib/dpkg), into hidden start-up files or ~/bin in a home folder, through a symbolic link (except the standard top-level links on image-based systems such as Fedora CoreOS), or into a /var/lib folder that already belongs to another program.
- Moves refuse a backup that names the host network or another container's network, and refuse relative or `..` configuration paths. Settings are only rewritten in files the move itself placed.
- Restores and moves refuse an image archive that names image tags. DockNest backups save images by ID, so an archive with tags was not made by DockNest. Existing tags on the target server are never changed.
- Updater: the caller check accepts the api container's cgroup only at its real host location, and logs the cgroup path when it refuses a caller.

## [2.11.0] - 2026-10-28

See [docs/releases/2026-10-28-v2.11.0.md](docs/releases/2026-10-28-v2.11.0.md).

### Added

- Storage per site: a site can use its own main backup destination instead of the default one.
- Backup copies: keep up to three extra copies of each backup on other destinations (for example SFTP plus S3). Copies follow in the background, retry on failure, send alerts, keep their own retention and can be used to restore if the main copy is gone.

### Changed

- S3-compatible storage is no longer beta.
- Storage report: the **Incremental saving** card is now **Possible saving**, so it is clear DockNest does not make incremental backups yet; the number is a best-case estimate of what they could save.

### Fixed

- Storage: two fast Enter presses in Connect storage no longer post the form twice.
- ZIP downloads always contain regular files, whatever file type a backup package claims.

## [2.10.1] - 2026-10-28

See [docs/releases/2026-10-28-v2.10.1.md](docs/releases/2026-10-28-v2.10.1.md).

### Changed

- Storage: **Add storage destination** now opens in a dialog instead of a form at the bottom of the page.

### Removed

- The **System health** card in the sidebar.

### Fixed

- New connection: opening the Provider list no longer leaves the dialog looking empty and unclickable. The list now opens right under the field.

## [2.10.0] - 2026-10-27

See [docs/releases/2026-10-27-v2.10.0.md](docs/releases/2026-10-27-v2.10.0.md).

### Added

- Alert channels: alerts can now go to 13 providers. Telegram and Email are joined by WhatsApp (Meta WhatsApp Cloud API, with an approved template by default), Discord, Slack, Microsoft Teams (Workflows), Google Chat, Mattermost, ntfy, Gotify, Pushover, Matrix and "Other (webhook URL)" under Advanced. One message template for all of them: a title, the site and server, a plain reason and a link that opens the job after sign-in.
- Administration, **Connections**: one page for the logins your alerts use, with Used by, Last test, Send test, Edit (secrets are "Saved, hidden" and can only be replaced) and Delete (refused while a node uses it). A warning shows when a real alert could not be sent. Two settings, both off by default: **Allow private network** (for a self-hosted ntfy, Gotify, Matrix or Mattermost) and **Operators can manage alerts**. On the Map an alert node is now a provider plus a Connection; delete a node with the Delete key or the icon on its corner. Existing Telegram and Email alerts keep working with no action. See [docs/alerts.md](docs/alerts.md) and [docs/upgrading.md](docs/upgrading.md).

### Deprecated

- `channelId` in `/api/alerts/rules`: use `nodeId`. The old name is still accepted in this release.

### Removed

- The 2.8 alert routes `/api/alerts/credentials` and `/api/alerts/channels`. Use `/api/connections` and `/api/alerts/nodes`.

### Changed

- The Storage page has a cleaner, balanced layout: summary tiles, sites by size, a growth chart that starts when your history starts, and destination cards with their capacity used. Sizes now read the same everywhere in DockNest, in decimal units (1 GB = 1,000 MB, 1 TB = 1,000 GB), so a 2 TB destination shows as 2 TB.

## [2.9.0] - 2026-10-27

See [docs/releases/2026-10-27-v2.9.0.md](docs/releases/2026-10-27-v2.9.0.md).

### Added

- Automatic restore tests (beta, 2.9.0): per site, DockNest restores the latest verified backup onto a test server you choose, starts it, runs checks (containers running and healthy, still running after 60 seconds, database checks, optional internal web check), records the result and removes everything it created. Off by default; daily, weekly or monthly. Limits for time, memory and CPU; no internet unless an administrator turns on **Allow internet** (mail ports, the metadata service and the test server's own addresses are blocked inside the copy). Testing on the site's own server is opt-in. Results: passed, failed, couldn't run, cancelled. New alerts: failed, couldn't run, passed again, needs you. Clean-up survives restarts. See [docs/restore-tests-guide.md](docs/restore-tests-guide.md) and [docs/restore-tests.md](docs/restore-tests.md).
- Storage report on the Storage page: space per site and per storage, growth over the last 30 days and a labelled best-case estimate of what incremental backups could save. New API: `GET /api/storage-report` (administrators). It reads metadata only.

### Changed

- Redesigned sign-in and first-run setup pages: a split screen with the DockNest logo and a calm animated backdrop, a monochrome look, a show/hide password button, and one short inline error ("Invalid password or code." never says which part was wrong).
- New Mauve ink colour palette in light and dark: neutrals carry a hint of the brand purple, better contrast for charts.
- Maintenance page: "Powered by DockNest" in the footer now links to the DockNest project on GitHub. It is part of the page and is always shown.
- License: a NOTICE file adds one AGPL-3.0 section 7(b) term: the "Powered by DockNest" credit and its link must be kept on visitor pages, including in modified versions.
- Database migration 9 adds restore test tables only; nothing existing changes, and releases before 2.9.0 keep working on it. Finish or cancel tests before rolling back. See [docs/upgrading.md](docs/upgrading.md) and [docs/security.md](docs/security.md).

### Fixed

- Map details panel: copy is now an icon on the right of each value, long values no longer get cut off, and the Alerts section matches the rest of the panel.

## [2.8.2] - 2026-10-24

See [docs/releases/2026-10-24-v2.8.2.md](docs/releases/2026-10-24-v2.8.2.md).

### Fixed

- Full ZIP download behind Cloudflare and other proxies: **Download ZIP** now opens a "Preparing your ZIP" window that checks the whole backup first (progress, percent and time left, "ready for 60 minutes"), then starts the download immediately, so no request sits silent long enough to be cut (error 524). The ZIP is still never stored on the server: the backup is read once to verify it and again while the ZIP streams to your computer, and the download fails visibly if the backup changed in between. Hard links inside a backup appear in the ZIP as small notes (the original archives keep them). New API: `POST/GET/DELETE /api/backups/:id/zip-exports` and `.../download`; the old `?format=zip` link keeps working for backups up to 500 MB. See [docs/backup-format.md](docs/backup-format.md) and [docs/security.md](docs/security.md).

## [2.8.1] - 2026-10-24

See [docs/releases/2026-10-24-v2.8.1.md](docs/releases/2026-10-24-v2.8.1.md).

### Fixed

- Full ZIP download: the ZIP is streamed to the browser instead of being saved on the server first, and the space check asks for the backup's size plus 2 GiB instead of eight times its size. A 11.5 GB backup on a server with 61 GB free was refused before; it now downloads. The backup is still fully authenticated before the first byte is sent, and the export stops cleanly if the server runs low on space.

## [2.8.0] - 2026-10-24

See [docs/releases/2026-10-24-v2.8.0.md](docs/releases/2026-10-24-v2.8.0.md).

### Added

- Map (2.8.0): solid lines that light up their whole path on hover or selection; nodes can be dragged by their body while you work (grid snap, Undo and Redo, Tidy up, smooth glide when the layout re-sorts, nothing saved); drag items from "+" onto the map; richer details with copy buttons.
- Alerts on the Map (2.8.0): Telegram and Email alert nodes, a DockNest source node and purple lines for rules. Drag from the small circle on a server, site or DockNest to an alert (or use "Send alerts to…" in its details), tick the events in a sheet, click a line to change or remove it. "+" adds Telegram or Email alerts; secrets are never shown again ("Saved" and Replace), saving needs re-verification, and "Send test message" shows the result in plain words. On phones the list has an Alerts section. Administrators only.
- Alerts engine (2.8.0, backend; the Map screens come separately): Telegram and email nodes that share sealed credentials (one bot or mail account can serve several nodes), each with a "send test message" button, and lines (rules) that choose which events reach them: backup failed or finished, a move finished or waiting for you, a server not answering or low on disk, and a new DockNest release. Messages are short and plain, retried up to 3 times and never repeated within 10 minutes. Credentials are sealed with the master key and never shown again. Email is always encrypted. See [docs/alerts.md](docs/alerts.md). Upgrade-safe: one new additive database migration (8) and nothing is sent until you add a channel.

## [2.7.0] - 2026-10-24

See [docs/releases/2026-10-24-v2.7.0.md](docs/releases/2026-10-24-v2.7.0.md).

### Added

- Moving a site: when the new server lacks nginx, Docker, Docker Compose 2 or certbot, an administrator can ask DockNest to install it (optional; confirmed with re-verification, with a "Show command" line to run it yourself). Supported on Debian and Ubuntu (apt) and Fedora, Rocky, AlmaLinux and RHEL (dnf) with the system's own packages only: no repositories added, no scripts downloaded, no configuration edited, nothing removed. Backend: `POST /api/servers/:id/install`, a fixed package list and argv in the remote helper, the `install` field on preflight checks, and a new additive `server_installs` table (schema v7). See docs/moving-sites.md and docs/security.md.
- Map v2: an n8n-style canvas with square nodes, ports and elbow lines, and a Backup storage column (free space, which sites back up there). The map always opens at regular size; Fit to screen shrinks it only when you ask.
- Map: click a server, site or storage node to open its details on the right (domains, containers, databases that move with the site, backup storage, last backup, tools on the server). "+" at the top right adds a server or backup storage; "+" beside a server lists the Docker projects and nginx sites found there that are not added yet, and opens the existing Add site wizard with that site chosen.
- Moving a site on the Map: pull the end of its line off the server (the site shows "Not connected" and Save changes stays off) and drop it on another server. Keyboard and phone have the same steps.

### Fixed

- Map: the map takes exactly the height left on the screen, so the whole map and the hint below it are visible without scrolling on any screen size.
- Map on phones: in "Move … to", a long reason a server cannot be used wraps inside its card instead of running off the screen, and the sheet opens with focus on its title, so Cancel no longer shows a focus ring on open and keeps clear of the iPhone home bar.
- Update button: a run that stopped before changing anything (for example a failed signature check, low disk space, or jobs still running) no longer uses up one of the 6 updates allowed per day. Before, a few such stops could block the button for the rest of the day. A separate limit of 24 attempts per day still applies. Takes effect after `sudo scripts/install-updater.sh --repair` on the host.
- Moving a site: every "cannot move here" reason is one short, plain sentence that says what to do, for example "web-box needs nginx. Install it, then try again." instead of a longer technical one.

### Changed

- Release notes are short and written for dashboard users (New, Better, Fixed, Security, Before you update); testing details stay in the changelog and the release pull request. The pull request template asks for a one-line user-facing release note. The 2.6.0 notes use the new style.

## [2.6.0] - 2026-10-23

See [docs/releases/2026-10-23-v2.6.0.md](docs/releases/2026-10-23-v2.6.0.md).

### Added

- Map page (read-only): servers and their sites, arranged automatically, with pan, zoom, Fit to screen and a list view on phones. `npm run test:map` browser suite.
- Map move flow (administrators): drag a site to another server, Save changes, a plain "Ready to move" summary (advanced settings collapsed), simple progress with Cancel until the switch, then one DNS record to copy while DockNest waits for the domain. Operators see the map read-only. On phones, "Move to…" opens the same steps as full-screen sheets. The UI talks to `/api/moves` through `web/map/moves-client.js`.
- Site move engine: administrators can preview, start, follow and cancel moving a site to another server through `/api/moves` ([docs/moving-sites.md](docs/moving-sites.md)). DockNest takes a fresh verified backup, deploys and tests a copy on the new server (loopback only, outgoing mail blocked where the firewall allows), takes a final copy behind the maintenance page, waits for your DNS change and keeps the old copy stopped for 7 days. Ports taken on the new server move to the next free one; DockNest writes one nginx file of its own and never installs software, overwrites existing folders or deletes data. An estimated downtime over 30 minutes is a warning that needs "Move anyway" rather than a refusal. Real moves are validated only by the two-host Linux integration test.
- Moving a site, safety: a failure after the DNS switch never undoes the move (the new copy and its data are kept; Try again or Switch back), Cancel and go back while waiting for DNS, a 48-hour DNS wait limit, Cloudflare-proxied domains explained and confirmable, a slow step is stopped on the server before Try again, and cancel, continue and resolve need a recent re-verification. Moves refuse system and protected paths, Compose settings the backup does not hold and an existing Compose project of the same name; removing an old copy deletes only its own read-write data. Move jobs use statuses older releases ignore; finish or cancel moves before rolling back.
- Moving a site, continued: **Switch back** within the 7 days, **Remove old copy** (never automatic; keeps data folders unless "also delete the old data" is ticked), an optional Cloudflare token for automatic DNS switching (sealed, never shown again), Compose sites deployed through a generated Compose override, outgoing email from the test copy blocked through Docker's firewall chain where available (the preview says when it is not), step time limits that ask you to Try again or Undo, and the exact certbot command when the new server has no certificate account.

### Changed

- CI runs once per change (main pushes and pull requests), cancels superseded pull-request runs, and runs the Linux integration suite on main and on pull requests that are ready for review (skipped on drafts).

### Fixed

- Access: the users table splits Status and Role into their own columns, aligned like the other tables, and the Active status shows its proper icon.
- Storage card buttons now really share the full width of the card; an older layout rule still placed them in three fixed columns.

## [2.5.0] - 2026-10-23

See [docs/releases/2026-10-23-v2.5.0.md](docs/releases/2026-10-23-v2.5.0.md).

### Added

- Branded error pages in one shared style (a full-screen page with a large status code that fades out, one sentence and one button): 404 for unknown pages, 403 when an operator opens an administrator page, 401 when a session ends, and the 500 "This page stopped working" screen (Reload page and Open GitHub unchanged, same privacy behaviour).
- `public/unavailable.html`: a self-contained 503 page for reverse proxies that retries every 10 seconds. The bundled Caddy profile serves it automatically; `docs/deployment.md` shows nginx and Caddy setups.
- `npm run test:status-pages` browser suite.

### Fixed

- Upgrades keep the previous release's image. `scripts/upgrade.sh` tags it `<repository>:pre-upgrade` before it builds or pulls and `<repository>:previous` (`docknest:previous` from source) after a success, so `docker compose build` re-tagging `docknest:local` no longer leaves it without a name, where Docker's containerd image store could drop it and the printed rollback (`docker tag sha256:… docknest:local`) failed with "No such image". The rollback hint now uses the tag. The installed release's script runs an upgrade, so this takes effect from the upgrade after the one that installs it; before upgrading from 2.4.1 or earlier, run `docker tag docknest:local docknest:previous` to keep that release's image ([docs/upgrading.md](docs/upgrading.md#what-is-removed-after-an-upgrade)).

### Changed

- Unknown non-API paths now answer with status 404 and the app, which shows its 404 page. API 404s remain JSON.

- Storage card buttons share the full width of the card, so a card with two buttons has no empty space beside them.
- Retention after a successful upgrade keeps exactly the running and the previous DockNest image and removes every other image of the installation's repository that no container uses (including legacy tags such as `docknest:sqlite-online`), its recorded untagged images, and untagged images with the new Dockerfile label `io.github.dahanitamar.docknest` (old releases and build stages). Never `--force`, never a prune command, never another repository.
- The upgrade ends with a `Cleaned up: N old DockNest images` line, also written to the status file as the additive `cleanup` field (accepted by the host updater and the API transport). From source it also prints the optional, host-wide `docker builder prune --filter until=168h`; the script does not trim the build cache itself because Docker cannot scope it to one project.

### Security

- Sign-in, code, invitation and other API rate limits now key an IPv6 client by its /64 prefix (and an IPv4-mapped address, dotted or hex, as plain IPv4). This includes the public update progress limiter. Before, rotating addresses inside one ordinary IPv6 allocation gave a fresh budget on every request. IPv4 limits are unchanged; existing counters for IPv4-mapped clients start again once after the upgrade.
- Only administrators can add or change a site's configuration files, Compose files, website files folder, staging directory or maintenance directory. Operators get HTTP 403 (`ADMIN_REQUIRED`) unless discovery reports the path for that server; saved paths keep working for backups, restores and downloads. Before, an operator could add any file on a source server (for example `/etc/shadow`) to a backup and download it decrypted.
- The remote helper never captures `/etc/shadow`, `/etc/gshadow`, `/etc/sudoers*`, SSH host keys (`/etc/ssh/*_key`), SSH key folders, `/proc`, `/sys` or `/dev`, or a folder that contains them. Paths are checked as written (a leading `//` counts as `/`) and after following symlinks. The API refuses paths starting with `//`, and staging directories inside system folders such as `/etc`, `/root` or `/usr/bin`. It deploys a maintenance page only under the staging root, the site's project folders or a web root (`/var/www`, `/srv`, `/usr/share/nginx`); an existing deployment elsewhere keeps working, with a warning, unless the folder is a symlink into a system folder.
- Restore extraction follows each archive symlink through the archive's other symlinks before extracting, so a chain of links that each stay inside (for example `d -> ../..` and `l -> d/../..`) can no longer point outside the restore directory. Absolute link targets are refused as before, and link loops are now refused too.
- Restore extraction is refused before anything is written when the archive's declared file sizes do not fit in the free space of the target filesystem (64 MiB reserve).
- A capture time reported by the source server outside the job's own run (10 minutes tolerance) is replaced by the DockNest server time. A reset or future source clock could otherwise make retention delete the newest recovery point right after it was published. The job shows a "Source server clock" warning and the manifest records `sourceClock`.
- The helper no longer follows symbolic links in the maintenance directory: the `enabled` flag refuses a link, a FIFO or any other non-regular file and is opened with `O_NOFOLLOW` and `O_NONBLOCK`, and the maintenance page is written through a unique `O_EXCL` temporary file. Before, anything that could write that directory could make the root helper change the mode of, or overwrite, a host file.
- Restoring a recovery kit revokes enrollment invitations that were still open in the snapshot.
- Since 2.1.0, every successful site backup was wrongly treated as superseded after publishing. It skipped the source staging cleanup, so the plaintext package stayed on the source server under its staging directory, and it also skipped retention, the `backup.completed` audit event and the job's warnings. Backups now complete inside the publication transaction, and cleanup and retention run again. A job taken over by another worker keeps `recovery_required`. Upgraded installs clean up the old leftovers automatically with the first successful backup of each site after the upgrade, in the site's own staging root (default `/var/lib/docknest`). The helper only lists the folders whose name is exactly a job ID and that are real directories; links are never followed. DockNest then removes a folder through the existing `cleanup` operation, which requires the `disarmed` and `watchdog.done` markers, only when its database shows that job as completed, or does not know the job at all and the folder is older than 6 hours. Folders of queued, running, recovery-required or failed jobs, `maintenance` and every other name stay. Only the count and the freed size are recorded, as the `staging.swept` audit event. The same backup also applies retention to the site's older points. Startup reconciliation after a crash no longer turns a `recovery_required` job into `completed`, so the per-server block stays until recovery is reviewed. When reconciliation completes a job that was still running, it also runs that job's source cleanup and retention.
- Host updater: an in-app upgrade of an install that runs an image the broker does not recognise as `ghcr.io/dahanitamar/docknest:<version>` (a mirror, or no tag) is now refused (`state-mismatch`, nothing changed) instead of pulling that image by its tag without verifying it. Such installs upgrade from the command line.
- Host updater: on start, the broker reads its last published `status.json` back through the `status/` directory descriptor without following links (a root-owned regular file only), so a planted link or forged file in the volume cannot turn an interrupted run into a success and lift the block.
- CI: every action in the Verify workflow (`ci.yml`), whose result the release gate trusts, is pinned to a full commit SHA like the release workflows, and no checkout keeps the job token in `.git/config` (`persist-credentials: false`).
- Dependencies: Vite 7.3.7 (development server only; fixes GHSA-9jrq-w75r-8gcw, GHSA-rq7h-c2jc-7f22 and the bundled `launch-editor` advisories). `npm audit` reports no known vulnerabilities.

## [2.4.1] - 2026-10-23

See [docs/releases/2026-10-23-v2.4.1.md](docs/releases/2026-10-23-v2.4.1.md).

### Added

- Readable Audit trail: action labels, display names for actors (System, Worker, Scheduler, Unknown user fallbacks), proportional columns, **View details** as an icon button with the raw code inside.
- "What happened?" prefill for job, storage, server and DockNest backup reports from a static catalogue of DockNest's own fixed messages (`web/report/catalogue-data.js`), or from an opt-in, redacted, editable **Include the error message** text.
- The GitHub mark on every **Open GitHub** button.
- Host updater: a rate-limited refusal names the limit (`cooldown` or `daily`) and the earliest time a new run is allowed (`limit`, `retryAt`); the limits themselves are unchanged.
- API (additive): `GET /api/state` gains `actors` (names only for accounts in the returned audit rows); a rate-limited update request returns `limit` and `retryAt`; the progress limiter's 429 returns `retryAfter`.
- `npm run test:layout` browser suite, and a shared count helper (`web/plural.js`).

### Changed

- Wide screens (1920 px and up): 40 px edge (48 px from 2560 px), content up to 2200 px at 2560 px and 3400 px at 3840 px, with the sidebar expanded or collapsed.
- Audit and Jobs size to the viewport (at least 10 rows).
- The header search box is removed; each list page has a funnel filter with the record count.
- Collapsed sidebar rail: a 44 px health pulse and a 44 px capacity ring only, no frame at rest, focus ring on keyboard focus only.
- Sidebar storage readout and rail popover name the destination; the Storage page shows four destinations per page, fitted to the screen.
- Overview metrics: a 3 x 2 grid from 1024 px; Recovery points opens on Month.

### Fixed

- The pager gap differed between full and partial pages; card pages keep a 24 px gap on every page and width, phones included.
- "1 successful backups" and other count plurals.
- The updater rate-limit message said "wait a few minutes" for the daily limit; it now names the limit and the time. The API's own 429 says how many seconds to wait.
- Truncated Audit cells.

## [2.4.0] - 2026-10-23

See [docs/releases/2026-10-23-v2.4.0.md](docs/releases/2026-10-23-v2.4.0.md).

### Added

- Problem reports across DockNest: an **Open GitHub** button in the red failure panels of job details, storage and server connection tests and DockNest backup, on the update result screen and on failed Recent updates rows opens a "Review what will be shared" dialog, then a pre-filled public GitHub issue in a new tab. Typed, allow-listed values only; the server sends nothing (docs/security.md, Problem reports).
- App error boundary: "This page stopped working" with Reload page and a report that carries only the page, area and error name.
- Update-failure reports with the section 7.1 fields, an environment section (on by default, untickable) and an optional redacted error excerpt (off by default).
- Issue forms job-failure.yml, storage-failure.yml, server-connection.yml, self-backup-failure.yml, app-error.yml and update-failure.yml.
- API (additive): storage tests return `errorClass` and server connection tests `check` and `errorClass` next to the unchanged message; the admin update status adds typed report fields; `GET /api/updates/requests/:id` returns one past request's admin status.
- `npm run test:reports` browser suite, run in CI.

### Changed

- Settings > About: the button is now labelled **Report a bug** and uses the shared review dialog.

### Removed

- The duplicate `bug_report.yml` issue form (it asked for logs); `bug-report.yml` remains.

## [2.3.1] - 2026-10-23

See [docs/releases/2026-10-23-v2.3.1.md](docs/releases/2026-10-23-v2.3.1.md).

## [2.3.0] - 2026-10-22

See [docs/releases/2026-10-22-v2.3.0.md](docs/releases/2026-10-22-v2.3.0.md).

### Changed

- Site-wide interface redesign: one type scale, layout tokens for phone to 4K, plain status labels with an icon instead of pills, frameless icon buttons, red alert panels for blocked and failed states, and shared card and table styles (web/system.css).
- README no longer carries hand-written version numbers; the badge and the latest-release link show the current version.

## [2.2.2] - 2026-10-22

See [docs/releases/2026-10-22-v2.2.2.md](docs/releases/2026-10-22-v2.2.2.md).

## [2.2.1] - 2026-10-22

See [docs/releases/2026-10-22-v2.2.1.md](docs/releases/2026-10-22-v2.2.1.md).

## [2.2.0] - 2026-10-22

See [docs/releases/2026-10-22-v2.2.0.md](docs/releases/2026-10-22-v2.2.0.md), including the upgrade notes.

Planned as 2.2.0 (the version bump belongs to the release pull request). Draft notes: [docs/releases/2026-10-22-v2.2.0.md](docs/releases/2026-10-22-v2.2.0.md). Not yet validated on a Linux Docker host.

### Added

- Update Center for administrators: an opt-in update check (answered once; with yes, the worker checks the GitHub release list daily and administrators can check on demand; nothing is sent before the answer), upgrade requests confirmed with the password and an authenticator code (`POST /api/updates/requests`), history, and an update lock that answers `423 UPDATE_IN_PROGRESS` to everything but a short list of routes while an update runs. Public `GET /api/updates/progress` returns only phase, target, state and timestamps. Metadata migration 5 (`update-center`, compatible) adds the tables.
- Report a bug (Settings > About): a pre-filled public GitHub issue built in the browser from the version and install mode only; the server sends nothing.
- `TRUST_PROXY` (optional, unset by default): the exact address or CIDR of the reverse proxy whose `X-Forwarded-For` DockNest may trust. Without it no proxy is trusted.
- Optional host updater: `sudo scripts/install-updater.sh` (also `--status`, `--ack`, `--repair`, `--uninstall`) installs a root socket service that verifies a signed release and runs `scripts/upgrade.sh`. It refuses rootless Docker, Docker Desktop and a second install. New `docknest_updater` volume, mounted read-only in the `api` container.
- `scripts/upgrade.sh` flags: `--no-prune`, `--no-verify`, `--capabilities`, and for the host updater `--no-fetch`, `--expect-commit`, `--expect-image-digest`, `--upgrade-only`, `--request-id`. The status file gains `warning`, `reason`, `schemaFrom`, `schemaTo` and `requestId`.
- `docknest-release.json` names the tag, commit, repository and pre-release flag, optional highlights from the release notes front matter, and the updater file hashes; it is signed and the release workflow verifies the signature before publishing.
- `scripts/recovery-kit.js restore --ignore-updater` for disaster recovery.

### Changed

- `scripts/upgrade.sh` requires the target tag to be on `origin/main` and, for 2.2.0 and later, verifies the signed release manifest (needs `curl` and `cosign`; `--no-verify` skips both).
- After a successful upgrade the script keeps the newest 5 upgrade backups, the newest 2 `pre-downgrade-*` and `pre-rollback-*` copies and removes only old images this installation recorded. Runs that failed or were interrupted are kept. Earlier releases never deleted these automatically. `--no-prune` disables it.
- A failed health check after only compatible migrations now restores the previous release automatically (exit 4, no data discarded) instead of exit 5, and the image built for the failed target is removed.
- One `upgrade.sh` run at a time, through `data/.upgrade.lock`.

- No public release candidates. The release workflow refuses any tag with a pre-release suffix (`vX.Y.Z-rc.N`) before it builds anything, so GitHub Releases and image tags show final releases only. A candidate is the release merge commit on `main`: the `Release validation` workflow, run from `main` with that commit as `candidate`, validates it privately (built inside the runner, nothing pushed or tagged). A final `vX.Y.Z` tag is published only when its commit has a successful `Verify` run and a successful candidate validation. The workflow no longer runs on pushed tags; re-validating an existing release such as `v2.1.0` stays available by hand. See the release order in [docs/release-validation.md](docs/release-validation.md#release-order).

### Fixed

- The deployment hold waits for a queued or running DockNest self-backup before an upgrade proceeds.
- A recovery kit taken during a deployment hold no longer restores a manager that refuses all work: export is refused while the hold is on, restore clears it, and restore refuses while the host updater reports a running update.

## [2.1.0] - 2026-10-22

Release notes: [docs/releases/2026-10-22-v2.1.md](docs/releases/2026-10-22-v2.1.md), including the upgrade notes. 2.1.0 has the same application code as the pre-release 2.1.0-rc.1 (listed below; `src/` and `web/` unchanged), which passed the real upgrade validation from 2.0.0 on a Linux Docker runner (install, upgrade as documented, worker drain, downgrade to 2.0.0 and upgrade again with `scripts/upgrade.sh`). The v2.1.0 tag itself also passed Release validation. The entries below were first listed under 2.1.0-rc.1 and apply to 2.1.0.

## [2.1.0-rc.1] - 2026-10-22

Pre-release of 2.1.0, tagged `v2.1.0-rc.1`. The GitHub release for it has been removed (the tag remains); the current release is 2.1.0. Its changes:

### Added

- Versioned metadata migrations tracked in `PRAGMA user_version`. Before migrating, DockNest writes a private snapshot to `DATA_DIR/upgrade-snapshots` and keeps the newest five. Startup is refused on a newer schema, with rollback instructions.
- `scripts/upgrade.sh`: a one-command upgrade, rollback and downgrade with a deployment hold, configuration backup, health wait, automatic return when the schema is unchanged, and JSON progress for unattended runs.
- Public `GET /api/version` endpoint (`{version, schemaVersion}`). The preferences drawer shows the running version and links to the releases page. There is no automatic update check.
- Boot recovery reports `bootRecoveryOutdated` when the helper copied onto a host differs from the running release.
- Signed container images on GitHub Container Registry (`ghcr.io/dahanitamar/docknest`) and a `docknest-release.json` manifest on each release. Release notes are bundled in the image.
- `compose.override.yaml` (ignored by git) for local Compose changes, with an example file.
- Paginated history API.
- Worker lease and graceful drain when the worker is stopped.
- Recovery verification levels.
- S3-compatible backup storage.
- `Release validation` workflow (informational): upgrades a real v2.0.0 Compose installation to a release tag, drains the worker, then downgrades and upgrades again with `scripts/upgrade.sh`, checking data, configuration and secrets. See [docs/release-validation.md](docs/release-validation.md).

### Changed

- Hardened website probe URL validation: resolve once on the source server, refuse metadata, link-local and other internal addresses, pin connections, restrict redirects and apply one total time limit per probe. Sites whose stored URL is refused keep backing up with the probe skipped and a warning.
- Backup status labels describe what was actually checked instead of a single "Verified" label.
- Status marks use the shared icon set instead of text characters.

### Fixed

- A worker killed during a job no longer blocks its replacement after restart.
- Concurrent first start of the API and worker no longer fails with "database is locked".
- Flaky SFTP test fixtures caused by an ssh2 key-generation bug.

## [2.0.0] - 2026-10-17

### Added

- Online integrity checks for large SQLite databases, per-site `sqliteIntegrityCheck`, and reuse of unchanged-database checks.
- Delivery modes per site: a temporary copy then upload, or a direct stream to backup storage.
- Live job progress, step diagnostics and clearer failure causes.

### Changed

- SSH and storage sessions tolerate about 100 seconds of silence.

See [docs/releases/2026-10-17-v2.0.md](docs/releases/2026-10-17-v2.0.md) for the full notes.

[3.0.2]: https://github.com/DahanItamar/DockNest/compare/v3.0.1...v3.0.2
[3.0.1]: https://github.com/DahanItamar/DockNest/compare/v3.0.0...v3.0.1
[3.0.0]: https://github.com/DahanItamar/DockNest/compare/v2.16.4...v3.0.0
[2.1.0]: https://github.com/DahanItamar/DockNest/compare/v2.0.0...v2.1.0
[2.1.0-rc.1]: https://github.com/DahanItamar/DockNest/compare/v2.0.0...v2.1.0-rc.1
[2.0.0]: https://github.com/DahanItamar/DockNest/releases/tag/v2.0.0
