# Energy and climate

The **History**, **HVAC estimate** and **Simulation** tabs of the HomeOS planner let you:

- import temperature, power and energy readings from a file, chart them and work out their cost;
- make a rough estimate of the heating and cooling each room needs;
- write input files for two free simulation programs, EnergyPlus and OpenFOAM, which you install yourself.

None of the calculated figures has been checked against a real building. Use them to compare ideas,
not to buy equipment.

The house, sensors and readings on this page are invented.

For moving pictures of air and temperature, see
[Airflow and thermal simulation](06-airflow-and-thermal.md).

## Open the planner

1. Open or draw your plan. The HVAC estimate and the simulations work on **rooms**: walls that close
   around a space, with a room name placed inside.
2. In the menu bar, click **HomeOS**, then **HomeOS planner**.
3. Click the tab you want. **Done** closes the window.

![The HomeOS menu open above a three-room sample plan](images/energy/open-planner.png)

## History: readings from your sensors

### Prepare a file

The app reads CSV and JSON files. The simplest CSV names the sensor, the time, the value and the unit:

```csv
entity_id,timestamp,value,unit
sensor.sample_room_temperature,2026-01-10T00:00:00.000Z,68,°F
sensor.sample_room_temperature,2026-01-10T01:00:00.000Z,68,°F
sensor.sample_room_temperature,2026-01-10T04:00:00.000Z,unavailable,°F
```

A CSV exported from Home Assistant's History page has this layout, with no unit column. This example is a
door sensor, which needs no unit:

```csv
entity_id,state,last_changed
binary_sensor.sample_door,off,2026-01-10T00:00:00.000Z
binary_sensor.sample_door,on,2026-01-10T02:00:00.000Z
binary_sensor.sample_door,unavailable,2026-01-10T04:00:00.000Z
```

Write decimals with a point. `unavailable` is kept as a gap, not as zero.

The desktop app can also read Home Assistant directly: see
[Home Assistant](04-home-assistant.md). In a browser, import a file as below.

### Import the file

1. On the **History** tab, click **Import a file…** and choose your file.

   ![The History tab before anything is imported](images/energy/history-empty.png)

2. Read the section **Check before importing**. It says how many rows can be read, how many have no
   value, and how many are duplicates or conflicts. Nothing is kept yet.
3. Set **Time zone of the file**, and **These values are** (**Measured**, **Estimated**,
   **Typed by hand** or **Not known**).
4. In **Place on the plan**, choose the room or object each sensor belongs to. A suggestion marked
   *guessed from the name* is already filled in; check it.
5. Under **Add to**, keep **A new dataset**, or choose an existing one to add the readings to it.
6. Click **Import**.

![The import check, listing three sensors, their units and places on the plan](images/energy/history-preview.png)

If the file holds numbers with no units, as a Home Assistant file of temperatures or power does, red
messages appear and those rows have a **Unit** list. Choose the unit of each one (°C, °F, W, kW, Wh,
kWh or %) before you import. The messages mention "`units`"; they mean this list.

![The same check for a Home Assistant file, after choosing °C and W](images/energy/history-units-chosen.png)

### Keep, move or delete a dataset

Datasets are stored by the app, **not inside your drawing file**. They were still there after the
page was reloaded.

- **Dataset** switches between datasets.
- **Export CSV…** and **Export JSON…** save a copy. A JSON copy imports again with its places on the plan.
- **Delete** asks for confirmation, then removes the dataset from the app. The drawing does not change.

![A stored dataset with its export and delete buttons above the chart](images/energy/history-datasets.png)

### Read the chart

1. Under **Readings**, choose a sensor in **Entity**.
2. Point at the chart to read a value. Grey bands are times with no data.
3. The table below gives **Lowest**, **Average**, **Highest**, **Readings** and **Time with no data**.

![A week of office temperature with two grey gaps](images/energy/history-readings.png)

A reading counts until the next one, for at most an hour (a day for on/off sensors). After that the
time is a gap.

### Energy and cost

For a dataset with power or energy sensors, the **Energy** section shows the total in kWh, the total for
each sensor, and a bar for each day. Paler bars are days with only part of the data, so their totals
are low.

![Energy total and one bar per day](images/energy/history-energy.png)

To price it:

1. Under **Cost**, type your **Currency** and **Price per kWh**, then press Enter.
2. Optionally add a **Charge per day**.
3. For a cheaper night rate, type **Night price per kWh**, then check **Night from** and **Night to**.

Taxes and price tiers are not counted. The tariff is not saved: the boxes are empty again after you leave
the **History** tab.

### Degree hours

For temperature sensors, **Degree hours** shows how far, and for how long, the temperature was below
**Heating base °C** or above **Cooling base °C**. The bases start at 18 and 22; change them to suit you
(the picture uses 20 and 21).

