# BTS and radio unit management

Each BTS on a cellular design records its equipment details and the radio units
mounted in it. This document covers how that works and what it does not do yet.

Once a radio unit port is cabled, the unit drives the RF calculation: its
carrier assignments and power allocation set the power of every signal that
leaves the port (see [MULTI_OPERATOR_RF_ENGINE.md](MULTI_OPERATOR_RF_ENGINE.md)).
A BTS whose cables use only its legacy outputs keeps the power per band entered
on the BTS.

## Architecture

| Layer | File | Role |
| --- | --- | --- |
| Data and rules | `src/infra/cellular/radioUnits.js` | Pure functions: the record shapes, operations (add, edit, duplicate, reorder, switch on/off, delete, port count), validation, watts/dBm conversion, drop-down choices and the lines drawn on the design plan. No React. |
| BTS panel | `src/components/planner/BtsConfigPanel.jsx` | Equipment details and the radio units of one BTS. Both inspectors use it: the design plan (`DasSchematic.jsx`) and the floor plan (`DasInspector.jsx`). |
| Radio unit list | `src/components/planner/RadioUnitsEditor.jsx` | One row per unit (expand, reorder, copy, on/off, delete) and its General, RF configuration and Physical fields. |
| Drop-down | `src/components/planner/OptionPicker.jsx` | Searchable list. Users can add a value, and rename or delete values that users added. |
| Saved choices (client) | `src/services/radioUnitOptions.js` | Loads and changes the saved lists. Every open form shares one cache. |
| Saved choices (server) | `server/routes/radioUnitOptions.js`, `server/repositories/projectStore.js` | `GET/POST/PUT/DELETE /api/radio-unit-options/:kind` on the `radio_unit_options` table. |
| Design plan | `src/components/planner/DasSchematic.jsx` | Draws the BTS box, which grows to list its radio units. The layout keeps the rows under a tall BTS free. |
| RF isolation | `src/infra/cellular/designInput.js`, `src/utils/savedResults.js` | `rfNetworkSources` removes `bts` and `radioUnits` from every RF worker request. The prediction stamp comparison ignores them. `applyDasDesign` keeps them when an optimized design is applied. |

`PlannerPage.jsx` is unchanged. The BTS record lives on the plan, so the
planner's existing save, undo and autosave handle it.

## Data model

Both records are stored on the BTS part, a plan source with `kind: "das"` and
`dasType: "source"`. The BTS name (`name`), installation floor (`floorId`),
position and output power per band (`powerDbm`) are the part's existing fields.

```js
bts: {
  equipmentId, manufacturer, model, description,
  location,                                  // installation location (text)
  dimensions: { widthMm, heightMm, depthMm },
  status,                                    // "", Planned, Installed, In service, Out of service, Decommissioned
  notes,
}
radioUnits: [{
  id,                                        // stable: unchanged by rename or reorder
  name, equipmentId, manufacturer, model, description, enabled,
  operator, technology, band,
  freqMHz,                                   // downlink frequency (the field earlier versions used)
  ulFreqMHz, bandwidthMHz,
  duplex,                                    // "FDD" | "TDD" | "" (not set)
  mimo, sectorId,                            // sectorId refers to plan.cellular.sectors
  power: { value, unit: "dBm" | "W", basis: "total" | "carrier" | "port" },
  connector,
  ports: [{ id, name }],                     // one per RF output port; id = `${unitId}-p${n}`
  portSeq,                                   // highest port number issued; port ids are never reused
  installNotes,
}]
```

A BTS is never given an operator. A new radio unit starts with no operator,
technology LTE and the next free name (RU1, RU2, …).

`normalizeRadioUnit` fills in missing fields when a unit is displayed or
validated. It never changes a value that is already there. A unit saved by an
earlier version (`id, name, operator, technology, band, freqMHz`) shows its
values unchanged, gets one port, and is only rewritten when the user edits it.

### Power

The power `basis` records what the value means: total radio output, per
carrier or per RF port. The split into carriers and ports is never assumed:
`carrierAssignments` say which carriers each port sends, and
`powerAllocation` (equal, percentage or explicit dBm; computed in watts) says
how the power is divided. A missing allocation leaves the signal unevaluated.
Switching the unit between dBm and W converts the value
(`dBm = 10·log10(W) + 30`). The panel shows both units.

### Carrier made and linked from the radio unit

You enter a radio unit's carrier once, on the radio unit
(`src/infra/cellular/radioUnitCarrierLink.js`, `linkRadioUnitCarriers`).

**When it runs.** On every BTS or radio-unit edit (the same undo step) and when a
project opens.

