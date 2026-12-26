# Alerts

DockNest can tell you when something needs you: in Telegram, by email, in WhatsApp, Discord, Slack, Microsoft Teams,
Google Chat, Mattermost, ntfy, Gotify, Pushover or Matrix, or at a webhook URL of your own. Nothing is sent until you
add an alert node on the Map and connect it to something with a line.

The design decisions, the migration from 2.8 and the security rules are in [alert-channels.md](alert-channels.md).
This page is the reference for what you see and what the API does.

## Connections and alert nodes

- A **Connection** (Administration, **Connections**) holds everything needed to reach one place: the login and the
  destination, for example a Telegram bot token and a chat ID, or a Discord webhook URL. Secrets are sealed with the
  master key, shown afterwards only as "Saved, hidden", and replaced with the pencil, never read back.
- An **alert node** on the Map is one provider plus one Connection of that provider. One Connection can serve several
  nodes. A node without a Connection shows "Needs a connection" and sends nothing.
- A **line** connects a server, an app or DockNest to a node and lists the events it sends.

A Connection in use cannot be deleted; the Connections page and the API name the nodes that use it.

| Provider | Secret | Plain | Where DockNest connects |
| --- | --- | --- | --- |
| Telegram | Bot token | Chat ID | `api.telegram.org` |
| Email | SMTP account (server, port, encryption, user name, password, from) | Recipients (up to 5), subject prefix | The SMTP server you entered |
| WhatsApp | Access token | Phone number ID, send to, template name, language | `graph.facebook.com` (Meta WhatsApp Cloud API) |
| Discord | Webhook URL | | `discord.com` and its official hosts |
| Slack | Webhook URL | | `hooks.slack.com` |
| Microsoft Teams | Workflow URL | | Teams Workflows hosts |
| Google Chat | Webhook URL | | `chat.googleapis.com` |
| Mattermost | Webhook URL | | Your server |
| ntfy | Access token (optional) | Server, topic | `ntfy.sh` or your server |
| Gotify | Application token | Server | Your server |
| Pushover | Application token, user key | | `api.pushover.net` |
| Matrix | Access token | Homeserver, room ID | Your homeserver |
| Other (webhook URL), under Advanced | Webhook URL, optional header | | Your URL, with one fixed JSON body |

Email is always encrypted (TLS, or STARTTLS that must succeed) with a valid certificate. WhatsApp sends an approved
template by default (`docknest_alert`, language `en`, under "More options"); without one, Meta delivers plain messages
only within 24 hours of a message from you to the business number. WhatsApp and Teams only tell DockNest that they took
the message, so their test says "Accepted" or "Sent to Teams", never "Delivered".

A server on your own network (a self-hosted ntfy, Gotify, Matrix, Mattermost or webhook) needs **Allow private network**
in Connections settings, and the Connection saved by an administrator while it is on. Email relays on a private
address keep working as in 2.8 when an administrator set them.

## Who can do what

Administrators always. Operators only while an administrator turns on **Operators can manage alerts** in Connections
settings (off by default; an upgrade never turns it on). With it on, operators see and change alert nodes, lines and
Connections, with the same re-verification as an administrator, but Other (webhook URL) and both settings stay with
administrators, operator Connections reach public addresses only, and a failed operator test always answers one
sentence, "DockNest could not deliver to this address.", ten seconds after the request. Turning it off applies to the
operator's next request. See [security.md](security.md), "Alerts".

Creating, replacing or deleting a Connection, and changing where it sends (a chat ID, recipients, a number, a topic, a
server or URL), needs a recent re-verification. Changing a server or URL needs its saved secrets typed again, so a
saved token can never be pointed at a new server by editing the server alone.

## Events