![A tariff with a night rate, its cost, and degree hours](images/energy/history-degree-hours.png)

## HVAC estimate: heating and cooling

> **This is a simplified estimate.** It has not been compared with a real building. It is not an
> airflow simulation and not a sizing calculation that meets any building code. Ask a qualified
> installer before choosing equipment.

The drawing supplies the rooms, walls, windows and heating or cooling equipment. You supply the
weather and how the rooms are used, together called a **scenario**.

### Make an estimate

1. On the **HVAC estimate** tab, click **Start an estimate**.

   ![The empty HVAC tab with the Start an estimate button](images/energy/hvac-start.png)

2. Type a **Name** for the scenario.
3. Under **1. Weather and comfort**, type **Outdoor design temperature °C** and press Enter. This is
   required. Use a cold temperature to look at heating and a hot one to look at cooling. The top of the
   tab shows it with the totals, and warns while people or equipment heat is missing. **Heating to °C** (default 20) and
   **Cooling to °C** (default 24) are the indoor temperatures you want.
4. Under **2. The building**, choose **Insulation**: **Uninsulated**, **Slightly below
   average**, **Average insulation** or **Well insulated**. Choose **Air leakage**: **Tight** (0.2 air
   changes per hour), **Average** (0.5, the default), **Somewhat leaky** (0.7), **Very leaky** (1.0) or
   **Custom**. These are rules of thumb, not a test of your home. Tick **Manufactured home or raised
   floor** if there is outdoor air under the floor. The flow simulation uses the same three choices.

   ![A new scenario with the weather, building and room fields](images/energy/hvac-inputs-empty.png)

5. Under **3. Rooms**, type **People**, **Other equipment W**, **Lighting W** and **Servers W**, and 0
   where there is none. Drawn things that state watts are already counted, and a drawn server that
   states none counts 200 W (assumed), as in the flow simulation. Type **Servers W** only to replace the
   drawn servers' figure.
6. Under **4. Equipment**, type **Capacity BTU/h** and **Airflow CFM** from the data sheets.

   ![Room loads and the capacity of a split unit filled in](images/energy/hvac-rooms-equipment.png)

**Where each number comes from** marks each value **Typed by you**, **Default assumption**,
**From the drawing**, **Measured** or **Missing**. Tick **Measured** only for values read from an
instrument. **Show all** lists every input. Check the ceiling height there: on the sample plan, which has
no levels, the estimate assumed 2,400 mm although the walls were 2,700 mm high. On a plan with a level
2,700 mm high, it took 2,700 mm from the drawing.

### Read the results

The top of the tab gives the outdoor design temperature, the cooling load, the heat loss and the installed
cooling of the whole building, and says which rooms still have no people or equipment heat.

![The totals at the top of the HVAC estimate tab, with a warning that two rooms have no people or equipment heat](images/energy/hvac-totals.png)

![Sources of the inputs, followed by heat loss and cooling load per room](images/energy/hvac-sources.png)

- **Heat loss** and **Cooling load** are given per room in BTU/h and watts.
- **≥** means at least this much: something was not given, so the real figure is higher. An enclosed space
  with no room name is left out too, and **Assumptions and what is left out** says how many there are.
- **Heating** and **Cooling** say **Enough**, **Short** or **Cannot tell**. Point at a word to see why.
- **Units against their rooms** sets each room unit against the load of the room it stands in, and a
  central unit against the rooms with supply vents. Air carried through open doors is not counted.

  ![The results per room and the table of units against their rooms](images/energy/hvac-results.png)

- **Whole building** adds up all equipment. It can say **Enough** while single rooms say **Short**.
- Click **Assumptions and what is left out** to see what the figures rest on. These notes are in English.

![The list of assumptions under the results](images/energy/hvac-assumptions.png)

Among other things, the estimate leaves out moisture, heat stored in the building, ducts and ground
losses. It treats every enclosed room as equally warm, including a garage.

### Compare scenarios and keep them

1. Click **Duplicate**. Rename the copy and change something, for example **Insulation**.
2. Under **Compare two scenarios**, choose the other one in **Compare with**. You see both results,
   the difference, and the inputs that differ.

   ![Average and well-insulated scenarios side by side](images/energy/hvac-compare.png)

3. **Save your scenarios.** They are not stored in the drawing and were lost when the app was
   reloaded. Click **Save the scenario…** (one file per scenario). **Open a scenario file…** brings one
   back.

## Simulation: EnergyPlus and OpenFOAM

These are separate free programs. The planner writes their input files. Neither program was installed
where this guide was written, so **no simulation was run**.

### Make an EnergyPlus model