**What it does.** For a radio unit that states an **operator**, a predicted
**technology** (LTE / NR) and a known **band**:

- **Carrier.**
  - It finds the Network & RF carrier with the same operator, technology and band.
  - If there are several, the unit's frequency chooses between them; if it can't,
    the user chooses.
  - If there is none, it creates one. The frequency and bandwidth come from the
    unit, otherwise from the band table. The carrier is named "<operator> <band>"
    and marked `source: "radio-unit"`.
  - Radio units of the same operator and band share one carrier.
- **Ports.** A unit with no assignment gets one on all its ports. Assignments with
  no carrier get it.
- **Power.** With no policy, or "explicit" with nothing typed, the allocation
  becomes **equal**, so the unit's rated power goes out (43 dBm on one port).

**What it never changes:**

- an assignment linked to a carrier the user picked;
- "Documented only" chosen in the drop-down (`documentedOnly: true`);
- a typed power, percentage or policy;
- a carrier the user created in Network & RF.

**Band changes.** If a unit's band changes, it moves to the matching carrier. A
carrier created from radio units is removed once no unit uses it. Editing a
carrier's frequency or bandwidth in Network & RF keeps the link, because matching
uses operator, technology and band.

**The BTS-wide power field.** "Output power (carrier), dBm" only drives BTS
outputs that aren't a radio unit's, as in older designs. It is hidden for a BTS
whose cabled outputs all belong to radio units.

## Supported properties

* **BTS:** name, equipment ID, manufacturer, model, description, installation
  floor, installation location, width/height/depth (mm), operational status,
  notes. Each BTS has its own record and its own radio units. A project can
  have any number of BTS.
* **Radio unit, general:** name, equipment ID, manufacturer, model,
  description, on/off.
* **Radio unit, RF:** operator, technology, frequency band, downlink and
  uplink frequency (MHz), channel bandwidth (MHz), output power (dBm or W;
  total, per carrier or per port), sector, MIMO, duplex mode.
* **Radio unit, physical:** number of RF output ports (1–64), connector type,
  installation notes.

There is no limit on the number of radio units.

### Drop-down values

| List | Built-in values | Users can add |
| --- | --- | --- |
| Operator | Airtel, VI, JIO (suggestions the user asked for, none preselected) | yes |
| Manufacturer, Model | none | yes |
| Technology | GSM, UMTS, LTE, NR | yes |
| Band | the 3GPP bands of the technology (`bands.js`) | yes |
| Frequency | for a known band, the middle of its downlink range; otherwise the usual band frequencies | yes (number of MHz > 0) |
| Bandwidth | the standard LTE and NR channel bandwidths | yes (number of MHz > 0) |
| Connector type | N female, 4.3-10 female, 7/16 DIN female | yes |
| MIMO | SISO, 2x2, 4x4, 8x8 MIMO | yes |

Values users add are saved for every project and survive a restart. Users can
rename or delete them from the drop-down (*Edit*, *Delete*). Built-in values
cannot be edited. A unit stores the value itself, so renaming or deleting a
saved value never changes a saved project; the unit's value stays listed as
"in use". Duplicates are ignored without regard to case. Numbers are stored in
a normal form ("2350.0" becomes "2350").

## Validation rules

`radioUnitIssues(unit, { sectors, duplicateIds })` returns issues with a level:

| Level | Meaning | Rules |
| --- | --- | --- |
| `missing` | Draft: saved, marked **Draft** | name, operator, technology, band, downlink frequency |
| `error` | The value cannot be right | frequency or bandwidth not a number above 0; duplex not FDD/TDD; duplex different from the band's (e.g. n78 is TDD); bandwidth wider than the band; power not a number, ≤ 0 W, or outside −30…70 dBm; power basis missing; no RF port; sector deleted; equipment ID used twice in the project |
| `warning` | Cannot be checked or unusual, marked **Check** | technology without a prediction band table (GSM, UMTS, custom): "recorded only"; band not in the built-in table; downlink frequency outside the band's downlink range; TDD with different uplink and downlink; FDD with equal uplink and downlink; non-standard LTE/NR bandwidth |

Equipment IDs are compared without case or surrounding spaces, across every
BTS and radio unit of the project (`duplicateEquipmentIds`). A BTS dimension
must be a number of mm above 0. A port count must be a whole number from 1 to
64; another value is refused and the count is left as it was.

Nothing is corrected automatically. Changing the technology leaves the band as
it is, and a mismatch is reported as a warning.

## Database persistence

* **Configurations** are part of the plan JSON in `project_plans`. Saving,
  autosave, undo, restore on reopen and IDA export/import work as for any plan
  field. No new project storage was added.
