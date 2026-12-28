# HomeOS technology symbols

50 plan symbols for cabling, networking, surveillance, smart home, sensors, access, power and HVAC,
each with a device record. It is an OpenCalque extension written as data: no code runs.

## Install

Drop `homeos-tech.json` on the editor's window, or import it as an extension. The objects then
show in the object library under Cabling, Networking, Surveillance, Smart home, Sensors, Access and
alarm, Power and HVAC.

Sockets, switches, dimmers, lights, light strips, the consumer unit, junction box, network and TV
sockets, thermostat, motion and smoke detectors, intercom or video doorbell, extractor fan,
radiators, mini-split indoor and outdoor units, water heater and appliances already ship with
OpenCalque. Use those.

## Layers

`layers.ops.json` adds the eleven planning layers to a drawing. It adds them beside the layers the
drawing has and moves nothing. Work on a copy:

```sh
pnpm opencalque apply copy.opencalque extensions/homeos/layers.ops.json
```

## Private fields and client copies

HA entity, UniFi ID, IP address, MAC address, serial number, uplink, notes, asset ID and spec
source never appear in an object's name, the Components panel or a table of quantities. They **are
saved in the drawing file**. Before handing the file to someone:

```sh
pnpm exec tsx extensions/homeos/redact.ts plan.opencalque client-copy.opencalque
```

It empties all of those but the asset ID and spec source. Printed and exported sheets (PDF, SVG,
PNG, DXF) show only what is drawn.

## Limits

- The command line and the MCP server draw these objects as placeholders: they only load what ships.
- The built-in objects listed above carry no device record.
- The Assistant is told the properties of what is selected, private fields included. With a cloud
  provider, they are sent to it.
- "Replace" from the Components panel gives the new object empty private fields.
- Labels are in English only.
- Capacity (BTU/h) and airflow (CFM) are recorded as typed. Neither is worked out from the other,
  and 0 means not known.

## Changing the symbols

Edit `build.ts` (devices and fields) or `glyphs.ts` (pictograms), then:

```sh
pnpm exec tsx extensions/homeos/build.ts
```

```sh
pnpm exec vitest run packages/warehouse
```
