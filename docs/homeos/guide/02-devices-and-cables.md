# Home technology: devices and cables

Here you add network, camera, smart home, power and HVAC equipment to a floor plan, record what each
device is, draw the cables between them, and get a cable schedule, a device list and a copy of the
drawing that is safer to hand to someone else.

All names, addresses and serial numbers in the pictures are made up.

## The 54 technology symbols

![The 54 technology symbols, grouped as Cabling, Networking, Surveillance, Smart home, Sensors, Access and alarm, Power and HVAC](images/tech/symbol-gallery.png)

Cameras also show a dashed viewing cone on the plan (left out of the picture above).

Sockets, switches, lights, thermostats, smoke detectors and radiators are not in this set. Neither
are the two halves of a split air conditioning system (**Air conditioner, indoor unit** and
**Heat pump, outdoor unit**). Look for them in the **Electrical** and **Heating** sections of the
object library. They have no device record.

## Place a device

1. Click **Object library** in the bottom toolbar (its tooltip reads "Object library: stairs, furniture and every other object").
2. Type in the box **Search every object and component…**, for example `camera`. Or pick a section under **Others** in the list on the left.

   ![The object library searched for "camera", showing four camera symbols](images/tech/library-search.png)
3. Click a symbol. It now follows the pointer.
4. Click on the plan to put it down. Press **Esc** to stop placing, then **V** for the Select tool.