* **IDA archives** carry `project/plan.json` unchanged. Radio unit IDs, port
  IDs and the BTS record come back the same after import (tested).
* **Saved drop-down values** are in `radio_unit_options`. Schema version 4
  widens the list kinds and makes values case-insensitive. SQLite cannot change
  a `CHECK` constraint, so the migration copies the table. It runs inside the
  opening transaction: if any step fails, the database stays at version 3 with
  its data (tested). Version 3 duplicates that differ only in case are merged.
  A database newer than version 4 is refused unchanged, as before.

## User workflow

1. In the design plan (or on a floor), select a BTS. The inspector shows its
   name, type, output power per band, installation floor, **Equipment
   details** and **Radio units**.
2. Fill in the equipment details as needed. Errors are counted on the
   *Equipment details* heading.
3. **+ Add radio unit** adds a unit and opens it. Each row has ↑ ↓ (reorder),
   **Copy** (duplicate after it, with a new ID and an empty equipment ID),
   **On/Off** and **Delete** (asks first). Click the row to open or close it.
4. In a drop-down, type to search. Press Enter or click **+ Add "…"** to save
   a new value and select it.
5. Units that are incomplete show **Draft**, problems show an error count or
   **Check**. Units with an error open when the panel opens.
6. On the design plan the BTS box lists up to five units (name · operator ·
   band). With more, the fifth line shows "+N more", and the full list is in
   the tooltip. Units that are off are grey and struck through.

## Backward compatibility

* Projects without radio units, and units saved by earlier versions, load
  unchanged.
* RF results are identical. The worker requests leave the new fields out, so
  saved predictions stay current. An older stamp that still included
  `radioUnits` matches as well.
* Changing a BTS into another kind of part drops its radio units, as before.
* Version 3 databases migrate to version 4 on first start. An application
  built before this change refuses a version 4 database (its version check),
  so desktop builds must be updated together.

## Tests performed

* `test/radioUnits.test.js`: several independent BTS; add, edit, switch off,
  delete and reorder by stable ID; duplicate with new unit and port IDs; port
  IDs never reused; earlier units load unchanged; watts/dBm conversion and
  basis kept; every validation rule; project-wide duplicate equipment IDs;
  drop-down choices and value cleaning; design plan lines; RF isolation (DAS
  port power, budget request and prediction stamp unchanged by BTS edits); an
  optimized design keeps BTS records.
* `test/projectStore.test.js`: option persistence across restart; version 2
  → 4 and version 3 → 4 migrations keep data and merge case duplicates; a
  failed migration rolls back; rename, delete and duplicate rules; projects
  unchanged by option edits.
* `test/radioUnitOptionsApi.test.js`: HTTP add, rename, delete and errors.
* `test/portableProject.test.js`: IDA design-only export and import keep two
  BTS with all fields, radio units and port IDs.
* Full suite: `npm test` (Node 24), 726 tests passing. `npm run build` succeeds.
* UI: the BTS panel and the floor plan inspector were server-rendered with the
  real ravinder_plan project, and every field, chip and validation message
  appeared. The design plan was rendered with 7 and 2 radio units on its two
  BTS: the boxes list their units, and none of the 261 parts overlap, with
  automatic and with saved positions.
* Live API: a separate server ran on a copy of the real database. It migrated
  the copy to version 4 (7 projects kept), saved BTS records and radio units
  through `PUT /api/projects/:id`, and after a restart returned them unchanged,
  with the same unit IDs, order, port counts and saved options.

## Known limitations

* MIMO branches on several antenna ports are refused for prediction, not modelled.
* No browser was available for an interactive click-through. The UI was
  checked by server rendering and the API by the live test server.
* Reports (BOQ, design PDF) do not list radio units yet.
* Operators, manufacturers and models are free text plus saved values. There
  is no vendor catalogue with radio unit datasheets, so power and band support
  of a model are not checked.
* Uplink frequency ranges are not in the band table, so only the TDD/FDD
  consistency of uplink and downlink is checked.

## Physical port integration

Radio unit ports are now connection endpoints. A cable records
`{ from: btsId, fromUnitId, port: radioUnitPortId }`. The port editor sets the
name, connector, on/off state, power rating, frequency range and description.
Removing a port or a unit that has cables asks first. Existing cables on the
BTS stay on its legacy outputs and are never moved to a radio unit.

The power entering each cable, the carrier mapping and the stamp fields are
implemented by the multi-operator engine ([MULTI_OPERATOR_RF_ENGINE.md](MULTI_OPERATOR_RF_ENGINE.md)).
Listing radio units in the BOQ and design PDF is still to do.
