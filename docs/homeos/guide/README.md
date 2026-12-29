# HomeOS Planner user guide

HomeOS Planner draws floor plans and plans the technology in a house: devices, cables, sensor history, heating and cooling.

| Guide | What it covers |
| --- | --- |
| [1. Getting started and drawing a plan](01-drawing-a-plan.md) | Installing, walls, doors, windows, rooms, furniture, dimensions, layers, 3D, sheets, saving and exporting |
| [2. Devices and cables](02-devices-and-cables.md) | Technology symbols, device records, cable runs, schedules, device lists, a copy for a client |
| [3. Energy and climate](03-energy-and-climate.md) | Importing sensor history, energy and cost, the heating and cooling estimate, EnergyPlus and OpenFOAM files |
| [4. Home Assistant, EnergyPlus and AI](04-home-assistant.md) | Features of the desktop app |
| [5. Self-hosting and the command line](05-self-hosting-and-command-line.md) | For technically comfortable users: your own server and scripts |
| [6. Airflow and thermal simulation](06-airflow-and-thermal.md) | The Flow simulation window (3.1.0): views, colours, scenarios, Home Assistant, figures, limits, and a checklist for your own PC |
| [7. Racks, window air conditioners and equipment](07-equipment.md) | Filling a rack, window units in windows, louvres, equipment heat in the flow simulation (3.2.0) |

Every tool and keyboard shortcut is listed in [the editor guide](../../GUIDE.md).

## What works

This describes version 3.2.0, which adds filled racks, window units in windows and equipment heat (chapter 7, checked in a browser on a development build on 29 December 2026). Version 3.1.0 added the Flow simulation. Chapters 1 to 5 were checked on 3.0.0 on 28 December 2026; chapter 6 on a development build of 3.1.0 on 29 December 2026, its pictures retaken on 3.2.0. All on Linux, mostly in the editor in a browser or in a development build of the desktop app, not in the downloaded installers. **Nothing here has been tried on real Windows, or on an NVIDIA graphics card.**

- **Works**: tried and behaved as the guide says.
- **Stand-in only**: tried against a fake server, a fake program or a replaced save window, never the real thing.
- **Partly**: something is missing, wrong or unchecked.
- **Not tried**: no claim either way.

| Feature | Status | Note |
| --- | --- | --- |
| Walls, doors, windows, rooms, furniture, dimensions | Works | |
| Layers, 3D view | Works | Locking a layer was not tried |
| Sheets and title block | Partly | The scale label above a selected sheet is wrong in feet and inches |
| Saving, opening, exporting PDF, PNG, SVG, DXF, CSV | Stand-in only | The system's save and open windows were replaced |
| Technology symbols, device records, planning layers | Works | |
| Cable run tool and cable properties | Works | |
| Filling a rack; window units in windows; louvre angles | Works | In a browser |
| Equipment heat and jets in the flow simulation | Partly | An unvalidated preview, with assumed figures where none are stated |
| Cables following a device you move | **Does not work** | Drag the cable's end to the device yourself |
| Cable schedule, device list, client copy | Stand-in only | Files were read without a real save window |
| Sensor history: import, charts, energy and cost | Works | |
| Heating and cooling estimate | Works | A simplified estimate, not checked against a real building |
| EnergyPlus model file | Partly | Never run through EnergyPlus |
| OpenFOAM case | Partly | Never run through OpenFOAM for this guide |
| Flow simulation: one room or a whole storey, inside doors open or shut | Partly | An unvalidated preview. A whole storey was not checked against any reference |
| Flow views: particles, streamlines, heatmap, vectors, stagnation, cross-section, camera views | Works | Graphics drawn in software, so speed is unknown |
| Flow scenarios, A and B comparison | Works | No thermostat: what is on runs all the time |
| Flow with Home Assistant's live states | Stand-in only | Desktop app only |
| Flow playback of history | Works | With history synced from the stand-in server; separate steady states |
| Flow analytics, energy, runtime and cost | Works | Model figures and estimates |
| Flow pictures and clips | Partly | Saving a picture passed an automated browser test; clips not tried |
| Flow results from OpenFOAM | Not tried | |
| Flow on Windows, RTX 4070 Super, RTX 4050 | Not tried | Frame rate unknown: see the [checklist](06-airflow-and-thermal.md#try-it-on-your-pc) |
| Humidity in the simulated air | **Not available** | There is no moisture model |
| Home Assistant connection and sync | Stand-in only | Never connected to a real Home Assistant |
| Keeping the Home Assistant token encrypted | Partly | Not tried on a system that can encrypt it |
| Running EnergyPlus from the app | Stand-in only | |
| AI assistant | Partly | Setup screens only; no request was sent |
| An agent editing the open drawing (MCP) | Works | Tried with a test script, not with Claude Code or Codex |
| Self-hosted server | Works | Without a real proxy or TLS |
| Docker deployment | Not tried | |
| Command-line tools | Works | The Home Assistant one against a fake server only |

## Known problems

- A cable end stays where it was when you move the device, although its properties still name that device.
- Typing a rotation for a dome camera while its view cone is shown can also move the camera.
- To select a device that has a cable on it, click near the edge of its symbol. A click in the centre selects the cable.
- Room areas in the CSV export can differ slightly from the areas on the plan.
- The window title and title block can still read "Untitled" after you save under a name.
- The energy tariff on the History tab, and the weather and OpenFOAM entries on the Simulation tab, are cleared when you switch planner tabs. (The price typed in the Flow simulation's Analytics is remembered separately.)
- On a plan without levels, the heating and cooling estimate assumes a 2,400 mm ceiling, while the EnergyPlus model uses the wall height.
- There is no download for macOS or for ARM Linux in the 3.0.0 release.
