# Backup calendar

The Calendar tab on the Jobs page shows a month at a time, one cell per day. It answers two questions: how did the
backups go, and what is planned next.

## Reading a day

- **Past days** take the colour of the worst result of that day: red when at least one backup failed, amber when one
  needs review, green when everything succeeded. Each cell also carries an icon and a short word (`4 OK`, `1 failed`,
  `1 review`), so colour is never the only signal. On a phone the cell shows the icon and the day number; the full text
  is available to screen readers.
- **Days to come** have a dashed outline and a clock icon with the number of planned runs.
- **Today** is marked with a filled day number. It shows the results so far, or what is still planned.
- Weeks start on Sunday. Days are counted in the time zone of your browser.

Select a day to list its backups and restore tests, oldest first, with the app, the server, the size and duration or the
reason it failed. Select a finished item to open its job details. Planned items are not clickable because no job exists yet.

## What is counted

- Backup jobs by the time they finished, and automatic or manual restore tests by the time they finished. A cancelled
  restore test is left out, and a test that could not run counts as needing review.
- Restores of a backup are not part of the calendar. Follow them under Jobs.
- Planned backups come from each app's schedule and planned restore tests from each app's restore test cadence.
  Apps with their schedule switched off are not planned. Apps that were removed from active apps keep their history
  but have nothing planned.
- A planned time is a promise from the schedule, not a guarantee. A run can start later when a server is busy.
- An app whose schedule uses a time zone this server does not know, or whose schedule cannot be read, is not planned.
  The calendar names it in a note above the legend. DockNest pauses its backups until you choose a time zone or save
  the schedule again.

## Limits

The calendar asks for at most 42 days at a time, which covers any month view. Each day lists a limited number of planned
runs per app, the same whichever month you look at. A day that has more shows a + after its count, and a note says
that some planned runs are not shown. The calendar only reads data: it does not change schedules or start anything.

## For administrators

`GET /api/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=Area/City` returns the count per day, and
`GET /api/calendar/day?date=YYYY-MM-DD&tz=Area/City` lists one day. Both are available to every signed-in role, need no
migration and are safe to call on any release that has the page. A bad date, a range over 42 days or an unknown time zone
returns 400.