1. On the **Simulation** tab, choose **Weather**:
   - **A weather file**: set the first and last day. You give an EPW weather file to EnergyPlus when
     you run it.
   - **A design day you type**: fill in every field marked *required*, and type **Latitude** and
     **Longitude**. Their boxes say *optional*, but a design day needs them unless the drawing already
     has a location.
2. Click **Make the model**.

![A winter design day filled in, with the three zones of the model](images/energy/simulation-design-day.png)

3. Check the zones, one per room, and read **Assumptions and what is left out**. Wall constructions,
   people, lighting and set points are fixed assumptions. The thickness you drew does not change them,
   and your equipment is not modelled.
4. Click **Save the epJSON…** (the input file, for EnergyPlus 25.1) and, if you like,
   **Save the assumptions…**.

If the app says **The drawing cannot be modelled yet**, fix each item listed and click
**Make the model** again. In the example below, the two inside doors reached into the outside wall;
moving them along their walls solved it. If you edit the drawing afterwards, make the model
again.

The model is kept while you visit other tabs, but the **Weather** choice and the fields under it go back
to their starting values. Set them again before you make the model a second time.

![A list of doors that stop the model from being made](images/energy/simulation-cannot-model.png)

### Run EnergyPlus

**Desktop app.** After making the model, go to **Run EnergyPlus**, click **Choose EnergyPlus…** and pick
the installed program. For a weather-file model, also click **Choose a weather file…**. Then click
**Run EnergyPlus**. A file that is not EnergyPlus is refused. An actual run was not tried.

![The Run EnergyPlus section of the desktop app before a program is chosen](images/energy/desktop-run-energyplus.png)

**Browser.** Run the saved file in EnergyPlus yourself with its option `-r`, which produces
`eplusout.csv`.

### Look at results

1. Click **Make the model** first, so zones can be matched to rooms.
2. Under **EnergyPlus results**, click **Import results CSV…** and choose `eplusout.csv`.

The table shows each room's lowest and highest temperature and the heat delivered or removed. Heat
delivered is not the electricity or fuel you pay for.

![Results per room](images/energy/simulation-results.png)

To compare with your sensors, import a temperature history first. Then, under **Measured against
predicted**, choose **Zone**, **Dataset** and **Measured by**, and set **Year of the results** and
**Time zone** to match the readings.

![Measured and predicted office temperature on one chart](images/energy/simulation-compare.png)

The figures in these two pictures come from a results file written by hand to try the screen. They
are not EnergyPlus output.

### Write an OpenFOAM case (airflow in one room)

This works for one empty rectangular room with one air supply and one return.

1. Under **Airflow in one room (OpenFOAM)**, choose the **Room** and type the **Room height**.
2. For **Supply** and **Return**, choose the wall and give the opening's position, width, height above
   the floor and height. **From the wall's end** is measured from the left end of the top and bottom
   walls, and from the top end of the left and right walls, as seen on the plan.
3. Type **Supply airflow**, its **Airflow unit** and **Supply air °C**.

   ![Room height, supply and return filled in](images/energy/openfoam-openings.png)

4. Under **Heat through each surface**, choose **No heat flow**, **Fixed temperature (°C)** or
   **Heat put in (W)** for every surface. **Set the rest to no heat flow** fills the ones left.
5. Click **Save the case as a zip…**. Missing values are listed in red; the list stays until you click
   the button again.

![Heat settings for the six surfaces and the save button](images/energy/openfoam-heat.png)

Your OpenFOAM entries are not kept: leaving the **Simulation** tab or closing the planner empties them.

The zip holds a `README.txt` with the commands to run, an `assumptions.txt`, the case files and, from 3.1.0,
an `input.json` with what you typed. After solving the case, you can view it in the
[Flow simulation](06-airflow-and-thermal.md) window (not tried). The
room is treated as empty. Before you trust any result, check that the run converged and that the
air flowing in equals the air flowing out.

## Limits

- **Not validated.** The HVAC estimate and the EnergyPlus model have not been compared with a real
  building. OpenFOAM cases have only been tried by the developers on one small rectangular room, with
  no check that a finer grid gives the same answer, and some cases do not converge.
- **Not run for this guide:** EnergyPlus and OpenFOAM themselves.
- **Home Assistant** direct reading has only been tried against a stand-in server, not a real one.
- On these tabs, temperatures are typed and shown in °C only. °F readings in a file are converted to °C.
  The [Flow simulation](06-airflow-and-thermal.md) window can show °F.
- Some warnings and technical notes are in English only, and use internal wording.
- Scenarios are lost when the app is reloaded or closed, unless you save them.
- The energy tariff and the OpenFOAM and weather fields are lost when you switch tabs.
- Screenshots were taken in the browser editor, except the one labelled desktop app, on Linux. Nothing
  on this page was tried on real Windows.
