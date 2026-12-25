// The Indoor Planner user manual, shown in the app (Export › User manual) and
// downloadable as one HTML page. Plain text with a few marks, read by
// UserManual.jsx:
//   a line starting "- "   a bullet
//   a line starting "1. "  a numbered step (any number)
//   a line starting "> "   a tip box
//   **text**               bold (button and tab names)
// A chapter with `workspace` shows only in that kind of project unless
// "All chapters" is chosen.

export const MANUAL_TITLE = "Indoor Planner — User manual";

export const MANUAL = [
  {
    id: "start",
    title: "Getting started",
    sections: [
      {
        title: "What Indoor Planner does",
        body: `Indoor Planner is used to design indoor radio coverage on real building drawings. Draw or import the floors, place the radio equipment, predict the coverage and export the reports for the client.

There are two kinds of project, chosen by your license:
- **Wi-Fi** projects: access points, cabling to racks, Wi-Fi coverage and capacity.
- **Cellular** projects: an in-building DAS (BTS / source, splitters, couplers, combiners, risers, antennas and their cables), signal levels at each antenna and cellular coverage.

A project is one type only; the screens show the tools for that type.`,
      },
      {
        title: "The usual workflow",
        body: `1. Create a project in the project library.
2. Import the floor drawings (**Home › Import**) and check their size (Calibrate).
3. Check the walls and rooms the import found; draw or fix what is missing (**Draw** tab).
4. Place the equipment (**Network** tab).
5. Run the prediction (**Prediction** tab) and improve the design (Optimise).
6. Export the plan image, reports and BOQ (**Export** tab).

> Press **?** at any time on the plan to see every keyboard and mouse shortcut.`,
      },
    ],
  },
  {
    id: "projects",
    title: "Project library",
    sections: [
      {
        title: "Projects",
        body: `The project library opens when the app starts. On the left, choose the workspace (Wi-Fi or Cellular) your license includes, then **Projects**, **Recent projects** or **Favorites**.

- **New Project** creates an empty project of the chosen workspace.
- **Import Project** opens an **.ida** project file (or an older **.stracer** file) shared from another computer.
- Search by name, sort by last update, name or floor count, and switch between the list and grid views.
- Each project row has a star (favorite), **Share** and a **⋯** menu with **Rename**, **Duplicate** and **Delete**.`,
      },
      {
        title: "Sharing a project",
        body: `**Share** saves the project as one **.ida** file:
- **Complete Project** keeps everything, optionally with the prediction history.
- **Design Only** keeps the building and the design without prediction results.

On the other computer use **Import Project**. If a project with the same identity exists, you can import it as a new project or replace the existing one (a backup is kept first).`,
      },
    ],
  },
  {
    id: "screen",
    title: "The editor screen",
    sections: [
      {
        title: "Ribbon, plan and footer",
        body: `The top of the editor is the **ribbon**. Its tabs are:
- **Home** — import, undo / redo, selection, copy and paste, the 3D view options.
- **Draw** — rooms, walls, the building outline, wall editing tools, measuring, doors, windows and furniture.
- **Network** — the radio equipment: antennas, DAS parts and cables (cellular) or access points (Wi-Fi).
- **Prediction** — run and show the coverage prediction and the optimisers.
- **View** — 2D / 3D / side-by-side, zoom, plan layers, names and data shown on the plan.
- **Export** — plan image, 3D scene, reports and this manual.
- **Settings** — units, carpet area, materials, KPI display, network logs and plan display.
- **Design plan** — the schematic of the whole network over all floors.
- **Properties** — appears when something is selected (see *Properties*).

After the ribbon tabs come the pages **Geo alignment** and, in Wi-Fi projects, **Cabling** and **Capacity**. Click any ribbon tab to return to the plan.

The ^ button at the right end of the tab row folds the ribbon away to give the plan more room.

The **floor tabs** above the plan switch floors; **+** adds a floor.`,
      },
      {
        title: "The footer",
        body: `The thin bar under the plan shows:
- the number of rooms, the floor area and the equipment on the floor;
- a **hint** that tells what a click or drag does now — it changes with the tool and when Shift or Alt is held;
- **?** — every keyboard and mouse shortcut;
- **ⓘ** — plan information. An orange dot means some plan layers are switched off; open it to see which, and show them again;
- **Cursor** (back to selecting), **Static** (rooms cannot be dragged) and **Measurements** (lengths of every edge);
- the 2D / 3D / side-by-side switch and the zoom slider.`,
      },
    ],
  },
  {
    id: "import",
    title: "Importing floor drawings",
    sections: [
      {
        title: "Import",
        body: `Use **Home › Import**. It offers:
- **Floor drawings** — PNG, JPG or PDF. Several files, or the pages of one PDF, can be imported at once.
- **Building Excel** — a building described in an Excel workbook. **Download the building Excel example template** shows the expected layout.
- **Network logs** — measured samples (ZIP, CSV or Excel), see *Network logs*.`,
      },
      {
        title: "The multi-floor import",
        body: `Floor drawings open the multi-floor import, in three steps:
1. **Drawings and destination** — for each drawing choose the floor it becomes (a new floor or an existing one) and its level in the building. A drawing scanned on its side can be turned.
2. **Dimensions and review** — check the size of the drawing. The app reads the dimension text when it can; verify the scale in **Calibrate** by giving the real length of a known distance. Then review the walls and rooms that were found.
3. **Confirm import** — add the floors to the project.

Tick **Background only for manual tracing** for a drawing that should only be a background picture (nothing is detected from it); you draw on top of it.

> The size matters: coverage and cable lengths are computed from it. Calibrate every floor before placing equipment.`,
      },
      {
        title: "After the import",
        body: `- Walls around closed spaces become rooms automatically.
- Check doors, windows and wall materials; they change the predicted signal.
- **Properties › Import and calibrate** (on a floor) opens the import again, for example to correct the size.
- **Correct floor size** in the floor's properties rescales a floor that was imported with a wrong size; everything on it follows.`,
      },
    ],
  },
  {
    id: "drawing",
    title: "Drawing and editing the building",
    sections: [
      {
        title: "Rooms, walls and the outline",
        body: `In the **Draw** tab:
- **Rectangle** — press and drag a rectangular room.
- **Polygon** — click each corner of a room; double-click to finish.
- **Circle room** — click the centre.
- **Boundary** — the outline of the building.
- **Wall** — click each corner; double-click, Esc or right-click to finish. You can type an exact length (4.5), a length and angle (4.5<30) or an offset (@dx,dz) and press Enter. Walls that close a space make a room.
- **Curved wall** — click the start, the end, then a point the arc passes through.

Hold **Shift** to draw straight (0 / 45 / 90°) and **Alt** to turn snapping off. **Options** sets snapping and the snap grid.`,
      },
      {
        title: "Editing walls",
        body: `- **Trim** — click the part of a wall to cut back to the walls it crosses.
- **Extend** — click near a wall end to run it to the next wall.
- **Offset** — click a wall, then where its parallel copy goes.
- **Mirror** — select walls first, then click two points of the mirror line.
- **Align** — click the reference wall, then each wall to line up with it.
- **Join straight / Join as curve / Connect ends** — Shift-click the pieces, then join them.
- **Measure**, **Angle** and **Area** leave a dimension on the plan; select it and press Delete to remove it.`,
      },
      {
        title: "Openings and contents",
        body: `**Door** and **Window** are placed by clicking on a wall. **Furniture** adds desks, shelves and similar objects that also affect the signal.

Materials and wall thickness are edited in the item's **Properties**, and for the whole project in **Settings › Materials**.`,
      },
    ],
  },
  {
    id: "selecting",
    title: "Selecting and properties",
    sections: [
      {
        title: "Selecting",
        body: `With **Select** (V, or **Cursor** in the footer):
- **Click** a room, wall, part or cable to select it.
- **Drag** on the plan to select the RF equipment inside the box.
- **Shift + click** adds to or removes from the selection; **Shift + drag** selects plan items in the box.
- **Shift + Alt + drag** (or **Home › Select walls**) selects whole walls.
- With several walls selected, the Properties tab shows their **material, thickness and height**: a value set there changes all of them ("Mixed" while they differ).
- **Alt + drag** a selected room moves it, when **Static** is off.

**Home › Group** keeps several items together (Ctrl+G); **Ungroup** dissolves the group (Ctrl+Shift+G). Copy, cut, paste and duplicate work with Ctrl+C, Ctrl+X, Ctrl+V and Ctrl+D. Undo with Ctrl+Z.`,
      },
      {
        title: "The Properties tab",
        body: `Selecting anything opens the **Properties** tab in the ribbon with that item's settings: a room's name, shape, material and size; a wall's material, thickness and height; an antenna's model and height; a cable's type and route; and so on.

**More details** (or **Ports and details** for equipment, **Connections** for a cable) opens the remaining fields in the panel on the right.

With nothing selected, the Properties tab shows the **floor**: its name, elevation, wall thickness, floor-to-floor height and actions such as **Add floor**, **Duplicate floor**, **Move contents**, **Clear floor** and **Delete floor**.`,
      },
      {
        title: "Clearing a floor or the building",
        body: `In the floor's properties, the **Clear** group has:
- **Clear DAS** (cellular) — removes the antennas, splitters, couplers and their cables. The BTS, combiners, risers and locked parts stay. The design is saved first as a scenario, so it can be brought back.
- **Clear prediction** — removes the saved prediction maps; the design is not changed.

Each asks whether to clear **this floor** or the **whole building**, then asks once more before anything is removed.`,
      },
      {
        title: "Plan layers",
        body: `**View › Plan layers** switches rooms, walls, doors and windows, furniture, equipment, the outline, the drawing picture, the grid and direction markers on and off. The choice is saved with the project.

> If something cannot be seen or clicked, check the **ⓘ** button in the footer: an orange dot means a layer is hidden.`,
      },
    ],
  },
  {
    id: "das",
    title: "Designing the DAS (cellular)",
    workspace: "cellular",
    sections: [
      {
        title: "Equipment",
        body: `In the **Network** tab:
- **Source** — the BTS or repeater that feeds the DAS. Its radio units and ports, and the bands they send, are set in its **BTS settings** (Properties). The bands are entered only here; the rest of the app reads them.
- **Splitter**, **Coupler**, **Combiner** — passive parts; choose the model in Properties.
- **Riser** — where cables go between floors, in a shaft. A multi-port riser carries several feeders.
- **Antenna** — click on the plan to place an antenna; choose its model and mounting height in Properties.

While a placing tool is active, clicking an existing part selects it instead of placing a new one. Hold **Shift** and drag a part or antenna to move it without going back to the Select tool. Right-click a part or antenna and choose **Properties…** to see and change all its settings in a popup.`,
      },
      {
        title: "Cables",
        body: `Press **C** or choose the cable tool in **Network › Cables**:
1. Click the part, antenna or port the cable starts at.
2. Click to add bends (manual or orthogonal routing).
3. Click the part or port it ends at.

**D / M / O** switch routing between direct, manual and orthogonal; **Tab** chooses which direction goes first in orthogonal routing; **Backspace** removes the last bend; **Esc** or right-click cancels. The cable type is chosen in the cable controls; the catalogue lists the available cables and their loss.`,
      },
      {
        title: "Design plan",
        body: `The **Design plan** tab shows the whole network over all floors as a schematic: sources, splitters, couplers, combiners, risers, antennas and the cables between them. Select an item to see its properties, trace the feeds, and export the schematic as a **PDF** or **PNG**. Click a floor item to open it on its floor.`,
      },
    ],
  },
  {
    id: "wifi",
    title: "Designing the Wi-Fi network",
    workspace: "wifi",
    sections: [
      {
        title: "Access points",
        body: `In the **Network** tab choose **Wi-Fi AP** and click on the plan to place access points. **AP profile** sets the bands, transmit power, antenna gain, channel and width, and the mounting height used for new access points; each AP can be changed in its Properties.`,
      },
      {
        title: "Cabling",
        body: `The **Cabling** page plans the cables from each access point to the racks: place racks and risers, draw cable trays and no-go areas, and set the ceiling and wall routing. It checks the copper link length and PoE, and the schematic can be downloaded as PNG or SVG.`,
      },
      {
        title: "Capacity",
        body: `The **Capacity** page checks whether the network serves the expected users: where people are (zones), how many devices are active, the internet plan and the Wi-Fi radio settings. It shows the result per access point and for the internet link.`,
      },
      {
        title: "Wi-Fi design plan",
        body: `The **Design plan** tab shows the access points, switches, patch panels and racks with their cable runs, with filters by floor, rack and equipment.`,
      },
    ],
  },
  {
    id: "prediction",
    title: "Coverage prediction",
    sections: [
      {
        title: "Running a prediction",
        body: `Open the **Prediction** tab and press **Prediction**. The prediction is computed from the walls, materials, doors, windows, furniture and the equipment, and is shown as a heat map on the plan with a legend.

- The legend, its colour bands and whether the map shows smooth colours or flat ranges are set in **Settings › KPI display**.
- Cellular RSRP colours are one legend for every band and frequency, set in **Network & RF** (LTE report, NR report, Simple, or your own edges), so maps of different bands compare directly.
- When the design changes, the prediction is marked out of date. In cellular projects an automatic update can run after edits.
- **Clear prediction** in the floor's Properties removes saved maps for one floor or the whole building. In a cellular project, tick the bands to clear (all are ticked at first); the other bands keep their maps.
- After an optimised design is applied (or a design scenario is made live), every band is predicted again by itself while **automatic update** is on, so the map shows the new design without pressing Run.`,
      },
      {
        title: "Cellular: Optimise",
        workspace: "cellular",
        body: `In the cellular Prediction panel, **Optimise** offers:
- **Fix EIRP (existing design)** — raises the antennas below the minimum EIRP with the fewest equipment changes, for every band the BTS sends. Locked parts and cables are kept.
- **Automatic DAS Design** — places antennas, splitters, couplers and cables on a floor for the coverage and minimum EIRP you enter.
- **Design DAS for an area** — designs the DAS for a selected coverage area.
- **Sectors & combiner (capacity)** — how many BTS sectors the building needs, which floors each serves and which combiner output feeds them.

**Design scenarios** keep copies of the network: save one before a big change, compare two scenarios, and **Make live** to bring one back.`,
      },
      {
        title: "Wi-Fi: Optimise APs",
        workspace: "wifi",
        body: `**Optimise APs** suggests where access points should go for the target coverage, using the AP profile and the receiver settings, and shows coverage by floor. You decide what happens to the existing access points before applying the result.`,
      },
    ],
  },
  {
    id: "logs",
    title: "Network logs and geo alignment",
    sections: [
      {
        title: "Network logs",
        body: `Measured samples are imported with **Home › Import › Network logs**. Their display is set in **Settings › Network logs**: show or hide the logs, aggregate them to a grid (grid size and mean / median / min / max), load a stored session, and remove the logs of a floor. The KPI shown and its colour bands are in **Settings › KPI display**.`,
      },
      {
        title: "Geo alignment",
        body: `The **Geo alignment** page places the building on the Earth. GPS-positioned logs are shown on the plan only after the building is aligned.`,
      },
    ],
  },
  {
    id: "export",
    title: "Exporting and reports",
    sections: [
      {
        title: "Export tab",
        body: `- **Plan image** — the plan as it looks now, as a PNG.
- **3D scene** — the building geometry and radio sources for ray-tracing tools (.zip) or 3D viewers (GLB), for all floors or the current one.
- **Export reports** — the client report pack: prediction maps, coverage statistics, the bill of quantities (BOQ) and, for Wi-Fi, the cabling plan and engineering report. The dialog shows what is ready and what is still missing, and lets you choose floors, carriers or bands and metrics. Report settings (survey details, pricing) can be saved with the project.
- **User manual** — this manual. **Download** saves it as one HTML page that can be printed or saved as PDF from a browser.`,
      },
    ],
  },
  {
    id: "settings",
    title: "Settings",
    sections: [
      {
        title: "Project settings",
        body: `- **Building units** — metres or feet for every dimension.
- **Carpet area** — the usable area, entered or fitted to the building outline; the building can also be rotated here.
- **Run system** — the processor used to read floor drawings (Auto, GPU or CPU).
- **Materials** — wall materials and thicknesses, and how much signal they absorb.
- **KPI display** — Bar (smooth) or Ranges (flat bands); the gear opens the KPI and its colour bands.
- **Network logs** — see *Network logs*.
- **Plan display** — static rooms and which names are shown on the plan.`,
      },
    ],
  },
  {
    id: "help",
    title: "Help and troubleshooting",
    sections: [
      {
        title: "Common questions",
        body: `- **I cannot see or click rooms (or other items).** A plan layer is switched off. Open **ⓘ** in the footer and press **Show** or **Show all**.
- **A room does not move when dragged.** **Static** is on in the footer, or the room is locked. Turn Static off and Alt + drag the selected room.
- **Clicks draw instead of selecting.** A drawing tool is still active. Press **V** or the footer's **Cursor**.
- **The prediction looks wrong.** Check the floor size (Calibrate), the wall materials and the equipment heights, then run it again.
- **A message disappeared before I read it.** Hover over a message to keep it on screen.`,
      },
      {
        title: "Keyboard and mouse shortcuts",
        body: `Press **?** on the plan, or the **?** button in the footer, for the full list. The most used:
- **V** — Select / Cursor; **Esc** — cancel what is being drawn.
- **Ctrl+Z / Ctrl+Y** — undo / redo; **Ctrl+C / X / V / D** — copy, cut, paste, duplicate.
- **Delete** — delete the selection; **Ctrl+G** — group.
- **Shift** (held) — straight lines; **Alt** (held) — no snapping.
- **Mouse wheel** — zoom; **Ctrl + drag** or middle-button drag — pan.`,
      },
    ],
  },
];

/** The chapters (and sections) for a project type; all when workspace is null. */
export function manualFor(workspace) {
  const fits = (item) => !workspace || !item.workspace || item.workspace === workspace;
  return MANUAL.filter(fits).map((chapter) => ({ ...chapter, sections: chapter.sections.filter(fits) }));
}