To move a device, drag it. Draw cables after the devices are where you want them (see [Limits](#limits)).

## Fill in the device record

1. With the Select tool (**V**), click the device. The **Properties** panel is on the right; scroll down in it to see all fields.
2. Type a **Name** at the top, such as "Hall camera".
3. Fill in the fields under the device's type. Press **Enter** after each one.

![Properties of a dome camera with its name, asset ID, brand, model, status, addresses, serial number and notes](images/tech/device-record.png)

Which fields you see depends on the device:

Some types also have fields of their own, such as **Width** and **Ports** on a patch panel.

| Field | What to put there |
| --- | --- |
| Asset ID, Brand, Model, Serial no. | Your own reference and the maker's details |
| Status | Planned, Installed, As-built, Existing or Retired |
| Verified | How well you know it: Unknown, Measured, Owner-reported or Estimated |
| Protocol, Power | How it talks and how it is powered (electronic devices only) |
| Uplink, HA entity, UniFi ID, IP address, MAC address | Network and Home Assistant details (electronic devices only) |
| Spec source, Notes | Where the figures came from, and anything else |

Cameras also have **Show view** (Yes or No), **View angle** and **Range** for the viewing cone.

These are records you type. The app does not look anything up or talk to the device.

## Add the planning layers

1. Open the **HomeOS** menu at the top.
2. Click **Add the HomeOS planning layers**. The same button is at the top of the HomeOS planner window.

![The HomeOS menu with "HomeOS planner" and "Add the HomeOS planning layers"](images/tech/homeos-menu.png)

A message says **Added 11 layers**. They appear in the **Layers** panel (scroll to see them all):
Architecture, Measurements, Furniture/Appliances, Lighting, Home Automation, Network & Ethernet,
Security & Protect, Electrical & Power, HVAC & Systems, Plumbing/Utilities and Survey Notes.

![The Layers panel after adding the planning layers](images/tech/layers-added.png)

- Nothing already drawn is moved. Running the command again only says the drawing already has them.
- To put new devices on a layer, click the layer's name in **Layers** before you place them. To move a device later, select it and change **Layer** in Properties.
- New cable runs go on **Network & Ethernet** by themselves when the drawing has that layer.
- The eye icon on a layer row hides or shows everything on it.

## Draw a cable run

1. Press **N**, or click **Cable run** in the toolbar.
2. Choose the cable type in the small box above the toolbar: Cat5e, Cat6, Cat6A, Optical fibre, Coaxial cable, Alarm cable, Audio cable or Custom.
3. Click the device where the cable starts.
4. Click each point where the cable turns.
5. Click the device where it ends. The run is added and numbered (C001, C002 and so on).

![A cable being drawn from a patch panel towards a wireless access point, with its length and angle](images/tech/cable-drawing.png)

Other ways to finish or steer a run:

- **Enter** ends the run at your last click and leaves that end unconnected. Clicking the last point a second time does the same.
- **Esc** gives up the run you are drawing.
- Hold **Alt** while clicking to route over a device without ending on it.

![A plan with three cable runs from a patch panel, one with a free end](images/tech/cables-on-plan.png)

## Edit a cable's properties

1. Press **Esc**, then **V**, and click the cable on the plan (or its row, such as "Cable C002", in the **Structure** panel).
2. Change what you need in **Properties** and press **Enter** after typing.

![Properties of cable C002 with port, drop, service loop, waste, notes and the worked-out lengths](images/tech/cable-properties.png)

| Field | Meaning |
| --- | --- |
| Cable ID, Cable type | Number and kind of cable |
| Cables | How many cables follow this same route |
| Status | Planned, Installed, Tested, Failed or Retired |
| Pathway | Accessible, Attic, Ceiling, In a wall or Unknown |
| From, To, Port | The devices at each end and the port used there |
| Drops | Vertical stretches. Click **Add a drop**, choose the point of the route and replace the 1000 mm it starts with by the real length |
| Measured | The real length, if you have measured it |
| Service loop, Waste | Spare length per cable, and a percentage added for offcuts |
| Notes | Free text |

Under the fields the app shows **Horizontal**, **Vertical**, **Routed** and **To buy**:

- **To buy** is the routed length plus the service loop, plus waste, for every cable in the run. If you typed **Measured**, it is worked from that instead (plus waste).
- **at least** means a height is missing, so the real length is longer. Add drops for the vertical parts.
- **Not known** means the app cannot work the figure out.

Warnings about a run, such as an end that is not connected, are listed under these figures. A copper
cable (Cat5e, Cat6 or Cat6A) longer than 90 m gets an advisory warning.

## The cable schedule

Open **HomeOS › HomeOS planner** and click the **Cables** tab. (The window reopens on the tab you used last.)

![The Cables tab: cable schedule, totals, patch panel ports and three warnings](images/tech/planner-cables.png)

- **Cable schedule**: one line per run with its ends, rooms and lengths. A dash means unknown. **+** means "at least".
- **Totals**: pick **Totals by** Cable type, Status, Floor, Room or Rack. By room, a cable counts in each room it ends in, so rooms need not add up to the total.
- **Patch panels**: ports used and free, which cable is on which port, and cables with no port.
- **Warnings**: fix each one by selecting the cable it names on the plan. Examples: "Its end is not connected." and "Port 1 of Patch panel A is claimed by C001, C002."

To export:

1. Tick **Include the notes of cable runs in the export** if you want the notes. It is off to begin with.
2. Click **Export CSV…** and choose where to save.

The file opens in a spreadsheet; its column names say the unit of the lengths. This tab has no JSON export.

## The device list

Click the **Devices** tab.

![The Devices tab: devices grouped by room, one warning, and the client copy button](images/tech/planner-devices.png)

- Devices are listed with room, protocol, power, status and maker. Use **Group by** for Room, Device type, Protocol or Status.
- A **\*** marks a usual value for that kind of device that you have not set yourself.
- Warnings cover things such as two devices with the same IP address.
- **Export CSV…** and **Export JSON…** save the list.

### Private fields

Exports leave out these fields unless you tick **Include private fields in exports**: IP address,
MAC address, serial number, HA entity, UniFi ID, uplink and notes.

Asset ID, brand, model, name, room and spec details are **not** treated as private and are always
exported.

The fields are only left out of exports. They are still saved, unprotected, in your drawing file.

## Save a copy for a client

1. On the **Devices** tab, scroll to **Copy for a client**.
2. Click **Save a client copy…** and save the new file (its name ends in `-client.opencalque`). Your own drawing is not changed.
3. Open the copy and look through it before you send it.

**Removed from the copy:** IP address, MAC address, serial number, HA entity, UniFi ID, uplink and
notes of devices, and the notes of cable runs and of their test results.

**Still in the copy:**

- object names, such as device names;
- asset ID, brand, model, status and spec source;
- every cable run: its ID, type, route, the devices and port numbers it connects, status, pathway, lengths, drops, service loop and waste;
- any cable VLAN stored in the file;
- texts, tables, pictures and other hidden document information (`meta`);
- the whole floor plan.

If a name or a text holds something private, change it in the copy.

## Limits

- **Cables do not follow devices.** If you move a device, its cable stays where it was drawn, although **From** or **To** still names the device. Select the cable and drag its end point (the round handle) onto the device's new place, or delete the run and draw it again.

  ![A camera moved away from the end of its cable, which has stayed behind](images/tech/device-moved-cable-stays.png)
- Where a cable ends on a device, a click in the middle of the symbol may pick the cable. Click towards the edge of the symbol to pick the device.
- Typing a **Rotation** for a camera whose view cone is shown turns it around the middle of the symbol and cone together, so the camera moves. Check its position afterwards, and turn cameras before you draw their cables.
- Estimated lengths come from the drawn route. They are not measurements. Measure before you buy.
- The warning that a copper cable is over 90 m is advice only. It is not a cable test.
- There are no fields in the app for point heights, switch port, VLAN, install date or test result. Use drops for heights.
- Exporting the drawing as DXF loses the cable line types (a known gap, not tried for this guide).
- Some warnings from the app's calculations appear only in English.
- **What controls what** on the Devices tab needs control links (**Object › Connect switches to lights**). This guide does not cover them.
- These steps were checked in the app's editor run in a web browser, not in the installed Windows or Linux app. Save windows look different there.
