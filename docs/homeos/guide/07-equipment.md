# Racks, window air conditioners and equipment

New in version 3.2.0. The rooms, devices and figures on this page are invented. The pictures are from a
development build of the web app in a browser on Linux, with graphics drawn in software.

- [Symbols on the plan](#symbols-on-the-plan)
- [Fill a rack](#fill-a-rack)
- [Put a window air conditioner in a window](#put-a-window-air-conditioner-in-a-window)
- [Set the louvres](#set-the-louvres)
- [See the heat in the flow simulation](#see-the-heat-in-the-flow-simulation)
- [Drawings made before 3.2.0](#drawings-made-before-320)

## Symbols on the plan

Place equipment from the **Object library** as in [chapter 2](02-devices-and-cables.md).

![A plan with a window air conditioner in its window, a rack, servers, network gear, a ceiling fan, vents, cameras and heating and cooling units](images/equipment/01-plan-symbols.png)

## Place equipment from the palette

Press **Equipment** at the top left of the drawing (or in the toolbar, **HomeOS › Equipment palette**,
or the right-click menu of the plan). The palette takes a column beside the drawing. The devices are
listed by what they do, each with its picture, the ones used last first; the magnifier searches them, and Enter takes the first found. Click one,
then click on the plan once for each you want; Esc ends. A window air conditioner held anywhere over
a window lights it and sits on its sill.

![The equipment palette beside a plan, a window air conditioner being placed in a window](images/equipment/09-palette.png)

## Fill a rack

1. Place an **Equipment rack** and select it. Its **Width**, **Depth**, **Rack units** and **Style** (open
   frame, enclosed cabinet or wall cabinet) are in Properties.
2. Under **In the rack**, choose from **Add**: it goes to the lowest free unit. Click an empty unit first to
   add it there.
3. Drag a device in the front view to another unit, or use its arrows. The cross removes it from the drawing.

![The front view of a rack in Properties with three servers, a UPS and a network switch](images/equipment/02-rack-front.png)

You can also drag a device from the plan onto a rack. Moving the rack takes its devices along; dragging a
device out takes it off the rack. A click on the plan where the gear is selects the rack. **Duplicate**
(Ctrl+D) sets a copy of the rack beside it, gear and all.

![A filled open-frame rack in 3D](images/equipment/03-rack-3d.png)

A **Wall cabinet** does not attach to walls by itself: place it against the wall and set its height above
the floor.

## Put a window air conditioner in a window

1. Draw the window first.
2. Drag a **Window air conditioner** onto it, or select the unit and choose the window under
   **Put in window**.

It sits on the sill, faces the room and reaches out through the wall. It follows the window when the window
moves. **Turn around** (or Shift+Space) faces it the other way. **Depth inside the room** says how far it
sticks in. A unit in a window but not on its sill says so in Properties, with **Sit on the sill**.
Out of every wall, it cools nothing on balance: its heat stays in the room, and Properties says so.

A window with a unit in it is shown with its sash raised to the top of the unit and a panel either side.
A unit turned the wrong way round (front outdoors) heats the room, and both Properties and the flow
simulation say so.

## Set the louvres

**Louvres up or down** and **Louvres left or right** have sliders. The outlet is at the top of the unit and
the intake is below it.

| Up 40 degrees, turned left | Down 5 degrees, turned right |
| --- | --- |
| ![The unit with its louvres tilted up](images/equipment/05-window-3d-up.png) | ![The unit with its louvres nearly level](images/equipment/06-window-3d-down.png) |

The same two settings in the flow simulation, seen from the side:

![Cold air thrown up towards the ceiling before it falls](images/equipment/07-window-flow-up.png)

![Cold air blown low across the room](images/equipment/08-window-flow-down.png)

The starting angle (20 degrees up) is an assumption, not a figure of any product.

## Room fans

The palette's **Fans** hold a pedestal fan, a desk fan, a tower fan and a box fan, besides the ceiling fan.
Place as many as you have. In Properties each has:

- **On** and **Speed** (Low, Medium, High). The plan shows arrows only for a fan that is on.
- **CFM at full speed**: its airflow. Leave 0 if you do not know it; the flow simulation then assumes
  1800 CFM for a pedestal fan, 800 for a desk fan, 450 for a tower fan and 2000 for a box fan.
- **Height** (pedestal, desk and tower), **Blade diameter** or **Size**, and **Tilt up or down** (not the tower).
- **Oscillate** and its angle (not the box fan).

A desk fan stands on the floor until you set its **Height above floor** to the height of the desk. The front of a
fan is the side it blows from: turn the object to aim it.

In the flow window, under **Scenario**, each fan has a box to switch it on or off, and opens to its speed,
its airflow and its oscillation. In the simulation:

- Each pushes the air at its blades (a tower at its slot), the way it faces. Medium is taken as 75% of the
  full airflow and Low as 55% (assumed). Blades, guard and stand do not block the air, and swirl is not modelled.
- An oscillating fan is **not** swung in time, which a steady preview cannot show. Its push is averaged over the
  arc, so the colours and arrows are the average air, not the air at one moment. The drawn head and the particles
  born at it turn (once in 12 seconds, assumed) only to show that it sweeps.
- Nothing about room fans has been checked against measurements.

## See the heat in the flow simulation

1. On each server or other network gear, enter its **Watts**: on the device, or for everything in a rack
   in the list under the rack's front view. A server with no watts is taken to draw 200 W (assumed, no
   product's figure); other gear without watts gives no heat. **CFM** and **Airflow direction** are its
   fans; leave CFM at 0 if you do not know it.
2. Open **HomeOS**, then **Flow simulation**, choose the room and click **Run**
   ([chapter 6](06-airflow-and-thermal.md)).
3. Set **Colour by** to **Temperature** and click **Side**.

![Warm air leaving the back of the rack and rising up the wall](images/equipment/04-rack-flow-side.png)

Open **Read from the drawing** to check every figure taken or assumed:

- With no CFM stated, airflow is worked out from the watts at a 12 K temperature rise (assumed).
- All of a device's watts become heat in the room, UPS and PoE watts included.
- A window unit with no figures blows 300 CFM at 13 °C (assumed).
- The hose of a portable unit takes its heat outdoors; the air it pulls into the house to make up for it is
  not modelled. Set **Exhaust** to **Into the room** to see it without the hose.
- Rack frames and device cases do not block the air; only the intakes and exhausts act on it.
- Louvres changed inside the flow window turn the jet, but not the blades of the drawn unit.

This is still an unvalidated preview. Do not size cooling by it. The heating and cooling estimate of
[chapter 3](03-energy-and-climate.md) counts drawn equipment too: what states
watts, and 200 W (assumed) for a drawn server that states none; type Servers W there only to replace the
drawn servers' figure. It treats every window unit as cooling.

## Drawings made before 3.2.0

They open as before, with these differences:

- A window unit against a wall now reaches through it. One that stands in a window keeps its old height:
  select it and press **Sit on the sill** in Properties (**Sit all** of them at once when there are several).
- Wall devices stand higher in 3D: they were drawn too low.