| Event | When it fires | Repeats |
| --- | --- | --- |
| `backup.failed` | A backup of an app ended failed or needing recovery, a scheduled backup did not start on time (titled "Backup missed", see below), or its schedule was paused (titled "Backups paused") | Same app: at most once per 10 minutes; a missed run once per miss |
| `backup.succeeded` | A backup finished | Same app: at most once per 10 minutes |
| `move.finished` | An app move completed, was rolled back, or failed; also a cancelled or switched back move that left a copy behind. The text says what was left and whether the app does not run | Once per move state |
| `move.needs_you` | A move waits for the DNS change, for your OK to switch, or for your decision | Once per move state |
| `server.unreachable` | A server's SSH port did not answer twice in a row (checked every 5 minutes) | Same server: at most once per 6 hours |
| `server.disk_low` | A server has less than 5 GB free, or more than 90 percent used when its size is known | Same server: at most once per 24 hours |
| `update.available` | The update check found a newer release (only if update checks are on) | Once per release |
| `storage.protection_lost` | A storage destination that was proven protected from deletes is no longer (Object Lock off or ended, append-only lost) or can no longer be proven. DockNest lines only, not ticked by default. See [delete protection](storage-backends.md#delete-protection) | Once per change |
| `restore_test.failed`, `restore_test.couldnt_run`, `restore_test.recovered`, `restore_test.needs_you` | Restore tests, see [restore-tests.md](restore-tests.md) | Once per test |
| `backup.copy_failed` | The first failed attempt of a backup copy (DockNest keeps retrying for 7 days) | Once per copy |
| `backup.copy_recovered` | A copy that failed earlier was saved | Once per copy |
| `backup.copy_gave_up` | A copy still failed after 7 days of retries (it can be retried in DockNest) | Once per copy |
| `backup.damaged` | The storage check found a backup or copy of an app damaged or missing, see [storage-check.md](storage-check.md) | Once per check and app, again only when the result changes; damage that breaks incremental backups built on it is a separate alert |
| `storage.check_couldnt_run` | The storage check could not reach a storage destination; nothing was changed | Once per check and destination |
| `storage.limit_unmet` | A storage destination's space limit cannot be met safely, the storage could not be reached or refused a delete, or a backup there does not match its copy | Once per change of reason |
| `maintenance.needs_you` | The time limit of an app's maintenance passed, but DockNest could not open the app: it is unhealthy, its server or its public address did not answer, DockNest could not find out whether maintenance is on, or another reason. The page stays up and DockNest tries again | Once per maintenance period and time limit |
| `maintenance.recovered` | A later try opened that app | Once |
| `certificate.expiring` | An app's TLS certificate expires within the warning days (14 by default), or has expired | Once per certificate, expiry date and stage (expires soon, then expired) |
| `certificate.renewal_failed` | certbot's newest renewal run for an app's certificate failed | Once per failed certbot run; a later failed run alerts again |
| `edit.rolled_back` | DockNest automatically rolled back a change that did not come up, or that it could not confirm because it restarted or lost contact with the server (titled "Change undone") | Once per change |
| `edit.needs_you` | DockNest could not finish a change by itself: the rollback failed, the maintenance page could not be turned off, or DockNest could not check whether the change was written (titled "Change needs you"). The text says whether the change was made, undone, not made or could not be checked, and what to do | Once each time a change needs you; if **Try again** fails, it alerts again. After **Restore backup** DockNest retries the clean-up by itself and alerts once |
| `self_heal.restarted` | Self-heal restarted an unhealthy container, or tried to and Docker could not restart it; only the first restart with a known result in the window (titled "Container restarted") | Once per container per window |
| `self_heal.gave_up` | A container reached its restart limit, so self-heal stopped restarting it for now, or a watched container was recreated or removed (titled "Self-heal stopped") | Once per container per window |
| `config.changed` | An app's Compose, env or configuration files (or a key in them) differ from known-good, seen at a readiness check, discovery or backup. See [keys-safe.md](keys-safe.md) | Once per new set of fingerprints |

New lines start with the failures: an app with backup failed and restore test failed; a server with those plus
unreachable and low disk; DockNest with those plus update available.

A `docknest` line covers the whole installation, a `server` line that server and the apps on it, a `site` line only
that app. There is one line per source and node. A message goes to a Connection at most once per event, however many
nodes and lines lead to it.

Existing lines do not get `maintenance.needs_you` and `maintenance.recovered` by themselves: tick **Maintenance did not
end** and **Maintenance ended** on a line in the Map's alert panel. Administrators always see both in Notifications.

## Missed scheduled backups

Since 3.0.0 a scheduled backup that did not start on time raises the app's `backup.failed` alert, titled "Backup missed",
so every line that already reports failed backups reports it too. Nothing to set up.

- **When.** The scheduler checks each run when it falls due, in its normal tick (no extra timer). A run counts as missed
  when it could not start within its grace: the schedule's own interval, at least 15 minutes and at most one hour. Typical
  causes: DockNest or its worker was stopped or its host was down at the time, or the app stayed busy past the grace
  (for example a backup that never finished, or a long move or change).
- **Once per miss.** One alert, at the time the run was due. Further missed runs do not alert again until a backup of the
  app completes; then the next miss is a new one. A backup that fails does not clear a miss (it has its own alert).
- **The run still happens.** A missed run is never skipped: it starts as soon as the worker is running and the app is free,
  exactly as before.
- **While DockNest is down.** DockNest cannot send anything while it is not running. The alert goes out when it is back.
  For an alert during an outage of the DockNest host itself, watch it from outside (for example an uptime monitor).
- While an update holds the scheduler nothing is checked; a run still due after it is checked like any other. A disabled
  schedule or an archived app is never checked.
- An app that needs recovery already has its own alert and waits for you, so it is not reported as missed as well.
- Upgrades: an installation upgraded from 2.16 starts checking from the moment it runs 3.0.0. A run that is already
  overdue at that moment (for example behind a backup that never finished) alerts once; older runs are not replayed.

## Paused schedules

When DockNest cannot work out an app's next run, it pauses that app's scheduled backups instead of starting one on
every tick, and raises the app's `backup.failed` alert once per pause, titled "Backups paused". This happens when the schedule uses
a time zone the server does not know (for example a zone saved by an old version, or one removed by a system update),
or when the saved schedule cannot be read. The app card shows Time zone unknown with a Choose a time zone button, and
the calendar names the app as not planned. Choose a time zone or save the schedule again to plan the next run. Backup
now still works while a schedule is paused. A schedule saved without any time zone, by an install from before time zones
were required, is not paused: it runs in UTC, as it always did.

## Certificates

DockNest warns before an app's TLS certificate runs out, without any new check or schedule. It only reads certificate
facts while it already works on the server or app:

- **What visitors see.** When a backup or a readiness check probes the app's HTTPS health or public URL, the helper
  notes the expiry date of the certificate it just verified (any certificate authority, wildcards included). A
  certificate refused because it has expired is noted as expired.
- **certbot.** When DockNest tests the server connection, discovers apps, checks readiness or takes a backup, the helper
  also reads the public certificate files in `/etc/letsencrypt/live` (never a key) and the outcome of certbot's latest
  renewal runs from its newest logs in `/var/log/letsencrypt`. Only dates, DNS names, serial numbers and certificate names
  leave the server, never file contents or log text.

A certbot certificate counts for every app on that server whose domains it covers (a wildcard covers one label:
`*.example.com` covers `shop.example.com`, not `example.com`). A certificate shared by several apps is one alert per
channel. When a probe and a certbot file disagree, what visitors see wins, unless the file is newer (a renewal the web
server has not loaded yet). An app without TLS has no certificate facts and never alerts. An expired certbot
certificate that nothing renews (no file in `/etc/letsencrypt/renewal`) is left-over, not served, and is ignored.

**Forgetting a certificate.** When a backup or readiness check of an app sees no certificate for it at all (no HTTPS
probe answer and no certbot certificate covering its domains), DockNest keeps the stored facts, and what they already
alerted, for 7 days, so an app that was down for a day does not alert twice. After 7 days without any certificate it
forgets them: the app is treated as having no TLS.

The stored facts are judged again on each pass of the alert worker, so a certificate that reaches the warning days
between backups still alerts. A renewal (a new expiry date) clears a renewal failure and can alert again later. Each
failed certbot run is told once, so a second failure of the same certificate alerts again.

**Warning days.** Administration, Connections, **Connections settings**, **Certificate warning**: 1 to 90 days, 14 by
default. Saving asks for the same fresh sign-in check as the other settings (`PUT /api/connections/settings` with
`{ "certificateDays": 30 }`). A longer warning is applied to the stored facts at once.

Existing lines do not get the new events: tick **Certificate expiring** and **Certificate renewal failed** on a line in
the Map's alert panel.

## Messages

One template for every provider: a title ("Backup failed"), the app and server names you typed, the time with its
zone, one plain reason from a fixed list ("The backup did not finish. Open DockNest to see why.") and a link that opens
the job in DockNest after sign-in (`/?job=<id>`, only when `APP_ORIGIN` is not a loopback address). Each provider
formats it in its own way; mentions are always off and markup in names is neutral. No addresses, paths, logs or error
text are ever sent, and bidi control characters are removed from names.

## Delivery

The worker detects events by reading existing tables and keeps one outbox per Connection. A send is retried after 1
and 5 minutes (3 tries); a rejected login or a gone webhook fails at once; a provider that asks to slow down is waited
for (up to 15 minutes, no try used). At most 20 messages per Connection per 10 minutes, at most 50 waiting (more fold
into "N more alerts"), and nothing older than 24 hours is sent. A failed real send shows a warning on the Connections
page and on the node. No alert is sent about a failed alert.

## If an alert does not arrive

- [ ] In **Administration > Connections**, check that the login and destination are saved. Look for a
  [delivery warning](#delivery) on the Connection or its node.
- [ ] On the Map, check that the [alert node](#connections-and-alert-nodes) uses that Connection and has a line
  from DockNest, the server or the app you want to hear about.
- [ ] Open that line and check that the [event](#events) is selected.
- [ ] For a webhook or self-hosted service, check whether the [outbound rules](alert-channels.md#outbound-safety)
  block the destination, especially if it has a private address.
- [ ] For a [missed scheduled backup](#missed-scheduled-backups), check the grace period and whether DockNest
  already reported a miss. For [certificates](#certificates), check which certificates qualify and which
  certificate events you selected on the line.

## API

Every route needs a signed-in administrator, or an operator while "Operators can manage alerts" is on (otherwise 403
`ALERTS_ADMIN_REQUIRED`), and the usual CSRF header. Errors are one plain sentence; a `field` names the field it is
about. Views never carry a secret, only `<key>Set` flags.

| Method and path | Purpose |
| --- | --- |
| `GET /api/connections` | `{ connections, settings: { allowPrivateNetwork, operatorsManage }, legacyChanged, limits, role }` |
| `GET /api/connections/providers` | `{ providers: [{ id, label, icon, group, fields, destination, host, testNote?, adminOnly? }] }` |
| `POST /api/connections` | `{ provider, name, values }`. Re-verification. Other: administrators only |
| `PATCH /api/connections/:id` | `{ name?, values? }`. Secrets left out keep their value. Re-verification when a secret, server or destination changes |
| `DELETE /api/connections/:id` | Re-verification. 409 `CONNECTION_IN_USE` with `nodes` while a node uses it |
| `POST /api/connections/:id/test` | Sends the test message through a saved Connection and records the result |
| `POST /api/connections/test` | `{ provider, values, connectionId? }`: sends the test message with unsaved values, stores nothing |
| `PUT /api/connections/settings` | `{ allowPrivateNetwork?, operatorsManage? }`. Administrators only, re-verification, audited |
| `GET /api/alerts` | The Map summary: `{ nodes, rules, connections, providers, events, sourceKinds, diskLow, limits, settings, role }` |
| `GET, POST /api/alerts/nodes`; `PATCH, DELETE /api/alerts/nodes/:id` | `{ name, provider, connectionId }`. A new provider clears the Connection |
| `POST /api/alerts/nodes/:id/test` | Sends the test message through the node's Connection |
| `GET, POST /api/alerts/rules`; `PATCH, DELETE /api/alerts/rules/:id` | `{ nodeId, sourceKind, sourceId \| null, events, enabled? }` (`channelId` is still accepted for one release) |

A Connection view is `{ id, provider, name, values, secretReadable, usedBy, lastTest, lastTestAt, testError, lastSend,
lastSendAt, sendError, editable }`. A node view is `{ id, provider, name, connectionId, connectionName,
needsConnection, prefill, lastSend, lastSendAt, sendError }`; `prefill` is a 2.8 destination (chat ID or recipients)
kept for a node that had no credential. Tests are limited to 10 per 10 minutes per user. A successful test answers
`{ ok, delivered, note? }`.

The 2.8 routes `/api/alerts/credentials` and `/api/alerts/channels` are gone; the Map and the Connections page use the
routes above. Limits: 60 Connections, 40 nodes, 200 lines.

## Screens

- **Administration, Connections**: one table (Name, Provider, Used by, Last test, Actions: edit, send test, delete),
  labelled rows on phones, an empty state, a warning when a real send failed, and the two settings switches
  (administrators only). **New connection** opens a dialog (a bottom sheet on phones): Provider first (searchable;
  Other under Advanced), then Name and the provider's fields, "More options", Send test and Save.
- **Map**: an alert node panel with Name, Provider, Connection (that provider's Connections and "New connection") and
  Send test, and a "Sends when" tab with one block per connected source. Delete a node with the Delete key or the icon
  on its corner: a node with sources asks first, one without goes at once with Undo. On phones the Alerts section lists
  each node with its sources.

## Data

Migration 10 (`alert-connections`, compatible) adds `connections`, `alert_nodes`, `alert_lines` and `alert_outbox` and
copies the 2.8 alerts into them without opening any sealed value. The 2.8 tables stay as they were, so going back to
2.9 keeps the alerts as they were at upgrade time. See [upgrading.md](upgrading.md).

Migration 13 (`site-certificates`, compatible) adds `site_certificates`: the latest certificate facts per app (source,
certificate name, serial, expiry, certbot renewal outcome) and which certificate alert each one already gave. Older
versions ignore it.
