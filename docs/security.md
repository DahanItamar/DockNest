# Authentication and access

The system uses one shared system password plus a separate authenticator identity for each authorized person. Login asks for the shared password and a six-digit TOTP code together, or an unused personal recovery code. The second factor identifies the person's account and role. Knowing the shared password alone does not grant access.

## Enrollment and account lifetime

On first start, the first administrator is created in the browser with the setup token from `data/setup.token`, a name, an email and the system password, and becomes active after confirming an authenticator code. The token is also needed to resume an unfinished enrollment, so the shared password alone cannot expose a pending administrator authenticator. `scripts\set-admin-password.ps1` is only for a local Windows run without Docker: it sets the system password and, when the administrator is not yet enrolled, opens a temporary local QR and recovery page. Sign-in then asks for Password and 2FA code. Administrators create named operator invitations in Access management. An invitation expires after 15 minutes and can be used once. Its enrollment URL places the opaque token in a browser fragment; the browser submits it only to the enrollment endpoints.

The invited person opens the link, enters the shared password, scans the locally generated authenticator QR, and confirms a code. Password verification produces a short-lived enrollment proof required for confirmation. An account awaiting enrollment cannot log in. Save the resulting personal recovery codes privately; each works once. The administrator distributes the invitation and shared password through their chosen private channels: this application does not send email invitations automatically.

The 15-minute expiry applies to enrollment, not to the account or authenticator. An enrolled account remains authorized until revoked. Regenerating an invitation invalidates the earlier link. Resetting an active operator’s authenticator requires confirming their name and signs them out; they must complete the new invitation before logging in again. Administrators cannot revoke or reset administrator accounts through these operator controls. Treat QR images, authenticator secrets, invitation links, and recovery codes as credentials; do not publish them.

## Permissions and revocation

Administrators manage invitations, revoke access, and rotate the system password. Operators cannot use those administrator routes. Removing a person immediately disables their account and invalidates their sessions. Neither the shared password nor their previous authenticator/recovery codes can reactivate a disabled account.

Sensitive administration requires password plus that administrator's personal factor verified within the previous five minutes. The server returns REAUTH_REQUIRED when another verification is needed. Rotating the shared password signs everyone out and invalidates pending login/enrollment challenges and invitations. Tell authorized people the replacement password privately.

### Roles and app host paths

Some app settings name folders and files on the source server that the helper reads or writes as root. Only administrators can add or change them. An operator who saves an app with a new or changed path gets HTTP 403 (`ADMIN_REQUIRED`) and the message "Only an administrator can change the ... of an app". Operators can still edit every other field, remove paths, and run backups, restores and downloads that use paths an administrator saved.

| App setting | Administrator | Operator |
| --- | --- | --- |
| Configuration (environment) files | Any path except protected system paths | Saved paths, or paths discovery reports for that server |
| Compose project files | Any path except protected system paths | Saved paths, or paths discovery reports for that server |
| Static website files folder | A folder discovery reports | Saved folder, or a folder discovery reports |
| Staging directory | Outside system folders (`/etc`, `/root`, `/usr/bin` and the others the helper refuses) | Saved value or the default `/var/lib/docknest` only |
| Maintenance directory | Under the staging root, a project folder or a web root | Saved value or the default under the staging root only |
| Name, containers, services, schedule, probe URLs, domains | Yes | Yes |

Moving an app to another server checks all of its paths again. When discovery cannot reach the server, a path counts as not discovered.

The helper also checks paths, for every role. It never captures `/etc/shadow`, `/etc/gshadow`, `/etc/sudoers*`, the SSH host keys (`/etc/ssh/*_key`), `/root/.ssh`, any `.ssh` folder, `/proc`, `/sys` or `/dev`, nor a folder that contains one of them (such as `/etc/ssh` or `/`). `.gnupg` folders count like `.ssh` folders (2.12.1). Inside a bind mount that is copied, every entry named `.ssh` or `.gnupg` is left out of the archive, at any depth (2.12.1). The same holds for the folder of a static website (after 3.0.12). The job result and the readiness check name each one. Restores and moves clear setuid and setgid bits and file capabilities on every restored file, with no opt-out (2.12.1). Each path is checked as written, with a leading `//` read as `/`, and again after following symlinks, so a link such as `/opt/x -> /etc` does not get around the list. The API also refuses paths that start with `//`. It deploys a maintenance page only under the app's staging root, its Compose project folders, its website folder, `/var/lib/docknest`, `/var/www`, `/srv` or `/usr/share/nginx`, and never inside system folders such as `/etc`, `/root` or `/usr/bin`. A maintenance directory outside these places that is already deployed (it already holds `maintenance.html`) or already integrated (it holds `ready`) keeps working. The helper reports a warning, and the API logs it as `Remote helper warning:`. The exception is a maintenance folder that is a symlink into a system folder (for example `/var/www/x -> /etc/cron.d`). The helper refuses to deploy into it or to enable maintenance there, but it still lets the app leave maintenance. To clear the warning, move the folder under `/var/www/<domain>` or the staging root and update the app.

Upgrading: an app that already lists a protected path stops backing up with "Protected system path refused" until an administrator removes that path. An app whose staging directory is inside a system folder keeps backing up, but it can be saved again only after its staging directory is moved, for example to `/var/lib/docknest`. No other saved app changes behaviour.

