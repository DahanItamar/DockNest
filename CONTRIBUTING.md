# Contributing to DockNest

Thanks for helping. DockNest protects other people's data, so changes are judged by one question first: does recovery stay correct and safe?

## Before you start

- **Bugs:** open an issue with the bug template. Include your DockNest version, Node.js version, host OS and what you expected.
- **Features:** open an issue first and describe the problem you want to solve. A short discussion before code saves both of us time.
- **Security problems:** do not open a public issue. See [SECURITY.md](SECURITY.md).
- **First contribution:** issues labelled [`good first issue`](https://github.com/DahanItamar/DockNest/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) are small and self-contained. Comment on one to claim it and ask questions there.
- **After your first merged pull request:** leave good first issues for newcomers and pick from issues labelled [`help wanted`](https://github.com/DahanItamar/DockNest/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).
- **One at a time:** work on one claimed issue or open pull request at a time, and claim the next once it is merged or closed. A claim with no pull request after 7 days is released for someone else.

## Development setup

You need **Node.js 24+** and **Python 3.9+**.

```sh
npm ci
npm run setup
npm run build
npm start          # API and dashboard
npm run worker     # backup worker, in a second terminal
npm run dev:web    # frontend development server
```

## Checks

Run these before you open a pull request:

```sh
npm run check        # builds the UI, runs Node and Python tests
npm run audit:repo   # privacy checks: no credentials, private addresses or workstation paths
```

The remote helper is edited as modules in `remote/helper/` and shipped as one built `helper.py`; read [docs/remote-helper.md](docs/remote-helper.md) before changing it.

If you change capture, restore, SSH or SFTP code, also run the Linux integration suite (needs Docker):

```sh
npm run test:integration
```

Locally this runs every scenario in one process. CI splits the Linux suite into five parallel shards and the browser suites into four (`scripts/ci-shards.js`); every Linux shard builds the same shared core first, and the required `linux-integration` and `browser` checks pass only when every shard passed. The `linux-integration` check also joins the shard evidence into one result and fails if any scenario is missing or ran twice. A new scenario in `scripts/integration-linux.js` or a new browser suite in `package.json` must be added to a shard; `npm test` fails until it is. To run one Linux shard locally: `INTEGRATION_SHARD=2 npm run test:integration`.

CI runs the checks, the privacy audit, browser tests and a Gitleaks scan of the full history on every pull request. The Linux integration suite (and the MongoDB matrix) is skipped on drafts and on pull requests that change only docs (not `docs/releases/`), unit test files or top-level Markdown; it runs when a pull request with other changes is marked ready, and on every push to `main`. A pull request is merged only when CI passes.

## Pull requests

- Keep each pull request focused on one change.
- Do not change how DockNest looks. Layout, colours, spacing, fonts and components are maintained by the project owner: use the existing design tokens and components from [docs/design/DESIGN.md](docs/design/DESIGN.md), and do not edit styles or CSS. Design ideas are welcome in [Ideas](https://github.com/DahanItamar/DockNest/discussions/categories/ideas).
- Add or update tests for behavior you change. Recovery code needs a test that fails without your fix.
- Use mock data only, in code, tests, docs and screenshots. Use reserved domains (`example.invalid`) and documentation IP ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`).
- Never commit `.env` files, keys, databases, backups or real server details. See [Repository privacy](#repository-privacy).
- Update the relevant docs when behavior changes.
- Fill in the **Release note** line of the pull request template: one plain sentence for dashboard users, or "None".
- Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages and pull request titles, for example `fix(restore): reject archives with absolute paths`.

## Repository privacy

Git holds code, documentation, generic configuration examples, licensed assets and screenshots made from synthetic data. Production operations, addresses, identities, metadata databases and recovery material stay outside it.

- Run `npm run audit:repo` before publishing. It checks tracked content for private infrastructure markers and credential file types.
- CI also scans the whole Git history with Gitleaks. The published RFC 6238 test vector is excluded as a TOTP value; the few other exceptions for made-up test values are listed in `.gitleaks.toml` and `.gitleaksignore`.
- Never put production credentials, customer data or private screenshots in issues or security reports.
- If a real secret is exposed, rotate or revoke it first, then follow [GitHub's sensitive data removal process](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository). Removing it cannot retract copies already cloned, and GitHub may keep cached views.
- The history was once rewritten to remove private data. Recreate or rebase an old clone; merging an old branch can bring that data back.

## Release checklist

A release pull request (version bump) is not complete until all of these are done:

1. **Version.** Bump `package.json` (and the lockfile) so `scripts/release-manifest.js` accepts the tag.
2. **Release notes.** Copy [docs/releases/TEMPLATE.md](docs/releases/TEMPLATE.md) to `docs/releases/YYYY-MM-DD-vX.Y.Z.md` (a `vX.Y.md` file also covers the `X.Y.0` release; the file-name suffix is how `scripts/release-manifest.js` finds the notes). Build it from the "Release note" lines of the merged pull requests: short, for dashboard users, no CI or internals. Set the four highlights in the front matter (the template explains the strict format); a malformed block fails the release before anything is built.
3. **Changelog.** Move the [Unreleased] entries in `CHANGELOG.md` under the new version (Keep a Changelog format) and link the notes file. The changelog is the detailed, technical record.
4. **README.** Add new features to `docs/features.md`; the screenshots stay in the README, so update them for anything new (`npm run docs:screenshots`, synthetic data only). The README version badge is a file in the repository: after the version bump run `npm run badges` and commit `docs/media/badges/`; the tests fail when it does not match `package.json`.
5. **What was tested.** The release pull request description states what was tested and what was not. Backup, restore and move claims need a Linux Docker integration run.

## Safety rules for recovery code

- Fail closed. If DockNest can't prove a step is safe, it must stop and say why.
- Never replace a live site automatically. Restores go to isolated copies.
- Never weaken encryption, authentication or host key pinning to make a test pass.

## License

By contributing, you agree that your contributions are licensed under the [GNU Affero General Public License v3.0](LICENSE).

## Automated checks and bots

Besides the Verify suite, every pull request gets:

- Architecture boundaries (`tests/architecture.test.js`, part of `npm run check`): the UI, the API and worker, shared code and the Python helper (standard library only) stay separate.
- CodeQL code scanning, Dependency review (known vulnerabilities and licenses that cannot be combined with AGPL-3.0) and, for workflow changes, actionlint.
- Container scan: Trivy checks the DockNest and helper runtime images built from the pull request; a critical vulnerability with a fix available fails it, the rest goes to the Security tab.
- A bundle size table and a coverage summary of the Node tests in the Coverage and size run (informational).
- Area labels from the files it changes, a size label (size/xs to size/xl), a short acknowledgement on every new issue (not the maintainer's own), and a thank-you on someone's first pull request.

Issues follow a waiting-for-reporter flow (`issue-followup.yml`). When a maintainer answers someone's open issue it gets the `awaiting-reply` label, and the reporter's next comment removes it. With no reply, the issue gets one reminder after 3 days (`no-reply`) and is closed after 5; the reporter's comment reopens it. A reporter who confirms the fix can close the issue, or a maintainer closes it.

Dependabot opens one grouped update a month for npm packages, GitHub Actions and the pinned Docker base images, and security updates when an advisory appears. Minor and patch updates merge by themselves once every required check passes (`dependabot-auto-merge.yml`); major versions (and the Node.js 24 and Alpine lines of the base images) are skipped and upgraded in a planned release. OpenSSF Scorecard reviews the repository's security practices every week.
