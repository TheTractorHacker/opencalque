# Getting started and drawing a plan

This page takes you from installing HomeOS Planner to a furnished, dimensioned plan that you can save, print and export. The example is an invented two-room cottage, 24' × 18'.

The full list of tools and shortcuts is in [the editor guide](../../GUIDE.md). It still uses the name OpenCalque, the program HomeOS Planner is based on.

## Install and start

1. Open the [latest release](https://github.com/TheTractorHacker/opencalque/releases/latest).
2. Download one file. Version 3.0.0 offers:
   - **Windows installer**: `HomeOS-Planner-3.0.0-windows-setup.exe`
   - **Windows portable** (runs without installing): `HomeOS-Planner-3.0.0-windows-portable.exe`
   - **Linux**: `HomeOS-Planner-3.0.0-linux-x86_64.AppImage`
3. The builds are not signed, so your system may warn you the first time:
   - **Windows**: choose **More info**, then **Run anyway**.
   - **Linux**: make the file executable (`chmod +x HomeOS-Planner-*.AppImage`), then run it. AppImages need FUSE 2 (`sudo apt install libfuse2t64` on recent Ubuntu). If the app closes at once on Ubuntu 24.04 or later, start it with `--no-sandbox`.

Version 3.0.0 has no macOS download. Version 3.1.0, which adds the
[Flow simulation](06-airflow-and-thermal.md), has none either.

## The welcome window

![The welcome window with New drawing, Open a drawing, Start with an example, Language, Unit and the checkbox to show it at start](images/drawing/welcome.png)

- **New drawing** starts an empty page.
- **Open a drawing…** opens a file from your computer. The desktop app also lists recent drawings here.
- **Start with an example** lists **A flat**, **A house** and **An office**.
- **Language** and **Unit** can be set here.
- Untick **Show this window when the app starts** to skip it. **Preferences → Welcome window** brings it back.

## Choose feet and inches, or metric

1. Choose **Preferences → Preferences** (`Ctrl+,`).
2. Under **Units**, open **Unit**. The choices are **Millimetres**, **Centimetres**, **Metres**, **Inches**, **Feet** and **Feet and inches**.
3. Choose **Done**.

![The Preferences window with the Unit list open](images/drawing/preferences-units.png)

You can always type another unit after a number, such as `350 cm`. Room areas are shown in ft² for feet or inches, and in m² otherwise.

Dimensions you have already drawn keep their own unit. To change them, select them (`Ctrl`+click in the **Structure** panel selects several), then pick a **Unit** under **Text** in **Properties**.

![Two selected dimensions with the Unit list open in Properties](images/drawing/dimension-unit.png)

![The same plan in metres: dimensions 7.52 and 5.69, room areas in square metres](images/drawing/metric-plan.png)

## Draw the walls

1. Press `W` (**Wall** in the toolbar under the drawing).
2. Click where the first corner goes. Press `-` or `+`, or turn the mouse wheel, if you need to zoom first.
3. Move the pointer in the direction of the wall, type its length (for example `24'`), and press `Enter`. You can also just click the next corner.
4. Repeat for the other walls, then click the first corner again to close the outline. A room appears inside it.
5. For an inside wall, press `W` again, click one end and then the other. Press `Esc` to stop.

![A wall being drawn with the length 24 feet typed in the bar above the toolbar](images/drawing/wall-typed-length.png)

A typed length is measured along the middle of the wall. So a house drawn with 24' walls of the default thickness (7 7/8") measures 24' 7 7/8" outside.

Press `Shift+1` at any time to fit the whole drawing in the window.

## Add doors and windows

1. Click **Door** in the toolbar. For a window, click the small arrow beside it and choose **Window**.
2. Move over a wall and click. The opening cuts the wall and follows its angle.
3. Press `Esc` when you have finished.

The toolbar button keeps the last one you chose. To place a door after a window, open the small arrow again and choose **Door**.

![The door button's list with Door, Window and Roof](images/drawing/door-window-menu.png)

To change one, select it. In **Properties** you can set its width and height, and for a door its **Type**, **Hinge**, **Open angle** and **Other side**. `Shift+Space` moves the hinge to the other side. A selected door also shows blue arrows for its swing and temporary dimensions for its position.

![A selected door with its temporary dimensions and its Properties](images/drawing/door-selected.png)

## Name rooms and read areas

Each enclosed space got a room with its area when you closed the walls. If a space has none, press `A` and click inside it.

1. Click the room's name on the drawing.
2. In **Properties**, type a new **Name** and press `Enter`.
3. Under **Shown under the name**, choose whether to show **Area**, **Perimeter** and **Length × width**.

![The room named Living room selected, with its Properties](images/drawing/room-selected.png)

## Add furniture

1. Click the **Object library** button (the books) in the toolbar.
2. Pick a section on the left, or type in the search box.
3. Click an object, then click on the drawing. Near a wall, furniture that belongs against walls turns to fit it.
4. Press `R` before clicking to rotate it. Press `Esc` when done.

![The object library with living room and dining room furniture](images/drawing/object-library.png)

![The cottage with a sofa, television, double bed and wardrobe](images/drawing/furnished-plan.png)

The library also holds the cabling, network, security and smart home symbols.

## Add dimensions

1. Press `D`.
2. Click the two points to measure between, such as two outside corners.
3. Click where the dimension line should sit.
4. **Press `Esc` before starting an unrelated dimension.** Otherwise your next click continues a chain from the last one.

![The plan with an overall width and depth dimension](images/drawing/dimensions.png)

## Select, move and undo

- Press `V` for the select tool, then click an object. Drag a piece of furniture to move it.
- Drag on empty space to select with a box. To the right it takes only what is wholly inside; to the left it takes everything it touches.
- While an object is selected, click one of the grey temporary dimensions, type a distance and press `Enter` to place it exactly.
- `Ctrl+Z` undoes, `Ctrl+Shift+Z` redoes, `Ctrl+D` duplicates, `Delete` removes.
- `Ctrl+K` lists every command.

![The double bed after being dragged, with its distances to the walls](images/drawing/bed-moved.png)

## Use layers

Layers let you hide groups of objects, for example all furniture.

1. In the **Layers** panel, click **+** (**Add layer**).
2. Double-click the new layer's name, type `Furniture` and press `Enter`.
3. Select the furniture (`Ctrl`+click each one in **Structure**).
4. In **Properties**, open **Layer** and choose **Furniture**.
5. Click the eye beside the layer to hide or show it.

![The furniture layer hidden: walls, openings, rooms and dimensions remain, the furniture is gone](images/drawing/layer-hidden.png)

## See it in 3D

Click **3D** at the top right of the drawing, or press `F3`. Drag to turn the view. The buttons below are for turning, panning, zooming and fitting it. Press `F3` again, or click **2D**, to return.

![The cottage in 3D with its walls, doors, windows and furniture](images/drawing/view-3d.png)

## Put the plan on a sheet

A **paper** is a sheet laid over the plan. It sets what prints, and at what scale.

1. Press `F` (the paper tool).
2. Click one corner outside the plan, move to the opposite corner and click.
3. Press `V`, then click the paper's name. In **Properties**, set **Format** (for example **A4**) and **Scale** (for example `50` for 1:50).
4. Drag the paper by its name so that the plan sits inside it.

![An A4 paper at 1:50 around the plan, with its Properties](images/drawing/sheet-selected.png)

For US paper sizes, set **Sheet sizes** to ARCH or ANSI in **Preferences**.

To fill in the title block, choose **File → Drawing settings** and type the **Project**, **Client**, **Address** and **Author**.

![The title block showing the project name Demo cottage](images/drawing/title-block.png)

## Save and open

These steps are for the desktop app.

1. Choose **File → Save** (`Ctrl+S`). For a new drawing, choose a name and folder. Drawings are `.opencalque` files.
2. **File → Save automatically** is on by default: once a drawing has a file, each change is saved a moment later. Untick it if you want to save by hand.
3. To open a drawing, choose **File → Open…** (`Ctrl+O`).

With automatic saving off, a dot marks unsaved changes and closing the window asks what to do.

![The question Save the changes? with Cancel, Don't save and Save](images/drawing/save-changes-question.png)

OpenCalque also uses `.opencalque` files. If both apps are installed, check which one opens when you double-click a drawing.

## Export

A PDF needs a paper (see [Put the plan on a sheet](#put-the-plan-on-a-sheet)). Without one, the export window says `Add a paper first (F)` and you cannot go on.

1. Choose **File → Export…** (`Ctrl+P`).
2. Pick a format and choose **Next**. For a PDF, choose **Next** again after picking the sheets.

   | Format | What you get | What you choose |
   | --- | --- | --- |
   | **PDF** | Your sheets at true size and scale | The sheets, then **Colours** (Colour, Greys or Black lines) |
   | **SVG** | A sharp picture at any size | A page or sheets |
   | **PNG** | A picture to send | A page or sheets |
   | **DXF** | Lines and text for other CAD programs | A page |
   | **CSV** | Room areas, walls, doors, windows and object counts | A page, and an optional wall height |

3. Choose **Export…** and pick where to save the file.

![The export window with PDF, SVG, PNG, DXF and CSV](images/drawing/export-formats.png)

## Limits

- **How this page was checked.** The steps were tried on Linux, in the editor in a browser, and saving and export in the desktop app built from the same source. The downloaded installer, portable file and AppImage were not run. Version 3.0.0 has not been tested on real Windows.
- The label above a selected paper shows the scale wrongly (for example `1:1 15/16"` or `1:0.05` instead of 1:50). The **Scale** box, the title block and the PDF are correct.
- Room areas in the CSV file can differ slightly from the plan (233.25 ft² against 233.30 ft² for the living room here).
- The name at the top of the window and in the title block can stay **Untitled** after you save under another name. Set **Project** in **Drawing settings** to name your sheets.
- With feet and inches selected, the round coffee table in the object library still shows its size as `Ø 900` (millimetres).
- In a DXF file imported back into HomeOS Planner, the plan returns as lines and text rather than walls, rooms and furniture, and the dimensions read in millimetres. The DXF was not tried in another CAD program. DXF export also loses cable line types.
- The PDF was checked on screen, not printed on paper.
- Elevations, sections, roofs, stairs, tracing a scanned plan and the Assistant are not covered here; see [the editor guide](../../GUIDE.md).
