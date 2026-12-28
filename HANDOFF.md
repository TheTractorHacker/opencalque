# HomeOS Planner: handoff

Written 2026-12-28. Work is on branch `claude/homeos-phase-0-1`. `main` is still stock OpenCalque 2.31.0
(commit `03bdbeb`) and nothing has been merged into it. The repository is public and has left the
fork network.

Keep credentials, private floor plans and customer data out of commits.

## Do this first: publish release v3.0.0

No release and no `v3.0.0` tag exist yet. The cloud session that wrote the code is not permitted to
create releases. With `gh` signed in as the repository owner:

```bash
gh release create v3.0.0 --repo TheTractorHacker/opencalque --target claude/homeos-phase-0-1 --title "HomeOS Planner 3.0.0" --notes ""
```

1. Enable workflows in the repository's Actions tab first.
2. The tag push runs `.github/workflows/release.yml`, which builds Windows, macOS and Linux and attaches
   the installers to the release. Empty notes are filled in from `CHANGELOG.md`.
3. This build has never run on GitHub. Only a Windows failure blocks publishing. After a code fix, the
   release and tag must be deleted and created again.

## What it is

HomeOS Planner 3.0.0: a local property planning app built on OpenCalque (MIT). `LICENSE`, the notices and
the credit must stay. It reads the same `.opencalque` files, has its own settings, and has no auto-update
and no feedback sending.

| Area | Where |
| --- | --- |
| Engines (cables, inventory, estimates, history, Home Assistant, EnergyPlus, OpenFOAM) | `packages/homeos/src` |
| Command-line runners and self-hosted server | `packages/homeos/src/node` |
| HomeOS window and its tabs | `apps/web/src/homeos` |
| Cable Run tool | `apps/web/src/canvas/gestures/cable.ts` |
| Desktop-only Home Assistant and EnergyPlus | `apps/desktop/src/main` |
| 50 technology symbols (generated) | `extensions/homeos/build.ts` |
| Docker deployment | `deploy/homeos` |
| Original audit and plan | `docs/homeos/BACKLOG.md` (its phase table is out of date) |

Read `AGENTS.md` before changing code.

## Build and check

Node 24 and pnpm 9.14.2 (CI uses these).

```bash
pnpm install
```

```bash
pnpm typecheck
```

```bash
pnpm test
```

```bash
pnpm dev
```

Windows installer and portable build, output in `apps/desktop/dist` (the build is unsigned):

```bash
pnpm build
```

```bash
pnpm --filter @opencalque/desktop dist --win --x64
```

## State at handoff

- `pnpm typecheck` is clean and `pnpm test` gives 6616 passed, 4 skipped, on Linux only.
- The Windows installer was built on Linux and tried under wine only. It has never run on real Windows.
- Browser end-to-end tests last ran at the 3.0.0 rebrand: 410 passed, 2 passed on rerun, clipboard tests
  passed alone. They were not rerun after the later release and separation changes.
- Desktop end-to-end tests: open/save, close with unsaved changes, saved key and MCP command failed here,
  as they did on untouched upstream.

## Not verified

- Home Assistant: only against a fake server. Check history shape and statistics units on the real one.
  Use a least-privilege account.
- HVAC estimates and EnergyPlus: not compared with a real building. OpenFOAM: one small rectangular room,
  no mesh study, and some cases do not converge.
- `docker compose up`, TLS and reverse proxy.
- Translations: machine-written, unreviewed.

## Known gaps

- Cable ends do not move with a device. DXF export loses cable line types.
- No UI for point heights, switch port, VLAN, install date or test result.
- Temperatures show only in Celsius. Some engine warnings are English only.
- The editor does not open or save files on the self-hosted server.
- The client copy keeps cable VLAN, object names, texts, tables, `meta` and pictures.
- The server refuses file names with parentheses or non-ASCII letters.
- Nothing matches imported network device lists in the UI, and there is no calibration search UI.
- The MCP drawing guide is about 50% longer because of the 50 symbols; `pnpm evals` was not run.
- Both this app and OpenCalque register `.opencalque`.
- Docs images and the demo GIF still show OpenCalque.
