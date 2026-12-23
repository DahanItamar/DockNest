# API tokens

An API token lets a script or another tool start a backup or a restore test, without sharing your login. Each token
works only for the apps and actions you pick, and it always expires. Nothing changes on an existing install until an
administrator makes the first token.

## Make a token

1. Open **Access** and find **API tokens**. Only administrators see it.
2. Select **Create token**. Give it a name you will recognise later, such as the script that uses it.
3. Tick the apps it may work on and the actions it may start: **Back up now**, **Run restore test**, or both.
4. Choose when it expires: 30, 90 (the default) or 365 days, or pick a date up to 365 days ahead. Tokens cannot be
   made permanent.
5. DockNest asks for the shared password and a fresh authenticator code if you have not signed in recently.
6. Copy the token. **This is the only time you will see it.** DockNest keeps only a salted fingerprint, so a lost
   token cannot be shown again: revoke it and make a new one.

The dialog also shows the command below with the app id already filled in. You can have up to 25 working tokens.
Seven days before a token expires, DockNest adds a notification so you can make a new one in time.

## Start a backup

Send the token in the `Authorization` header. The examples read it from the `DOCKNEST_TOKEN` environment variable, so
keep it there or in your tool's secret store, not in the command itself. They use a fake address and app id: use your
own DockNest address and the command the dialog shows.

```sh
curl -X POST https://docknest.example.com/api/automation/apps/5e0f3b1c-6a2d-4c8e-9f10-2b3c4d5e6f70/backup \
  -H "Authorization: Bearer $DOCKNEST_TOKEN"
```

DockNest answers `202 Accepted` with the job and the address to check it:

```json
{ "jobId": "0b7d2c1e-3f4a-4b5c-8d6e-7f8091a2b3c4", "statusUrl": "/api/automation/jobs/0b7d2c1e-3f4a-4b5c-8d6e-7f8091a2b3c4" }
```

Send no body, or exactly the JSON object `{}` with `Content-Type: application/json`. Any other body is refused with
`400`. A token cannot choose a backup, a server or any other option.

## Start a restore test

The app needs a test server first: open **Apps & Schedules**, find the app and select **Restore tests** on its row
(see [restore tests](restore-tests-guide.md)). The test restores the newest checked backup on that server, checks it and removes the copy afterwards.

```sh
curl -X POST https://docknest.example.com/api/automation/apps/5e0f3b1c-6a2d-4c8e-9f10-2b3c4d5e6f70/restore-test \
  -H "Authorization: Bearer $DOCKNEST_TOKEN"
```

The answer is `202 Accepted` with `testId`, `jobId` and `statusUrl`. Use the `statusUrl`.

## Check a run

```sh
curl https://docknest.example.com/api/automation/jobs/0b7d2c1e-3f4a-4b5c-8d6e-7f8091a2b3c4 \
  -H "Authorization: Bearer $DOCKNEST_TOKEN"
```

```json
{ "kind": "backup", "state": "completed", "stage": "completed", "startedAt": "2026-12-20T02:00:04.000Z", "finishedAt": "2026-12-20T02:03:41.000Z", "done": true, "result": "passed", "reason": null }
```

Wait until `done` is `true`, then read `result`: `passed` or `failed`. When it failed, `reason` is one fixed sentence
such as "The backup did not finish. Open DockNest to see why."; the details stay in DockNest. A token can only check
runs that it started itself. Ask every 10 seconds or less often.

A small script that backs up and waits:

```sh
#!/bin/sh
set -eu
base=https://docknest.example.com
app=5e0f3b1c-6a2d-4c8e-9f10-2b3c4d5e6f70
auth="Authorization: Bearer $DOCKNEST_TOKEN"
status=$(curl -fsS -X POST "$base/api/automation/apps/$app/backup" -H "$auth" | sed -n 's/.*"statusUrl":"\([^"]*\)".*/\1/p')
until curl -fsS "$base$status" -H "$auth" | grep -q '"done":true'; do sleep 15; done
curl -fsS "$base$status" -H "$auth" | grep -q '"result":"passed"'
```


## What a token can and cannot do

A token can only call these three addresses, for its own apps:

| Method | Address | Needs |
| --- | --- | --- |
| `POST` | `/api/automation/apps/<app id>/backup` | Back up now |
| `POST` | `/api/automation/apps/<app id>/restore-test` | Run restore test |
| `GET` | `/api/automation/jobs/<job or test id>` | a run this token started |

Every other DockNest address answers `403` to a valid token and `401` to a wrong one, and does nothing. A token
cannot read or download backups, see settings or secrets, restore over a live app, delete anything or make another
token.

DockNest accepts a token only in the `Authorization: Bearer` header. It refuses a token in the address (`?token=`), in
a cookie, or in a request that also carries a browser sign-in cookie or an `Origin` header, so a web page cannot use
it. A token also stops working at once when it is revoked, when it expires, or when the administrator who made it is
removed or loses the administrator role.

Restoring DockNest from a recovery kit (Self Backup or the emergency kit), or rolling back to an older release with
its pre-upgrade snapshot, revokes every API token. Make new tokens after a restore or a rollback.

## Answers and limits

| Status | Code | Meaning |
| --- | --- | --- |
| `202` | | Started. |
| `400` | `BAD_REQUEST` | The request had a body other than `{}`. |
| `401` | `TOKEN_INVALID` | The token is missing, wrong, expired or revoked, or was sent from a browser. |
| `403` | `TOKEN_SCOPE` | The token is not allowed this app, action or address. |
| `409` | `APP_BUSY`, `NO_TEST_SERVER`, `TEST_ACTIVE`, `NO_BACKUP`, `DEPLOYMENT_HOLD`, `LIVE_SERVER_NOT_ALLOWED`, `NOT_STARTED` | DockNest cannot start it now; the `error` text says why. |
| `423` | | DockNest is locked for an update. Try again later. |
| `429` | `RATE_LIMITED`, `TOKEN_RATE_LIMITED`, `TOO_MANY_TESTS` | Too many requests; wait for the `Retry-After` seconds. |

`APP_BUSY` with `"needsRecovery": true` means that the app is locked until a person selects **Review recovery** in
DockNest. Do not try again by script; the answer stays the same until then. Without that field, the app is only busy and
a later request can work.

Each token may send 30 requests a minute, refused ones included, and start 12 runs an hour. Restore tests also keep their usual daily limit
per app. One address may send 20 wrong tokens in 15 minutes before it is blocked for a while; a valid token from the
same address keeps working.

## Audit and revoking

The Audit Trail shows every token made, used, refused, revoked and removed, with the token's name, never the token
itself. Runs a token starts show "API token" and its name as the actor. To stop a token, select **Revoke** in its row
and confirm. Revoked and expired tokens stay in the list, greyed out, until you select **Remove**.

## Reverse proxies and logs

Tokens travel in the `Authorization` header. Do not log that header in your reverse proxy, load balancer or monitoring
tool. The default Nginx log format leaves it out, and Caddy hides it unless `log_credentials` is turned on; check any
custom log format. DockNest never accepts a token in the
address, so access logs that record addresses do not hold tokens. DockNest itself hides anything that looks like a
token (`dnt_…`) in alerts, notifications, problem reports and error text.
