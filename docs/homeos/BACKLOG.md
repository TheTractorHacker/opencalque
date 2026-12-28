# HomeOS Planner: audit and backlog

## Phase 0: audit (OpenCalque 2.31.0, commit 03bdbeb)

Baseline before any change: `pnpm typecheck` clean, `pnpm test` 3116 of 3116 passing. MIT licence,
kept unchanged with its notices.

| Need | What OpenCalque has | Gap |
| --- | --- | --- |
| Canonical model | One document of walls, openings, rooms, levels, materials and layers, changed only by operations; unknown properties are kept | No typed equipment, connection or provenance records |
| Symbols | Extensions written as data: expressions, plan, elevation and 3D shapes, control ports | No presets (`models`), no field groups; not loaded by the CLI or MCP server |
| Links | `control` ports between switches and lights | No data, power or HVAC links |
| Quantities | Tables and CSV by component or parametric model | No per-device inventory; no cable lengths |
| Room of an object | Rooms are found from the walls (`roomAt`); tables count by room | No room field on a device |
| Layers | User layers with visibility and lock | None |
| Agents | CLI, MCP server, in-app Assistant | Installed extensions unknown to CLI and MCP |

Design: extend with data first. Change the core only where data cannot express it, with a test, so
that upstream stays easy to merge. One change so far: a parameter may be `instance`.

## Phases

Each phase needs approval before it starts where it changes the architecture.

| Phase | Deliverable | Accepted when | Tests | State |
| --- | --- | --- | --- | --- |
| 0 | Audit, baseline, strategy | Upstream builds and tests pass unmodified | Upstream suite | Done; Windows installer not yet built |
| 1 | Symbol library and device record | Installs, searches, places; private fields stay out of names and tables; old drawings unchanged | `packages/warehouse/test/homeos.test.ts` | Done; see the gaps below |
| 2 | Cable run tool, schedule, lengths | Lengths follow waypoint and height edits; 45 ft + 12 ft + 10% = 62.7 ft; duplicate IDs and loose ends warned | Lengths, bundles, levels, invalid data, old drawings | Not started |
| 3 | Device links and inventory | Counts and rooms correct; many-to-many control; CSV export | Counts, rooms, old drawings | Not started |
| 4 | HVAC scenario wizard, quick estimates | Inputs and assumptions shown; nothing computed from missing data | Known cases | Not started |
| 4A | Offline history import and charts | Works offline; energy totals right; gaps shown | DST, units, resets, duplicates, gaps | Not started |
| 4B | Read-only Home Assistant connector | Selected entities only; resumes without duplicates; no writes | Fake server: auth, rate limit, paging | Not started |
| 5 | EnergyPlus zones | A public example reproduces; failures visible | Benchmark outputs | Not started |
| 5A | Calibration and comparisons | Bias, MAE, RMSE on a held-out range | Synthetic dataset | Not started |
| 6 | Airflow or CFD worker | One validated room before more | Conservation, mesh convergence | Not started |
| 7 | Multi-property self-hosting | Isolation, backup and restore | Permissions, restore | Not started |

## Phase 1 gaps

- Built-in objects (network socket, switch, lights, thermostat…) have no device record.
- No model presets and no keyboard shortcut per device; own symbols are made as components.
- No room field: the room is where the object stands.
- One flat list of fields in Properties.
- CLI and MCP server do not load the extension. Fix: an `--extension <file>` option.
- English only.
