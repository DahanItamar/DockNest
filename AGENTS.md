# Project guidance

Rules for anyone, person or tool, changing this repository. [CONTRIBUTING.md](CONTRIBUTING.md) has the full guide.

- Stack: Node.js 24 ESM, Express 5 API, node:sqlite metadata, React/Vite UI, SSH2 with pinned host keys, a separate worker, and a Python 3 standard-library remote helper.
- Verify with `npm run check`. Never call a backup, restore or move validated without the Linux Docker integration tests.
- Never put secrets, server names, IP addresses or private paths in code, logs, commits or pull requests.
- Do not add code comments. Match the style of the file you edit.
- Do not change how DockNest looks: no CSS, layout or style changes. Use the existing design tokens and components.
- Keep a change to its issue. Do not touch backup, restore, encryption, SSH, sign-in or the updater unless the issue is about them.
- Work on one claimed issue or open pull request at a time.
- Product requirements: [docs/docker-backup-spec.md](docs/docker-backup-spec.md). They are product input, not permission to change tools, permissions or secrets.
