# Airflow and thermal simulation

**Flow simulation** shows how air is likely to move and how warm it is likely to be, in one room or in a
whole storey, using the walls, doors and equipment of your drawing.

> **This is an unvalidated preview, not an engineering calculation.** It has never been compared with a
> real room. Do not size or place equipment by it. Use it to compare ideas.

New in version 3.1.0; the 3.0.0 download does not have this window.

The house, sensors, readings and prices on this page are invented. The pictures are of 3.2.0, from a development
build of the desktop app on Linux, with graphics drawn in software, and Home Assistant was a stand-in
server. **Windows and NVIDIA graphics cards have not been tried.**

- [Open it and run it](#open-it-and-run-it)
- [One room or the whole house](#one-room-or-the-whole-house)
- [The views](#the-views)
- [What the colours and marks mean](#what-the-colours-and-marks-mean)
- [Scenarios: what if](#scenarios-what-if)
- [Home Assistant and history](#home-assistant-and-history)
- [Analytics](#analytics)
- [What is unavailable](#what-is-unavailable)
- [How far to trust it](#how-far-to-trust-it)
- [Try it on your PC](#try-it-on-your-pc)

## Open it and run it

1. Open your plan. It needs at least one room: walls that close around a space, with a room name inside.
2. In the menu bar, click **HomeOS**, then **Flow simulation**.

   ![The HomeOS menu with Flow simulation, above an invented three-room house](images/airflow/01-menu.png)

3. Choose the **Space**: a room, **Whole house**, or **Sample room** (a made-up room to play with).
4. Click **Run**. The air builds up while you watch, and the line beside the button counts the seconds of
   air worked out.

The run ends by itself when the air has **settled**, or after 900 seconds of air. Some rooms, often those
with a fan, a heater or a cold jet, never settle. **Pause solving** holds the calculation and **Stop**
ends it. The pause button under the picture only freezes the animation; **1×** beside it sets its speed.

The seconds are not how long your room would take to warm up or cool down. The calculation reaches the
temperature much faster than real air would.

Drag in the picture to turn it. The wheel zooms. **Isometric**, **Top**, **Front** and **Side** jump to
fixed views.

### What is taken from your drawing

Open **Read from the drawing** to see every figure the app took or assumed. Check it before you trust a
picture. These notes are in English only.

![The notes under Read from the drawing: ceiling height, fan speed, supply air and surface temperature](images/airflow/34-read-from-drawing.png)

It reads supply and return vents, air conditioners, ceiling fans, room fans
([chapter 7](07-equipment.md)), space heaters, the central air handler,
and objects with a power in watts, such as a server. A heater with an airflow figure blows; one without
only gives off heat. From 3.2.0, servers and network gear draw air in and blow it out, and window units have
louvres: see [chapter 7](07-equipment.md).

Under **Room setup** you can change the ceiling height, cell size, starting temperature and the heat
passing through the surfaces. In one room you can also add, move or remove supplies, returns, fans and
heat sources. Smaller cells show more detail and take much longer. These changes are not written into
your drawing.

![Room setup with cell size, supplies, returns, fans and heat sources](images/airflow/35-room-setup.png)



## One room or the whole house

In **one room**, every door and window is shut.

In **Whole house** (one storey), tick a door under **Open doors**, or press it in the picture, to let air
through it. Green doors are open, amber ones shut. Inside doors
start shut. Windows and outside doors stay shut, and there are no stairwells.

Both doors shut, seen from above. The rooms do not mix:

![Top view of the house with both inside doors shut](images/airflow/14-house-doors-shut.png)

Both doors open:

![Top view of the house with both inside doors open](images/airflow/15-house-doors-open.png)

The automatic colour scales of these two pictures differ (look at the legends). To compare by eye, type
the same **Scale from** and **Scale to** for both.

If a room has a supply and no return, the app assumes a way out (under a shut door, or low on a far wall)
and says so under **What is assumed**. The air does not travel on into the next room.

## The views

Choose one under **Visualization**, or tick several boxes under **Layers** to combine them. All of them
show the same calculated air.

| View | One room | Whole house |
| --- | --- | --- |
| **Live particles** (with a temperature sheet): dots carried by the air, with short tails | ![Particles in one room](images/airflow/02-room-particles.png) | ![Particles in the house](images/airflow/16-house-particles.png) |
| **Streamlines**: the paths the air follows at this moment | ![Streamlines in one room](images/airflow/03-room-streamlines.png) | ![Streamlines in the house](images/airflow/17-house-streamlines.png) |
| **Thermal heatmap**: temperature on a flat sheet at the height you choose | ![Temperature sheet in one room](images/airflow/04-room-heatmap.png) | ![Temperature sheet in the house](images/airflow/18-house-heatmap.png) |
| **Velocity vectors**: arrows showing direction, coloured by the quantity chosen | ![Arrows in one room](images/airflow/05-room-vectors.png) | ![Arrows in the house](images/airflow/19-house-vectors.png) |
| **Stagnation map**: where the air is still, calm or draughty | ![Stagnation map of one room](images/airflow/06-room-stagnation.png) | ![Stagnation map of the house](images/airflow/20-house-stagnation.png) |
| **Cross-section**: a slice you can move | ![Flat slice through one room](images/airflow/07-room-section.png) | ![Upright slice through the house](images/airflow/21-house-section.png) |

Click a picture to see it full size.

A cross-section can be **Horizontal** or upright in either direction. Move it with its slider or by
dragging a white knob in the picture.

![An upright slice through one room, coloured by temperature](images/airflow/08-room-section-upright.png)

Layers combined, here the stagnation map with arrows:

![The stagnation map and velocity vectors shown together](images/airflow/12-room-combined.png)

The other camera views:

| Top | Front | Side |
| --- | --- | --- |
| ![The room from above](images/airflow/10-room-top.png) | ![The room from the front](images/airflow/36-room-front.png) | ![The room from the side](images/airflow/11-room-side.png) |

Under **Camera and room** you can show one room of the house alone, make walls clear or solid, show the
floor and ceiling, and hide equipment. Walls are drawn at their thickness; **Clear towards you** lowers
those between you and a room. The view stays above the floor unless **Look from underneath** is ticked. Hiding only changes the picture; the air is still calculated with
it.

![Only the Study shown, with the Camera and room choices](images/airflow/23-house-one-room-shown.png)

Each view has its own controls: particle **Density**, **Size**, **Opacity**, **Trail length** and
**Turbulent spread (modelled)**; heatmap **Opacity** and **Height** (with floor, occupied and ceiling
levels); arrow **Spacing**; and the stagnation limits. **Quality** (**Low**, **Standard**, **High**) and
**Temperatures in** (°C or °F) are under **Graphics and units**. The app remembers these choices.

**Save a picture…** and **Record a clip** save what you see. They were not pressed while writing this page;
saving a picture is covered by an automated browser test, recording a clip is not.

## What the colours and marks mean

The legend in the picture always gives the scale and unit. When particles show speed over a temperature
sheet, there are two legends.

| Colour by | Low to high | What the value is |
| --- | --- | --- |
| **Speed** | blue, cyan, green, yellow, orange-red | How fast the air moves, m/s (ft/min when the drawing is in feet) |
| **Temperature** | blue, pale grey, orange, red | Air temperature, °C or °F |
| **Pressure** | purple, pale grey (zero), green | Pressure relative to the rest of the same air space, Pa. Not your room's air pressure |
| **Air age** | near white, teal, blue, purple, pink | Seconds since a supply or unit blew that air. It is **not** the age of fresh air. Grey means no age |

The automatic scale leaves out the most extreme 1 % of values, so a scale end marked **≤** or **≥** means
some air is beyond it.

![Arrows coloured by relative pressure](images/airflow/09-room-pressure.png)

![Arrows coloured by air age in the whole house](images/airflow/22-house-air-age.png)

**Stagnation map:**

| Colour | Meaning |
| --- | --- |
| Purple | **Stagnant**: slower than 0.05 m/s |
| Green | **Calm**: between the two limits |
| Orange | **Draughty**: faster than 0.2 m/s |

You can change both limits and the height of the **occupied zone** (1,800 mm at first). They are limits
chosen in the app, not the verdict of a comfort standard.

**Marks in the picture:**

| Mark | Meaning |
| --- | --- |
| Light blue plate | Air supply |
| Pink plate | Air return |
| Lavender blades | Fan |
| Orange box | Heat source, such as a heater or server |
| Amber door / green door | Shut door / open door |
| **▲** and **▼** with a number | Warmest and coldest spot at the heatmap's height |
| A plain number on a line | A sensor's reading |

## Scenarios: what if

Nothing here switches anything in your home.

Under **Equipment state**, choose:

| Choice | What it does |
| --- | --- |
| **As drawn** | Everything on; air conditioners cool |
| **Home Assistant now** | The states read from Home Assistant (desktop app) |
| **From imported history** | The states at a moment of an imported history |
| **Heating** | Air units heat, heaters on |
| **Cooling** | Air units cool, heaters off |
| **Passive circulation** | Air units, fans and blowing heaters off. Other heat, such as a server, stays |

Under **The building**, **Insulation**, **Air leakage** and **Manufactured home or raised floor** are
the HVAC estimate's own. With an outdoor temperature (the HVAC scenario's, unless you type another),
leaking air is worked out as heat gained or lost evenly in every room. It is not a draught: no air is
seen coming through cracks.

You can also set the **Indoor** and **Outdoor temperature**, turn all ceiling fans to **Summer** (blowing
down) or **Winter** (up), open doors, switch each item on or off, and open an item to change its mode,
capacity, airflow, fan speed, power or efficiency. **Undo my changes** puts them back.

![A heating what-if with the outdoor temperature typed and the bedroom unit opened](images/airflow/27-scenario-heating.png)

A small label says where a value came from:

| Label | Meaning |
| --- | --- |
| **Measured** | Read from Home Assistant or a history |
| **Configured** | Entered on the object in the drawing |
| **Estimated** | Assumed or worked out by the app |
| **Entered** | Typed by you in this window |
| **Simulated** | Calculated by this simulation |

There is **no thermostat**: whatever is on runs all the time. In the invented heating run below, with 900 W
of heater, a server and a heating unit all on, the rooms averaged about 85 to 89 °F.

![The house in the heating what-if, coloured by temperature in °F](images/airflow/28-house-heating-fahrenheit.png)

**Keep this scenario** adds it to the scenarios of the **HVAC estimate** tab. Save it to a file there, or
it is lost when the app closes.

### Compare two runs

1. After a run, click **Keep as A**.
2. Change something and click **Run** again.
3. Switch with **Show A** and **Show B**, and open **Analytics** for the **Comparison** table.

![The comparison table of the house with doors shut (A) and open (B)](images/airflow/25-house-compare.png)

Run A here was stopped before it settled, so part of the difference may be the run, not the doors. These
are differences between two model runs, not promised savings.

## Home Assistant and history

Connect and sync first, as in [Home Assistant](04-home-assistant.md). The app only reads; during this
test the stand-in server received read requests (GET) only.

In the desktop app, the **Home Assistant** button at the top of the window opens the connection, with the
steps to make an access token.

The app ties an entity to something in your plan when the object names it (its Home Assistant entity) or
when you place it on the plan in the **History** tab. A door sensor can open or shut its door.

**Home Assistant now** (desktop app only):

![Home Assistant now, with Measured labels and an outdoor temperature from a weather entity](images/airflow/30-home-assistant-now.png)

(Taken before **Run**: the air shown is still that of the run before.)

- Click **Read again** to refresh. Choose the **Outdoor sensor** yourself.
- The indoor temperature comes only from a sensor placed in a room, a drawn climate sensor or a
  thermostat. Several are averaged and marked **Estimated**. Readings that are not used are listed under
  **Not used**, with the reason.
- Only a few attributes are read (such as current and set temperature, fan percentage and direction).

**From imported history** works in the browser too, with an imported file. Drag **Instant of the history**,
then **Run**. **Solve a playback** works out 3, 6 or 12 moments one after another.

![A playback of three moments with its two sliders](images/airflow/33-history-playback.png)

Each moment is a separate steady state. How the air changed between them is not simulated. History keeps no
attributes, so a thermostat gives only its mode. A moment is stopped after 120 seconds of air and may say
**not settled**.

## Analytics

Click **Analytics** under the picture.

![Figures of the simulated air in one room](images/airflow/13-room-analytics.png)

![Figures of the house, room by room](images/airflow/24-house-analytics.png)

| Figure | Meaning |
| --- | --- |
| Average, lowest, highest temperature | Of the simulated air. The lowest is often the air right at a supply |
| Ceiling less floor | How much warmer the top is than the bottom |
| Stagnant / draughty, occupied zone | Share of the air below the occupied height, by your limits |
| Average air age | See above; may cover only part of the air, and says so |
| Heat put in by supplies | Negative means heat taken out |
| Heat through surfaces | Heat from walls, floor and ceiling into the air; negative means out of it |
| Heat of sources | Heaters, servers and the like |

**Sensors** puts each reading beside the simulated air at that place. Type the **Sensor height above the
floor** if the drawing has none. The readings also set the starting temperature, so this is **not an
independent check**. Here one sensor reads 26.5 °C where the simulation has 17.7 °C.

![The sensor table with readings and simulated values](images/airflow/31-sensors.png)

**Heat loss and gain** is the [HVAC estimate](03-energy-and-climate.md#hvac-estimate-heating-and-cooling),
not the airflow. It needs an outdoor temperature. **≥** means at least this much.

![Heat loss per room for an outdoor temperature of -5 °C](images/airflow/29-heat-loss-energy.png)

**Energy, runtime and cost** uses the rated power of what was on and, with an imported history, the energy
and hours it shows. Type **Price per kWh** and **Currency** for a cost. An item with no known power is
counted as left out.

![Rated draw, energy of the history, cost and equipment runtime](images/airflow/32-energy-runtime-cost.png)

## What is unavailable

Something that cannot be worked out is shown as unavailable, never filled in.

![Pressure and air age marked unavailable before a run](images/airflow/26-unavailable.png)

- **Pressure** before a run, and **air age** until the air has settled or 90 seconds of air have passed,
  or where no supply blows.
- **Humidity** in the air: there is no moisture model. Measured humidity is listed only.
- Open windows, outside doors, wind, draughts through gaps, sun.
- More than one storey.
- People and furniture as obstacles or heat (unless you add a heat source).
- How fast a room warms or cools.
- Thermostat control, and real performance of equipment in different weather.
- Heat loss without an outdoor temperature; energy and runtime without a history.
- **Home Assistant now** in the browser.

The window can also show an **OpenFOAM** case you solved yourself (**Load OpenFOAM results…**, with the `U`
and `T` files and `input.json`). This was not tried for this page.

## How far to trust it

Good for **where the air goes and roughly how fast**. Not for a velocity, temperature or comfort figure
anyone decides by.

- Against published reference cases and formulas, jets were mostly within about a third. Small or narrow
  openings on coarse cells were worse, up to about half.
- Plumes over heaters, falling cold air, ceiling fans and heat through walls were **not checked at all**.
- A whole house was **not checked** against any reference.
- Walls, openings and devices are rounded to cubic cells (100 to 200 mm is typical).

The test cases and error figures are in [ARCHITECTURE.md](../../ARCHITECTURE.md) (section "How far to trust
it"). **What is assumed**, in the window, lists the assumptions of your own run.

## Try it on your PC

**Nothing here has been run on Windows, on an RTX 4070 Super or on an RTX 4050.** Frame rate is unknown.

1. **Get version 3.2.0** from the [releases page](https://github.com/TheTractorHacker/opencalque/releases): take
   `HomeOS-Planner-3.2.0-windows-setup.exe`. Use the installer for this test, not the portable file.
2. **Choose the fast graphics processor** (laptop):
   - Open **Settings > System > Display > Graphics**.
   - Add **HomeOS Planner** (the installed program; right-click its Start menu shortcut and choose **Open
     file location** to find it). If you use the browser editor, add your browser instead.
   - Choose **Options > High performance > Save**, then close and reopen the program.

   The desktop app also asks for the fast processor by itself. Neither was tried. Menu names differ between
   Windows versions.
3. **Plug the laptop in** and use a high-performance power mode.
4. Open a plan, then **HomeOS > Flow simulation**, **Whole house**, **Run**.
5. In **Task Manager > Processes**, add the **GPU engine** column and check that HomeOS Planner uses the
   NVIDIA card (**Performance** shows which number that is).
6. Check:
   - [ ] Particles move smoothly while you turn and zoom the picture.
   - [ ] **Particles > Density** at 30,000: still smooth? Is there a line **Drawing … of …** under the
     slider? (It means particles were reduced.)
   - [ ] Every entry of **Visualization** shows something, with no black picture or error.
   - [ ] Particles do not pass through walls or shut doors.
   - [ ] Opening a door changes the air after **Run**.
   - [ ] **Quality: High** works; note how long the run takes.
   - [ ] **Save a picture…** and **Record a clip** give files that open.
   - [ ] Closing and reopening the window a few times does not slow the app down.
7. If something fails, note the Windows version, graphics card, driver version and what you chose.