The restore check of Check readiness ([restore check](restore-check.md)) reads cron files, systemd timer and service units, Compose files and nginx site files on the source server. Only paths, line numbers, schedules and the app folder, container or project that matched leave the server; the command, the line text and every value stay there and are never logged. Reads are bounded, never follow a link out of the folder being scanned and skip the protected paths above. Ignore and Note answers are audited with the finding key and the answer only.

## API tokens

Administrators can make API tokens for scripts (see [API tokens](api-tokens.md)). Making one needs the recent verification above. A token is `dnt_`, a 16-character id and a 43-character random secret. DockNest stores only a random salt and an HMAC-SHA256 of the secret, keyed by a value derived from the master key, and compares in constant time; the token is shown once with `Cache-Control: no-store`.

Deny by default: a token is accepted only in the `Authorization: Bearer` header, and only on `POST /api/automation/apps/:id/backup`, `POST /api/automation/apps/:id/restore-test` and `GET /api/automation/jobs/:id`. Every other address answers 403 to a valid token and 401 to a wrong one before any other handler runs. A request that carries a token together with a sign-in cookie or an `Origin` header is refused, so a web page cannot use one. Each token is limited to its own apps and actions, expires after 1 to 365 days, and stops at once when it is revoked or when the administrator who made it is disabled or loses the role. Wrong tokens are limited per client address, and each token has its own request and start limits; refused and malformed requests count against them too. Audit rows for refused requests are capped: wrong-secret guesses use a separate budget, so guessing at a known token id cannot hide that token's own refusals. Run status answers carry fixed sentences only, never job errors, host names or image names.

The secret fingerprint depends on the master key, and a recovery kit carries the master key. So restoring a recovery kit (Self Backup or emergency kit) revokes every API token in the restored database, every pre-upgrade snapshot is stored with its API tokens revoked, and the downgrade step of `scripts/upgrade.sh` revokes them in the restored snapshot and in the copy it keeps aside. After a restore or a rollback, make new tokens. The audit trail records the token name and id, never the secret, and DockNest hides `dnt_` values in alerts, notifications, problem reports and stored errors. Do not log the `Authorization` header in a reverse proxy.

## Session expiry

The server rejects sessions after 30 minutes without reported user interaction and after eight hours from login, even with continued activity. Dashboard polling and ordinary reads do not renew the idle timer. The UI reports trusted keyboard/pointer interaction through the protected activity endpoint; that endpoint cannot revive an expired session.

These limits are checked on the server, independently of browser countdowns. A client possessing a session can submit activity reports, so the idle timer is not proof a human remains present. Logout invalidates the session immediately. HTTPS deployments use Secure, HttpOnly, SameSite=Strict cookies and CSRF/origin checks.

