# Changelog

All notable changes to `@aittalam/pi-llamafile` are documented here. Format
loosely follows [Keep a Changelog](https://keepachangelog.com/).

## 1.0.0 — 2026-05-21

Initial public release.

### Features

- Registers a `llamafiles` provider with pi, populated from
  `~/.pi/agent/models.json`.
- One running llamafile process per pi session, supervised by the extension.
- Per-model HTTP port (default `8080`) with `{{port}}` substitution into the
  spawn command's `args`.
- Adoption fast-path: a running server that already advertises the selected
  model id is adopted instead of spawned.
- Foreign-port detection: if a different server holds the port, pi surfaces
  the conflict; the extension never kills processes it did not start.
- Transparent reload: `/reload`, `/new`, `/resume`, `/fork` detach silently
  and the new extension instance re-adopts the running process.
- Visible quit progress: on `/quit` or `Ctrl+D`, prints
  `Stopping llamafile "<name>" (pid <N>)...` and
  `Stopped llamafile "<name>".` to stderr.
- `/llamafiles` slash command reports the supervisor's current state.

### Tests

- 55 automated tests (42 unit + 13 SDK integration). `npm test` runs in ~15s.
- Manual smoke checklist at `tests/MANUAL.md` for real-llamafile and TUI
  verification.

See [SPECS.md](SPECS.md) for the behavioral contract.
