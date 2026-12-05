# Security policy

DockNest handles server access and encrypted backups, so security reports get priority.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report them privately through GitHub: [report a vulnerability](https://github.com/DahanItamar/DockNest/security/advisories/new) (the **Security** tab, **Report a vulnerability**). Only the maintainer can see the report.

Include:

- what an attacker could do, and what access they need first
- steps to reproduce, using mock data only
- the DockNest version or commit you tested

Never include real credentials, server addresses, backups or customer data in a report.

## What to expect

- An acknowledgement within 7 days.
- An assessment and, for confirmed issues, a fix plan.
- Credit in the release notes once a fix is published, if you want it.

## Supported versions

| Version | Security fixes |
| --- | --- |
| 3.0.x (latest release) | Yes |
| 2.x and older | No. Upgrade to the latest 3.0.x release (see [upgrading](docs/upgrading.md)). |

Fixes ship as a new patch release. Install it from the Update Center or with `scripts/upgrade.sh`. See the [security model](docs/security.md) for how authentication, sessions and encryption work.

## Security checks on this repository

- Every pull request and every push to `main` runs a Gitleaks scan of the full Git history and a check of tracked files for private infrastructure markers and credential files (`npm run audit:repo`).
- GitHub secret scanning is on, with push protection.
- Dependabot security updates are on.
- An OpenSSF Scorecard check runs every week.
- Release images are signed with cosign. The release is published only after the image signature and the signed release manifest verify.