Server-side idle and absolute expiry follow the principles in [OWASP's Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html#automatic-session-expiration). The configured 30-minute/eight-hour limits are this project's choices.

## Secret handling and migration

Password hashes use the project's password-hashing routine. Authenticator and SSH secrets remain encrypted using the external master key; invitation/session/challenge tokens are stored as hashes. TOTP replay counters and one-use recovery hashes prevent successful factor replay. Ambiguous factor matches fail closed rather than selecting an arbitrary identity.

Existing installations migrate the earliest account to administrator and preserve its password as the shared system password. Keep a protected state/key backup before upgrades. Shared passwords have operational tradeoffs: rotate when membership changes, retain personal-factor separation, and review the per-person audit trail.

Run `npm run check` for regression checks. Verify HTTPS, browser interaction/idle logout, authenticators, and revoke behavior on the actual deployment before granting access.

New shared passwords must be 12 to 128 characters, set at first-admin setup, when the password is changed and by the reset script. Sign-in accepts whatever is already stored, including the 4 to 16 character passwords older releases allowed, so nobody is locked out by the policy; the password changes to the new rule the next time its owner changes it. Password-only login never grants a session. Every private API route requires an enabled, enrolled account and a valid session; API data responses are never cached. Login/enrollment screens and static frontend assets remain public. Short passwords reduce resistance to guessing; mandatory personal MFA, rate limits, replay checks, and session revocation remain enforced.

## Health and maintenance probe URLs (SSRF)

Each app stores an application health URL and a public maintenance URL. The remote helper fetches them as root on the source server during readiness checks, maintenance activation and release, watchdog and boot recovery, and post-backup verification. Operators, not only administrators, can create and edit apps. Without limits, a probe URL could make the source server request cloud metadata (`169.254.169.254`, `fd00:ec2::254`), link-local or private services, either directly or through an HTTP redirect.

The helper makes the authoritative decision, because names resolve on the source server:

- It resolves the host once per request and connects only to the validated addresses, with no second DNS lookup. A domain cannot pass the check and then rebind to another address. TLS still verifies the original hostname.
- Every resolved address must pass. Link-local, cloud metadata, multicast, unspecified, reserved and `0.0.0.0/8` addresses are always refused.
- Loopback (`127.0.0.0/8`, `::1`) and public addresses are allowed. This covers published container ports such as `http://127.0.0.1:8080/`, an app domain mapped to `127.0.0.1` in `/etc/hosts`, and a domain that resolves to the server's own public IP.
- Private, CGNAT and ULA addresses are allowed only when the URL host is one of the app's configured domains and the address belongs to the source server itself (the helper checks this by binding to it). Private IP literals, such as a container's bridge IP, are refused. Use the published loopback port or the app domain instead.
- Redirects are followed for at most five hops, and each hop is validated and pinned again. A redirect is followed only when all of these hold:
  - It goes to the same host or to another configured app domain.
  - It keeps the scheme, or upgrades HTTP to HTTPS.
  - It keeps the port, or moves to the default port, either on an upgrade or for a configured domain.

  Any other redirect is not followed, and the probe fails because the redirect status is not the expected result. A redirect target the address policy refuses, or one with login details or a non-HTTP scheme, also fails the probe. It is never treated as a skipped probe. Only a refused stored URL is skipped.
- Each probe has one total time limit: 5 s for health and 10 s for public probes. The limit covers every connection attempt, every redirect and the body read, so a server that sends data slowly cannot extend it. A probe that runs out of time counts as failed. Responses are still read only up to 256 KB. The origin-probe mode still connects only to `127.0.0.1` with the original Host header and TLS name.

The API checks these URLs earlier as well. Health URLs, maintenance URLs and the default public URL built from the first domain are refused when they contain an IP literal in a metadata, link-local, private, CGNAT, ULA, multicast, unspecified or reserved range. HTTP(S) is still required, and login details in the URL are still rejected. The API cannot resolve names the way the source server does, so the helper check remains authoritative.

A probe URL the policy refuses never stops a backup, and its target is never contacted. Before anything changes on the host, a capture resolves each probe URL it will use. This sends DNS queries only, no HTTP request. Refused probes are turned off for the whole job: the maintenance enable and release probes, the restart health check, the recovery watchdog and boot recovery (which read the same journaled settings), and post-backup verification. Health then relies on container state and Docker health checks, the same as for an app without a health URL. The skip is recorded:

- as `probePolicyFallback` in the backup manifest and in `recovery.json`;
- as a "Probe URL policy" warning in the job details, with the fix;
- as the refused field in the `backup.enqueue` audit event, once per job.

If DNS changes during a job and a URL is refused at fetch time, recovery uses the same container-only fallback, so the app is not held in maintenance. Readiness still lists a failing "Probe URL policy" check until the app is edited. One exception: enabling maintenance manually with a refused public URL is an interactive action and is still refused, with `Probe URL policy: <reason>. Update the app's public maintenance URL before enabling maintenance.`. Releasing maintenance always skips refused probes, so an app can always leave maintenance.

Decision: probe URLs stay editable by operators. Operators can already run backups, restores and maintenance changes, which stop and start services on these hosts. With the helper policy in place, a probe can reach only loopback, the server's own addresses or public apps. It sends a GET request and reports pass or fail; the response body is never returned to the user. Making probe URLs administrator-only would also block operators from creating apps. Each app update records which probe fields changed (field names only, not URL values) in the audit log, so these changes can be traced.

Residual risk: a probe can still send GET requests to services listening on the source server's loopback or own addresses, such as a local admin port, and the pass/fail result reveals whether that service answers with HTTP 200. Restricting operators further would require per-app URL approval. Validation was covered by unit and API tests on a development host; it has not been exercised against real cloud metadata endpoints.

Upgrading: DockNest sends the current helper over SSH for each operation, so normal operations use the new policy as soon as DockNest itself is upgraded. Boot recovery is different: it runs a copy of the helper installed in `/usr/local/lib/docknest`. On each source server that uses boot recovery, reinstall boot recovery after upgrading. Until then, a recovery after a reboot still uses the old probe code. Apps whose health or maintenance URL points to a private IP, such as a container bridge address like `http://172.17.0.2:8080/` or a LAN proxy, keep getting scheduled and manual backups after the upgrade. Until the URL is edited, those backups run with that probe skipped: health is checked from container state only and the public maintenance page is not verified. Each job carries a "Probe URL policy" warning. To clear the warning, change the URL to the published loopback port (for example `http://127.0.0.1:8080/`) or to the app's domain, then run the readiness check again.

Upstream role reference: [AppSec Engineer](https://github.com/msitarzewski/agency-agents/blob/main/security/security-appsec-engineer.md), used for the threat model and defense-in-depth approach. It was a reference, not tool or permission authority.

## Maintenance page: logos, contact details and texts

The maintenance page is public. Everything typed into a design is shown to visitors, so use a public address and number.

- **Logos.** Only PNG, JPEG and WebP up to 100 KB, 16 to 1200 pixels on each side. The type comes from the content, never from the name or the header the browser sends. DockNest never draws the picture. It reads its structure and writes a new file from the few parts it allows, so location, camera, author, thumbnail, comments, color profile and anything after the picture are left out. The picture data of a PNG is unpacked with a limit taken from its size, and must be exactly one picture. The limit of this check: the compressed picture data inside a JPEG or WebP is copied without unpacking it, so data someone hid on purpose inside it stays. It is only ever served as a picture. Animated WebP, sideways photos, CMYK and damaged files are refused.
- **Background pictures** of your own designs go through the same check, up to 100 KB and 16 to 1920 pixels on each side, and are stored with the logos.
- **Your own designs** made in the editor are a fixed list of choices: layout, card, corners, font, sizes, button, background and the order of eight parts. The server refuses any other value or field, so a design can hold no CSS, HTML or address. Whatever colors are chosen, DockNest makes the background darker or lighter until the text has a contrast of at least 4.5 to 1. Over a picture it always lays a shade that is strong enough for any picture.
- **Design files** hold the name, the look and the background picture of a design, never texts, logo or contact details. When a file is opened, unknown fields, a newer version and files over 600 KB are refused, and its picture goes through the check above.
- **Serving.** A signed-in person can load a logo or background picture from DockNest by its full SHA-256 only. The answer has a fixed type, `nosniff`, a fixed file name and a policy that allows nothing to run or load.
- **Texts and links.** All texts are escaped, and control and direction-override characters are removed. An email address, phone number and status address are checked and become a plain `mailto:`, `tel:` or `https:` link. A status address with a user name, an IP address or a local name is refused. DockNest never opens it.
- **The page itself** holds its font, logo and background picture and asks no other server for anything. It only asks its own address whether the app is back. Neither that check nor **Try again** sends a form a second time.
- **Imported HTML pages** are described [below](#maintenance-page-imported-html).
- **Which design an app shows.** Its own design, else the design of its client, else the shared one. When an app belongs to several clients whose designs are not exactly equal, or one of them has none, visitors see the shared design, never the brand of one client. A design that cannot be read is treated as missing.
- **Records.** The audit log names the fields that changed, never their values. Logos and pictures no design uses are removed after 24 hours, at the next change. All of them together are at most 5 MB, so self backups stay small.

## Maintenance page: imported HTML

Only administrators can import an HTML page or replace one. Operators can use, rename and delete it. Two layers protect visitors, because neither is enough alone.

- **The page is rebuilt, not repaired.** The administrator's browser reads the file with its own HTML reader, which runs no script and loads nothing, and sends DockNest a plain list of elements. The server does not trust that list. It writes a new page that holds only elements, settings, style properties and values from fixed lists. Scripts, script on elements, redirects, forms, fields, embedded pages, SVG and comments are not on them, and neither are `url()`, `@import` or outside addresses in styles. Links may only be `http`, `https`, `mailto` and `tel`.
- **A policy inside the page** (Content-Security-Policy) allows only DockNest's own script, by its hash, only embedded pictures, and requests only to its own site. It blocks forms and everything from other servers.
- **Pictures** must be embedded PNG, JPEG or WebP, at most 10. They go through the same check as background pictures; others are removed.
- **DockNest's own parts.** The check that the app is back and the notice "Powered by DockNest" are added by DockNest. The imported page is kept in its own area and cannot cover or hide the notice.
- **Storage and preview.** Only the cleaned page is stored, never the original, and it is cleaned again each time it is read. If the stored page was changed or damaged, visitors get the design it started from. The preview runs no script and has no DockNest session. The answer lists what was removed by kind and number, without quoting it. The audit log holds the size, the SHA-256 and these numbers, never the page.
- **Limits.** 600 KB and 20,000 `<` characters for the file, checked before its HTML is read; 240 KB, 2,000 elements and 30 levels after cleaning. The finished page is measured at import with room for the largest logo and the longest texts, so a page that was accepted can always be published.

What this does not do:

- **It cannot judge the words.** An imported page can still mislead visitors with its text, its look or a link they click. Import only pages you trust.
- **The policy is only inside the page.** DockNest does not set it as a header in your proxy. It does not stop a redirect or a clicked link; for redirects the cleaning is the only protection.
- **Reading a file has no time limit,** because a browser cannot interrupt it. A file made to be slow can hold up the administrator's own browser tab for a few seconds; the limit on `<` characters stops longer ones. It does not hold up DockNest.
- **Contrast is not corrected** as it is for designs made in the editor.
- The protection is tested in Chrome only, not in Firefox or Safari.

## Update checks (outbound requests)

DockNest makes no outbound request to check for updates until an administrator answers yes to "Check GitHub daily for new versions?" The answer can be changed in the Update Center. With checks off, DockNest contacts nothing for updates.

With checks on, the API asks GitHub once a day (and when an administrator selects **Check now**) for the public list of DockNest releases. The only destinations are:

- `api.github.com`, the release list;
- `github.com`, the release's `docknest-release.json`, followed by at most one redirect to exactly `release-assets.githubusercontent.com` or `objects.githubusercontent.com` (HTTPS on port 443 only).

What GitHub can see: the server's IP address, as for any web request, and the DockNest version in the `User-Agent` header. Nothing about servers, apps, users, backups or storage is sent. Responses are size-capped and treated as untrusted display data; the host updater verifies every release independently before anything is installed.

<a id="problem-reports-report-a-bug"></a>

## Problem reports

DockNest never sends a problem report itself. Every **Open GitHub** button (and **Report a bug** in Settings > About) first opens "Review what will be shared", which lists the exact issue title and every value that will be filled in. **Open GitHub** then opens a pre-filled GitHub issue form in a new tab, with no opener and no referrer. Your browser opens github.com; DockNest's server makes no call for it and nothing is posted until you submit the form on GitHub. The issue is public and linked to your GitHub account, so read it before submitting and do not add private details. Report security problems privately instead ([SECURITY.md](../SECURITY.md)).

One module in the browser (`web/report/`) builds every link, on the constant base `https://github.com/DahanItamar/DockNest/issues/new`, with a constant template and constant field names. Each value is checked against its own pattern or fixed list and dropped if it does not match; the whole link is capped at 4000 characters.

| Report | Who | Fields |
| --- | --- | --- |
| Report a bug (`bug-report.yml`) | every signed-in user | DockNest version, install mode |
| Failed or recovery-required job (`job-failure.yml`) | administrators | job type, failing phase key, how a recovery-required job ended, app kind, storage type, container-count bucket, helper outcome class |
| Storage test (`storage-failure.yml`) | administrators | protocol; error class (SFTP: a fixed class; S3: the provider code from a fixed list, else `other`) |
| Server connection test (`server-connection.yml`) | administrators | failed check (`ssh`, `host-key`, `python`, `docker`), error class |
| Self Backup (`self-backup-failure.yml`) | administrators | destination type, how it ended |
| Unexpected app error (`app-error.yml`) | administrators | page id, area, error name (for example `TypeError`) |
| Update failure (`update-failure.yml`) | administrators | versions, outcome, result class, failed stage and phase, timeline (phase ids and relative seconds), reason code, schema, install mode, updater version |

Every report except Report a bug adds the DockNest version and install mode, and an **environment** section (Docker, Compose and git `major.minor`, cosign version, OS id and major version, kernel `major.minor`, architecture, free-disk bucket) that is included by default and that you can untick.

**Never included:** host names, IP addresses, URLs, paths, user names, emails, app or server names, request or user ids, error text, logs and stack traces. The only two exceptions are described next, and both are visible in the review dialog before anything leaves your browser.

**"What happened?" prefill (2.4.1).** The job, storage, server and Self Backup templates have a "What happened?" field. It is filled in only in these two ways:

1. *DockNest's own fixed messages.* `web/report/catalogue-data.js` is a static allow-list of messages that DockNest code throws as literals, with no interpolated value (so no name, host, path or secret can be in them). If the error EXACTLY equals one entry, the field is filled with the panel's plain explanation sentence plus that entry. The text always comes from the constants in the list, never from the server string, and anything that is not an exact match (a prefix, a different case, extra text after it) is not used. `tests/problem-reports.test.js` checks that every entry still exists in `src/` or `remote/helper/` and has no interpolation.
2. *Any other error text, only if you tick "Include the error message".* Off by default. The text is redacted in the browser with the same rules as the update excerpt (IP addresses, emails, URLs, host names, absolute paths, key and token values, name keys such as `user=`), limited to 40 lines and 2 KiB, shown in an editable box before GitHub opens, and redacted again when the link is built. When it does not fit in the link, it is not sent and a **Copy** button is offered instead. The link builder also refuses any free text that redaction would still change. Redaction cannot recognise every private word (for example a bare person's name), so read the text before you share it.

**Optional error excerpt (update failures).** Off by default; you tick "Include the last error lines" for each report. Its only source is that run's error, rollback hint and warning. DockNest keeps at most 40 lines and 2 KiB and replaces IP addresses, emails, URLs and host names, absolute paths and long hex or base64 strings (public commit SHAs excepted) with `[redacted]`, before it is shown and again before it is sent. You can edit it. Redaction is automatic and not perfect: it may still contain private text, so read it before sharing. When it does not fit in the link, **Copy excerpt** copies it for pasting into the issue by hand.

The API adds `errorClass` (and, for server tests, `check`) next to the existing error message of storage and server connection tests; these values come from fixed lists, never from error text.

## App moves: Cloudflare DNS and DNS checks (outbound requests)

- Without a saved Cloudflare token, app moves make no request to Cloudflare. Waiting for a manual DNS change sends
  DNS queries only, to 1.1.1.1 and 8.8.8.8.
- With a token (Settings, administrators, recent re-verification): requests go only to `https://api.cloudflare.com`,
  a host fixed in code, without redirects, with a 10 second limit. Saving the token makes read calls only (token
  verify, zone list, one DNS record read per zone). A move changes only the A record (and one AAAA record when the
  new server has IPv6) of the moved domain, journals the previous content first, and restores it on Undo or Switch back.
- The token is sealed with the master key (AES-256-GCM, like server SSH keys), decrypted only at the moment of a
  call, and never returned by the API, written to logs, audit events, job details or the move journal. Error
  messages carry Cloudflare's own sentence, never the request. Use a token scoped to Zone.DNS:Edit on the app's zone.
- The test copy of a moved app runs on real data, on networks of its own; before it starts, DockNest rejects its
  outgoing SMTP by subnet through Docker's `DOCKER-USER` chain (IPv4 and IPv6) where it exists and removes the rules
  with the copy. HTTP-based mail and webhooks are not blocked.
- A move writes only outside system folders, Docker storage, `.ssh` and protected files (symlinks followed); the
  merged Compose configuration must match the backup; removing an old copy deletes only its own read-write data.
  Every server step of a move holds a per-move lock on the server and stops when DockNest stops waiting for it.
- Cloudflare: the previous record is journaled before it is changed; a resumed switch reuses that journal.

## Domain checks (outbound requests)

- Domain checks ([domains](domains.md)) send DNS queries only, to 1.1.1.1 and 8.8.8.8, like site moves, at most once per
  domain per hour unless someone presses Check again. They run on demand and after operations that already contact the
  server, never on a timer.
- With a saved Cloudflare token, a domain behind Cloudflare's proxy also makes read calls to the fixed Cloudflare host
  (token verify, one DNS record read). Only `active` or `expired` and the names of missing scopes are kept.
- On the server, the helper reads proxy routes read-only. The only network call it makes is a GET of Caddy's admin API
  on `127.0.0.1:2019` with a fixed path and a 1 MB limit. Only hosts, ports, upstream addresses and certificate file
  names leave the server; Nginx Proxy Manager's database and Traefik's dashboard are never read.

## Install on server (root package installs over SSH)

An administrator can ask DockNest to install nginx, Docker, Docker Compose or certbot on a connected server
(`POST /api/servers/:id/install`, see [moving-sites.md](moving-sites.md)). The controls:

- Administrators only, CSRF token, re-verification within 5 minutes, a rate limit, and an audit event
  (`server.install.requested`, then `server.install.completed` or `server.install.failed` from the worker).
- The API accepts only a package name from a fixed list; the body is strict, so no command, argument or package list
  from the client is read. The browser's earlier preview is not trusted: the server is re-read and the support,
  already-installed and busy checks run again before a job is queued.
- The helper (`remote/helper/install.py`) maps the name to fixed argv in its own table and runs it without a shell:
  `apt-get update` (5 minute limit) then `apt-get install -y --no-install-recommends --no-remove <packages>` (15
  minute limit) with `DEBIAN_FRONTEND=noninteractive`, or `dnf install -y <packages>`, with a clean environment and a
  fixed `PATH`. Each tool runs in its own process group; on a timeout it gets SIGTERM, 60 seconds to stop, then
  SIGKILL, and the message tells the person to run `sudo dpkg --configure -a` (apt) before trying again. Only distribution
  packages: no repository is added, no script is downloaded, no configuration file is edited and nothing is removed.
  Unknown names, unsupported systems and software already present (binary on the PATH, or any matching package known to
  dpkg or rpm, from any source) are refused before any command runs. The
  operating system is read from `/etc/os-release` and validated; odd values mean "unsupported".
- nginx and Docker are enabled and started with `systemctl enable --now` only when systemd runs; the result is
  checked with `nginx -v` and `nginx -t`, `docker version`, `docker compose version` or `certbot --version`.
- Package tool output is never returned, stored or logged. The helper reads a short tail only to choose a short
  failure code; any unexpected exception becomes the code `GENERIC`, never its text. The API turns each known code into
  a fixed sentence, so errors shown in the dashboard and stored on the run contain no output, URLs or secrets.
- A move cannot start while an install runs on its source or target server, and an install waits while a move uses
  its server.
- One install at a time per server (a lock on the server), and none while the server has other work.
- Installing Docker changes the host's firewall rules the way Docker always does (published ports bypass `ufw`).
  DockNest does not alter firewall settings itself.


## Client address and TRUST_PROXY

By default DockNest trusts no reverse proxy: the client address used by its rate limiters, including the public update progress endpoint, is the address of the socket peer, so behind a proxy every browser appears to share the proxy's address. To use the real client address, set `TRUST_PROXY` in `.env` to the exact address or CIDR of your proxy (for example the bundled Caddy's address on the Compose network). Hostnames, presets such as `loopback`, `true` and hop counts are refused when DockNest starts, so no peer is trusted by accident. Set it only behind a reverse proxy you trust and that is the only way to reach the API: otherwise a client can send its own forwarding headers, pick any address and sidestep the per-address limits. Leave it unset when anything other than your proxy can reach the API. All rate limiters, the SQLite ones for sign-in, codes, invitations and the API and the in-memory one for the public update progress endpoint, count IPv4 clients per address and IPv6 clients per /64 prefix, because one subscriber normally holds a whole /64. An IPv4-mapped IPv6 address, dotted (`::ffff:203.0.113.7`) or hex (`::ffff:cb00:7107`), counts as its IPv4 address. See [Deployment](deployment.md).

### Global sign-in pause

Next to the per-address limits, DockNest counts failed sign-ins from everyone together (wrong system password at sign-in or invitation, wrong code). After 20 failures within 15 minutes, sign-in pauses for 30 seconds, then 1, 2, 4, 8 and at most 15 minutes, with a plain message and a `Retry-After` header. Nothing is permanent: the pause and the count end by themselves, requests refused during a pause do not extend it, and a successful sign-in does not clear it. It is the backstop when many addresses, or forged ones (see above), try the password. The owner is not kept out by it: every full sign-in (password and code) leaves a signed, opaque known-device cookie (httpOnly, SameSite=Strict, 30 days; only its hash is stored) and remembers the sign-in's client address for 30 days, and requests carrying either skip the pause. The per-address limits and the authenticator code still apply to them. Changing the system password or ending all sessions clears both. Anyone else only has to wait.

## Host updater

The containers never get the Docker socket. The optional host updater ([upgrading](upgrading.md#host-updater-and-update-center), [threat model](updater-threat-model.md)) is a root systemd service reached over a Unix socket in the `docknest_updater` volume, which only the `api` container mounts, read-only. It treats the volume as writable by a possibly compromised API: it reads one small request, accepts upgrades to final releases only, checks the signed `docknest-release.json` with a cosign it pinned by SHA-256 (as an unprivileged account), requires the tag to be on `main`, and runs the upgrade as the checkout's owner, not as root. It never adds anyone to the `docker` group. The pre-existing exposure remains: whoever is in the `docker` group, or root, controls the host. An update request needs an administrator who has just re-entered the shared password and an authenticator code. The public progress endpoint returns only the phase, target version, state and timestamps. This design is covered by unit tests only; it has not been validated on a real Linux Docker host.

## Managed servers, archives and restore

DockNest treats what a managed server returns as untrusted data. Commands for the remote helper are never built from request values: the helper source and the request travel over SSH stdin, and the helper passes names and paths to `docker`, `tar` and other tools as separate arguments, never through a shell. SSH and SFTP connections require a pinned SHA-256 host-key fingerprint and refuse any other key.

- **Restore extraction.** Before extracting, the helper refuses absolute paths, `..`, device files, duplicate paths, writes through an archived symlink, and hard links that do not point to an archived regular file. Each symlink is also followed through the archive's other symlinks, the way the kernel follows them after extraction, so a chain of links that each look contained cannot point outside the restore directory. Absolute link targets and link loops are refused. Extraction is refused before anything is written when the declared file sizes do not fit in the target's free space (64 MiB reserve).
- **Capture time.** Retention keeps the newest recovery points by capture time. When the time the source server reports falls outside the job's own run (10 minutes tolerance), DockNest records its own time instead, keeps the reported value as `sourceClock` in the manifest, and shows a "Source server clock" warning on the job. A source server with a reset or future clock therefore cannot make retention delete the newest point.
- **Maintenance directory.** The proxy may read, or share, the maintenance directory. The helper runs as root, so it never follows a symbolic link there: the `enabled` flag refuses a link, a FIFO or any other non-regular file and is opened with `O_NOFOLLOW` and `O_NONBLOCK`, and the maintenance page is written through a unique `O_EXCL` temporary file.
- **Staging leftovers.** After each successful backup, the helper lists the job folders in that app's staging root: real directories only (links are never followed) whose name is exactly a job ID. It deletes nothing itself. DockNest removes a folder through the `cleanup` operation, which checks for the `disarmed` and `watchdog.done` markers and refuses a link, and does so only when the job is `completed` in its database, or is unknown to it and the folder is older than 6 hours. Folders of queued, running, `recovery_required` and failed jobs, and names such as `maintenance`, stay. Removal is refused when the helper's Python cannot remove directories without following links. Only counts and freed bytes are recorded (`staging.swept`). Startup reconciliation publishes an authenticated package but never changes a `recovery_required` job; when it completes a job that was still running, it also runs that job's cleanup and retention.
- **Recovery kits.** Restoring a kit revokes sessions, challenges and enrollment invitations that were open in the snapshot. Administrators issue new invitations after recovery.

These checks are covered by unit tests. GNU `tar` extraction of real archives, link handling under `O_NOFOLLOW` and the end-to-end restore run only in the Linux Docker integration job (`npm run test:integration`).

## Full ZIP downloads (decrypted, streamed)

A full ZIP is decrypted data, so it is never written to the server's disk. Preparing a ZIP authenticates the whole encrypted backup and discards the plaintext; the download then decrypts it again while streaming the ZIP to the browser. The guarantee is: verified in full before the download starts, re-verified while streaming (GCM tag and stored checksum, pinned storage size, time and ETag or version). A backup changed between the two passes is refused before the first byte, or the connection is destroyed so the browser shows a failed download and the audit log records it. Plaintext can reach the browser before the final tag check of the streaming pass; this is accepted because the same bytes were fully authenticated moments earlier and any later change fails the download. Requests need a signed-in session and a CSRF token like every other API call; preparing, downloading, failing and cancelling are audited (`backup.zip_prepare`, `backup.download_zip`, `backup.zip_download_failed`, `backup.zip_cancel`). Prepared downloads live in memory for at most 60 minutes.

## Alerts: Connections, outbound requests and who may change them

- No alert node means no alert traffic. With nodes, DockNest connects only to the official host of the provider
  (fixed in code: `api.telegram.org`, `graph.facebook.com`, `discord.com` and its `ptb`, `canary` and `discordapp.com`
  siblings, `hooks.slack.com`, Teams Workflows hosts under `logic.azure.com` and `api.powerplatform.com`,
  `chat.googleapis.com`, `api.pushover.net`), to the server or webhook URL saved in a Connection for ntfy, Gotify,
  Matrix, Mattermost or "Other", and to the SMTP server of an Email Connection. A provider with fixed hosts never reaches
  a private address, whatever its settings say.
- Every alert HTTP request goes through one guarded client (`src/alerts/outbound.js`, details in
  [alert-channels.md](alert-channels.md), "Outbound safety"): HTTPS on port 443 only, its own DNS lookup with every
  answer checked and that same answer pinned to the socket (no DNS rebinding), IP literals checked in every notation,
  no redirects, no proxy (`HTTPS_PROXY` and `NODE_USE_ENV_PROXY` are ignored), 10 seconds for the whole request, 64 KB
  response cap, TLS 1.2 or newer against Node's bundled CA store (the operating system's store is not added).
  Loopback, link-local and cloud-metadata addresses, multicast, reserved and documentation ranges, and their
  IPv4-mapped, NAT64 and 6to4 forms are always refused.
- **Allow private network** (Administration, Connections settings; off by default, administrators only, with a recent
  re-verification and the `alerts.private_network` audit event) opens private ranges (RFC 1918, CGNAT, IPv6 ULA) for
  self-hosted ntfy, Gotify, Matrix, Mattermost and webhooks. It applies only to Connections whose server or URL an
  administrator saved while it was on, and it is read at every send, so turning it off stops private sends at once.
- Secrets (bot and access tokens, passwords, the Pushover user key, every webhook URL, the webhook header, the whole SMTP
  account) are one value per Connection sealed with the master key (AES-256-GCM, like server SSH keys) and opened only
  at the moment of a send or a test. The API never returns them (views carry `<key>Set` flags), and they are never
  written to logs, audit events, outbox rows, the stored error sentence or error responses. Transport errors are
  replaced by fixed sentences because Node's error text can carry the URL. Audit events name the provider, the actor's
  role and the changed field names only.
- Creating, replacing or deleting a Connection, and any change of where it sends (chat ID, recipients, number, topic,
  room, server or URL), needs a recent re-verification. Changing a server or URL requires every saved secret typed
  again, so a saved token cannot be pointed at a new server by editing the server alone. A Connection in use cannot be
  deleted. Replacing a secret or deleting a migrated Connection also removes its frozen 2.8 copy (`secure_delete` and a
  WAL checkpoint); pre-upgrade snapshots and older self-backups still hold the old value, so revoke a leaked login at
  the provider too. Tests are limited to 10 per 10 minutes per user.
- **Operators can manage alerts** (off by default, administrators only, with a recent re-verification and the
  `alerts.operators_manage` audit event; the role always comes from the session). While it is off, operators get 403 on
  every alert and Connection route and no alert data anywhere. While it is on, operators can add and change alert
  nodes, lines and Connections, with the same re-verification as administrators, and turning it off applies to their
  next request. Other (webhook URL) and both settings stay admin-only, a Connection whose server an operator set
  reaches public addresses only, and every failed or unfinished operator test answers one fixed sentence exactly 10
  seconds after the request, so neither the words nor the timing reveal anything about the network behind an address.
  A test that sends a saved login to a changed destination needs the same re-verification as saving it.
- The honest risk of turning it on: an operator, or anyone with a stolen operator session that passes the
  re-verification, can create a Connection to an account they control, or move an existing one there, and receive alert
  text (app and server names, event times, plain reasons and job links). They never receive saved secrets, the job
  link still needs a DockNest sign-in, and operators already see those names in DockNest. Destination changes are
  audited with the actor and role. Turn it on only for people you would trust with that.
- SMTP is always encrypted (implicit TLS or mandatory STARTTLS, TLS 1.2 or newer, certificate and host name verified).
  If a server offers no STARTTLS, DockNest stops before sending any credential. The host name is resolved once and the
  connection goes to that address; loopback (127.0.0.0/8, ::1), link-local and cloud-metadata ranges (169.254.0.0/16,
  fe80::/10, fd00:ec2::254), the unspecified and multicast ranges are always refused. A private relay is allowed when
  an administrator set the mail server (or it came from 2.8), so a mail relay at home works; loopback never is. A mail
  server set by an operator must be public. Server replies are never returned to the browser or logged. Addresses and
  subjects are validated against line breaks.
- Messages hold only the app and server names the owner typed, a time, a fixed reason and the job link. They never
  include addresses, paths, logs or error text; control and bidi override characters are removed and markup is
  escaped for each provider, with mentions off. The outbox keeps no secrets and is pruned after 7 days.
- Alert detection only reads existing tables. The reachability check opens a TCP connection to a server's configured
  SSH port without a login.

## Automatic restore tests (isolation, mail, internet)

A restore test puts a full copy of an app, with its live passwords and keys, on a test server. The rules below keep
that copy from doing harm. Details are in [restore-tests.md](restore-tests.md) and the user guide in
[restore-tests-guide.md](restore-tests-guide.md).

- **Isolation.** A copy runs on the test server you choose, with its own container names and a label
  (`docknest.restore-test`). It never reuses live containers or networks. It has no published ports, restart policy
  `no`, memory, CPU, process and log limits, and no extra privileges. Test containers drop `NET_ADMIN`.
- **No internet by default.** A copy starts on fresh internal networks with no route out, so it cannot send mail,
  charge cards or call webhooks.
- **Allow internet is opt-in.** Administrators only, with re-verification within 5 minutes, off by default and shown in
  the result ("tested with internet"). DockNest refuses it for containers that are privileged, share the host or
  another container's network, or add `NET_ADMIN`, `NET_RAW`, `SYS_ADMIN` or `ALL`.
- **Mail blocking inside the copy.** Before a copy gets a route out, DockNest inserts rules inside that container's own
  network namespace. They reject TCP 25, 465, 587 and 2525, the cloud metadata address and every address of the test
  server. The rules are checked once, then the copy is connected. If any rule fails, the container is stopped and the
  test ends "couldn't run". Host firewall reloads cannot remove these rules, and the copy cannot change them. Mail sent
  through a web API is not blocked.
- **Live server is opt-in.** Testing on an app's own server needs `allowLiveServer`, an administrator and re-verification
  within 5 minutes. The sheet states the limits and that backups there wait.
- **Roles.** Settings, clean-up retry and acknowledging a stuck clean-up are administrator only. Operators can read
  results, run a test and cancel one, as they can for a manual restore. Manual runs are limited to 6 per app per 24 hours.
- **Secrets.** Settings hold no secrets. Reasons are one plain sentence, scrubbed of secret-looking text. Logs, data
  paths and environment values are never stored. Alerts carry names and times only.
- **Clean-up.** Everything a test creates is journalled on the manager and on the test server and removed afterwards.
  A reaper on the test server removes leftovers if the manager is down. A test that cannot clean up blocks only its
  test server and raises an alert.
- **If this goes down.** The Map's view of losing a server or a storage destination (`GET /api/impact`) is computed from
  saved data, writes nothing and contacts no server or storage; the only outside call is a DNS lookup of saved host
  names, whose answers are kept for a minute. A backup or a recovery kit counts as outside a machine only with proof: a
  known provider, or an address that the last scan of another server lists and that is public or the one DockNest uses
  to reach that server. A private address alone, an address that only a router holds, public addresses that differ and
  a server that may only pass the name on prove nothing: the result is Unknown. S3 and WebDAV storage on another server
  also needs a complete scan that shows it in a container there: every route of its name, or its published port. Two limits: a virtual machine on the lost
  server that was added as its own server counts as elsewhere, and DockNest cannot see port forwarding. A changed address or host key of a server clears what was proven about it.
  Administrators see both kinds. Operators see server loss only, with the names of the destinations that keep
  the backups, but without the state of the recovery kit and without where DockNest runs; where a result depends on
  that, it says to ask an administrator. No answer holds a host, an address or a path. It is limited to 20 checks a
  minute.
- **Storage report.** The report is computed from backup metadata, reads no backup data and calls no app server.
  Only administrators can read it, and it never includes storage paths.
