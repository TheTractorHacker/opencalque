# HomeOS Planner command line and MCP server

2D floor plans stored as plain JSON. An AI agent or a script draws, edits, checks and exports architectural plans with it (walls, doors, windows, rooms, furniture, dimensions, sheets). The same drawings open in the HomeOS Planner editor. Based on [OpenCalque](https://github.com/laurent512/opencalque) (MIT).

It is not published on npm: run it from a copy of [the source](https://github.com/TheTractorHacker/opencalque), after `pnpm install`. The `opencalque` package on npm is the upstream project's, not this one.

## For an AI agent (MCP)

```sh
pnpm --silent opencalque mcp
```

With Claude Code:

```sh
claude mcp add opencalque -- pnpm --silent -C /path/to/opencalque opencalque mcp
```

For Claude Desktop, Cursor, VS Code or any other MCP client, add this to its servers:

```json
{ "opencalque": { "command": "pnpm", "args": ["--silent", "-C", "/path/to/opencalque", "opencalque", "mcp"] } }
```

The agent opens or creates a `.opencalque` file with `open_drawing` (give it an absolute path), reads the guide once with `read_guide`, then edits with `apply_operations` and looks at the result with `describe_drawing`, `check_drawing`, `measure_drawing` and `view_drawing` (a picture of the plan). `pnpm --silent opencalque mcp plan.opencalque` starts on one file.

## From the command line

```sh
pnpm opencalque new plan.opencalque "My flat"
pnpm opencalque apply plan.opencalque ops.json   # a JSON array of operations
pnpm opencalque check plan.opencalque            # rooms that do not close, walls drawn twice…
pnpm opencalque png plan.opencalque --out plan.png
pnpm opencalque pdf plan.opencalque --out plan.pdf
pnpm opencalque guide                            # the format and the operations, written for an AI agent
pnpm opencalque --help                           # every command
```

Also: `describe`, `quantities` (rooms and their areas, walls, doors), `svg`, `dxf`, `import` (DXF), `schema`, `validate`.

## The format

A drawing is JSON in millimetres, with a published JSON Schema: [document](https://github.com/TheTractorHacker/opencalque/blob/main/schema/document.schema.json), [operations](https://github.com/TheTractorHacker/opencalque/blob/main/schema/ops.schema.json). Every edit is a small JSON operation, the same ones the editor uses. `pnpm opencalque guide` prints a guide for language models. Drawings saved since version 1.0 keep opening in every later version.

PDF export of Chinese, Japanese or Korean text needs the fonts of a checkout or the desktop app; this package carries only Noto Sans.

MIT licence. Source and issues: [github.com/TheTractorHacker/opencalque](https://github.com/TheTractorHacker/opencalque).
