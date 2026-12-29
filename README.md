<h1 align="center">HomeOS Planner</h1>

<p align="center">
  <strong>2D floor plans and home technology planning.</strong><br>
  Floor plans and layouts with a Figma-like interface, cabling and device planning, a local CLI, and a plain JSON format made for scripts and AI agents.
</p>

HomeOS Planner is based on [OpenCalque](https://github.com/laurent512/opencalque) (MIT). It is a separate project with its own releases: it checks for no updates and sends no reports.

![A kitchen drawn in the editor from nothing: four walls drawn by their corners, a window and a door put in them, then from the Kitchen section of the object library a tall unit, base units, a sink, a dishwasher and a hob, given drawers below rather than a second oven, set edge to edge along the wall, the last unit stretched by its side up to the corner, and a table with chairs; the elevation of the kitchen wall put under the plan with its dimensions, where the window is raised off the worktop and made wider; then a viewpoint placed in the room, its 3D view moved beside the plan and made larger, a look around by dragging in it, and the view shaded; its prompt copied from Properties, to send with the picture to an AI image generator, and the photorealistic render that comes back pasted under the view](docs/first-look.gif)

*Recorded before the rename, in OpenCalque.*

HomeOS Planner is a drafting table for buildings: draw walls that join themselves, drop in doors, windows, stairs and furniture that know how to behave, name rooms and get their area, see it in elevation and in 3D, then frame it all on a sheet. It is a desktop app and a web app from the same code, and everything it saves is a file you can read.

## Why a new tool

Claude or ChatGPT can already sketch a plan from a description. Why another app?

- **No single company should own every tool.** Drawings belong in an open format, in an app anyone can run, change and keep running, whichever model is in fashion.
- **Specialised work needs specialised tools.** A chatbot does not know that walls join, that a door sits in a wall and cuts it, or that a room is the space the walls leave. This editor does, and holds every drawing to it.
- **Fewer tokens, better results.** The app does the drawing work: joining walls, finding rooms and their areas, drawing elevations and 3D, checking what came out wrong. The model only says what to change, in a few small operations, which is what it is good at.
- **Your own hand on the drawing.** What the model draws is ordinary walls, lines and objects: point at one to talk about it, drag it, fix it, undo it. You and the model work on the same plan, not on a picture you can only describe again.
- **Drawings to share.** A drawing is one file that anyone can open in a browser with nothing to install, or send as a PDF at scale, a DXF for another CAD program, SVG or PNG.
- **Your data stays yours.** Drawings are files on your computer. Nothing is sent anywhere unless you use the assistant, and then only to the provider you chose, which can be a model running on your own machine.

## How to use it

- **On your computer**: download it for Windows, macOS or Linux from the **[latest release](https://github.com/TheTractorHacker/opencalque/releases/latest)**.
- **In a browser**: build it with `pnpm build:web`, or serve it yourself ([deploy/homeos](deploy/homeos/README.md)).

<details>
<summary>The builds are not signed: what to do the first time</summary>

- **Windows**: choose "More info", then "Run anyway".
- **macOS**: open the app once, then go to System Settings → Privacy & Security, where an "Open Anyway" button for HomeOS Planner appears; on macOS 14 and earlier, right-click the app and choose Open.
- **Linux**: make the AppImage executable (`chmod +x HomeOS-Planner-*.AppImage`). AppImages need FUSE 2 (`sudo apt install libfuse2t64` on recent Ubuntu). If the app closes at once on Ubuntu 24.04 or later, start it with `--no-sandbox`.

The macOS and Linux builds come from the same workflow as the Windows one but have not been tried on a real Mac or Linux machine by the maintainers: reports are welcome.

</details>

## Features

- **An assistant that draws with you.** Describe what you want ("a 5 × 4 m bedroom with a door on the left wall") and it draws it, through Claude, a local model with Ollama, or any OpenAI-compatible service. It knows what you have selected, so "make this wider" means what you point at; it checks its own work and looks at the result; each request is one undo.
- **Your own agents, too.** Claude Code, Codex, Cursor or any MCP client can work on the drawing open in the desktop app, each edit appearing on the canvas and undone with `Ctrl+Z`, or on drawings on disk ([how](docs/FORMAT.md#agents-a-file-or-the-open-drawing)).
- **Scripting.** Every edit is a small JSON operation, the same ones the editor and the assistant use, and the command line applies them to a file, checks it, counts its quantities and prints it to PDF or PNG. Generate a plan from a survey or a spreadsheet, make the same change to fifty drawings, or print every sheet of a project from a build script. A batch is all-or-nothing and validated, so a script cannot leave a drawing broken ([how](docs/FORMAT.md#from-the-command-line)).
- **A plan that is a model.** Walls stay joined when you move one, doors and windows cut the walls they sit in, rooms and their areas come from the walls, and elevations, sections and 3D views are drawn from the plan and follow every change.
- **From plan to picture.** Stand somewhere on the plan and see what you would see, as lines, shaded or a depth map, then copy it with a description ready for an image model to render.
- **The drafting tools you know.** Lines, arcs, curves, dimensions, hatches, text, layers and components, sizes typed in any unit, a toolbar and panels as in Figma and every command on `Ctrl+K`. Trace over a PDF, a picture or a DXF, and lay it all out on sheets at scale.

**[The user guide](docs/homeos/guide/README.md)** shows how to use the app, with screenshots and what is known to work. Every tool and shortcut is in **[the guide](docs/GUIDE.md)**; everything the app does, and what comes next, in [FEATURES.md](docs/FEATURES.md).

## Run from source

Requires [Node](https://nodejs.org) 22 or newer and [pnpm](https://pnpm.io) 9.

```sh
git clone https://github.com/TheTractorHacker/opencalque.git
cd opencalque
pnpm install
pnpm dev          # the desktop app, with hot reload
pnpm dev:web      # the same editor in a browser
pnpm test         # unit tests (Vitest)
pnpm e2e          # build the web app and drive it in a browser (Playwright)
pnpm dist         # the installer for the system you are on, in apps/desktop/dist
```

## Contributing

Issues and pull requests are welcome. Start with [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the design, the rules that keep the model open (documents change only through operations, the core has no UI), and how a version is released. [`AGENTS.md`](AGENTS.md) holds the same rules in short for AI coding agents (Claude Code reads it through `CLAUDE.md`).

Good first contributions: a component library for your trade, a translation, an extension written as data ([how](docs/FORMAT.md#the-warehouse)), or one of the things [not there yet](docs/GUIDE.md#what-is-not-there-yet).

## License

[MIT](LICENSE). The software and fonts of others that the app includes are listed with their licences in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt), also shown in the app under About › Licences.
