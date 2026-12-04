# Physical RF port management

Every piece of cellular DAS equipment now has named physical RF ports, and
every cable records the exact port at each end. This covers BTS radio units,
splitters, couplers, combiners, risers and antennas. Both the Design Plan and
the DAS schematic view the same model.

Port-level RF is calculated by the multi-operator signal flow engine
([MULTI_OPERATOR_RF_ENGINE.md](MULTI_OPERATOR_RF_ENGINE.md)) as soon as a cable
starts at a radio unit port or a part has several incoming cables. A network
that uses only the historical connection types keeps the previous engine, the
same powers and the same prediction stamp.

## Architecture

| Layer | File | Role |
| --- | --- | --- |
| Port model | `src/infra/cellular/physicalPorts.js` | Port definitions, port index, endpoint resolution, validation, RF readiness, connect, reconnect and model change. |
| Catalogue | `src/infra/cellular/dasCatalogue.js` | `dasCatalogue(plan)`, moved out of `das.js` to avoid an import cycle. `das.js` re-exports it. |
| Legacy adapters | `src/infra/cellular/das.js` | `portsOf`, `outputPorts`, `cablePortLabel`, `cableEndsLabel`, `cableProblem` and `newCable` keep their old shapes and call the port model. |
| Radio unit ports | `src/infra/cellular/radioUnits.js` | `patchRadioUnitPort`, `portsRemovedBy`, `radioUnitPortIssues`, `withFreshRadioUnitIds`, `remapCopiedCable`. |
| UI | `src/components/planner/PortControls.jsx` | `PortPicker`, `PortManager`, `CableEndpoints`, `AntennaPortCount`, all styled with Tailwind. |
| UI hosts | `DasInspector.jsx`, `DasSchematic.jsx`, `RadioUnitsEditor.jsx`, `DesignPanel.jsx`, `PlannerPage.jsx` | Inspectors, the port-picker connection workflow and the radio unit port editor. |

Occupancy is never stored. It is derived from the cables every time. The port
index is cached per plan object (a WeakMap) and rebuilt when the sources or
cables arrays change. On the ravinder project (127 antennas) a rebuild takes
about 0.7 ms.

## Data model

### Ports

`componentPorts(plan, item)` returns one record per port:

```js
{
  id, name, componentId, radioUnitId?,   // radioUnitId only on radio unit ports
  direction: "in" | "out" | "bidirectional",
  role,                                   // e.g. "radio-unit-output", "splitter-output", "coupler-tap", "legacy-bts-output"
  connector, fromMHz, toMHz, maxPowerW, maxCables,
  enabled, description, position,         // position from item.connectors[id]
  legacy,                                 // true for legacy BTS outputs
  cableIds, connected: { cableId, componentName, unitName, portName, ... },
  state: "free" | "connected" | "disabled" | "conflict",
}
```

The port IDs never change and are never reused.

* **Radio unit ports:** `radioUnits[].ports[].id`, created with the unit's
  `portSeq`. Name, connector, `enabled`, `maxPowerW`, `fromMHz`, `toMHz` and
  `description` are stored on the port. When the range is not set, the band's
  downlink range is used.
* **Equipment ports:** fixed IDs per type. Overrides for the name, connector,
  enabled flag, description, power and frequency are stored in the part's
  `portSettings[portId]`.

### Equipment definitions

| Equipment | Ports |
| --- | --- |
| BTS with radio units | One output per radio unit port. The BTS's `out{n}` outputs remain as **legacy BTS outputs** (labelled "BTS out n (legacy)"), used only by cables that already exist on them. New cables cannot start there. |
| BTS without radio units | `out1..outN`, from the BTS output count as before. |
| Splitter | `in`, `out1..outN`, with N from the catalogue model. |
| Coupler | `in`, `through`, `tap`. |
| Combiner | `in1..inN` (with N from the catalogue `inputs`; one input when not given) and `out`, or `out1..outN` when the catalogue lists `outputs`. Nothing is inferred from the name. |
| Riser | `in`, `out`. |
| Antenna | One input, or `in1..inN` when the antenna's `rfPorts` is set (1–16). Extra ports are not treated as MIMO branches. |
| Other equipment | `item.physicalPorts: [{ id, name, direction, connector, ... }]` defines a custom list. |

Catalogue entries `cm21`, `cm22`, `cm44` and `cm0642-44` gained their real
input counts. The prediction stamp ignores catalogue `inputs`, so existing
results stay valid.

### Cable endpoints

A cable keeps its existing fields and gains optional port fields:

```js
{ id, from, to, port?, fromUnitId?, toPort?, points, cableId, connectors, extraM, ... }
```

* `from` / `to` are the component IDs, as before.
* `port` is the output port ID on `from`. For a radio unit port it is the
  radio unit port ID, and `fromUnitId` names the unit.
* `toPort` is the input port ID on `to`.

`cableEndpoints(plan, cable)` turns this into the canonical form:
`{ componentId, radioUnitId?, portId, status }` for each end. Every other
reader uses that adapter. The geometry (`points`, connector positions) is not
touched by connect, reconnect or model changes.

## Legacy compatibility

Projects are **not migrated when they are opened**. The resolver reads them
the same way every time, so opening, saving and opening again changes nothing.

| Cable as saved | Resolved as | Status |
| --- | --- | --- |
| `port` names an existing port | that port | `explicit` (`legacy` on a legacy BTS output) |
| No `port` on the source | first free output, in drawing order | `resolved` (`legacy` on a BTS) |
| `fromUnitId` missing but `port` is a radio unit port | the unit is inferred | `resolved` |
| No `toPort`, target has one input | that input | `resolved` |
| No `toPort`, target has several inputs | not chosen | `ambiguous` |
| Port, unit or direction does not exist | not resolved | `missing-port`, `missing-unit`, `wrong-owner`, `invalid-direction` |

* Legacy BTS cables are **never** assigned to a radio unit. They stay on the
  BTS's legacy outputs until the user moves them.
* Ambiguous and invalid ends are listed under **Cables without a port** in the
  part's port section. The user picks the port there, or uses Reconnect on the
  cable. The list is shown on the part with the unresolved end.
* On the ravinder project: 0 errors, 2 ambiguous combiner inputs (CB1 and CB3,
  which are 4-input combiners in the catalogue), 8 connector warnings
  (4.3-10 combiner to N riser), and 167 unknowns where connectors or ranges
  were not recorded. Powers for all 127 antennas on all 7 carriers are
  identical to before, and `cellularStampMatches(before, after)` is true for
  every carrier.

## Validation

`connectionCheck(plan, from, to)` checks one proposed connection and
`networkIssues(plan)` checks the whole network. Results fall into three
levels.

**Errors** (the connection is refused, or the network is blocked):
missing equipment, unit or port; a cable from a part to itself; a radio unit
port on another BTS; both ends inputs, or both ends outputs; a new cable from a
legacy BTS output on a BTS that has radio units; a disabled port; a port
already in use; a connection that would close a loop.

**Warnings** (allowed, but shown): the two parts are already connected; the
connector types differ; the frequency ranges do not overlap; the radio unit
power is above the port rating.

**Unknowns** (shown so they can be filled in): the connector type or the
frequency range is not recorded.

A disabled port keeps its cables, but the network is not RF-ready and new
cables are refused.

## Workflows

### Floor plan (Cable tool)

See [SMART_CABLE_DRAWING.md](SMART_CABLE_DRAWING.md): one free compatible port is
used at once, several open a port picker beside the equipment, ports are coloured by
state and snapped in screen space, and every cable is validated as described here.

### Design Plan

* Select a part, then use **Connect** on a port in its Ports section. You can
  also start the cable tool on a port. Click the other part. When more than
  one compatible port is free, a port picker opens. You can connect in either
  order: from an input, the picker offers outputs.
* The cable inspector shows the exact endpoints ("BTS-01 / RU-01 / P1 →
  CB1 / In 2") with their status. **Reconnect** moves either end to another
  part or port without changing the route, and **Locate** finds the equipment.
* **Disconnect** on a port asks for confirmation and then deletes the cable.

### DAS schematic

* Click a part, then another. If each side has only one usable port, they are
  connected right away. Otherwise the port picker opens in the side panel.
* The part panel has the same Ports section and the cable panel has the same
  endpoint controls as the Design Plan.

### Radio unit ports (BTS settings)

* Each port row has a name, connector, On switch and connection status. Its
  **Details** show the maximum power, the frequency range, a description and
  any issues.
* The port count is applied when you leave the field. If ports that have
  cables would be removed, a confirmation lists those cables. They are deleted
  only if you confirm.
* Deleting a radio unit that has cables also asks first.

### Model changes

`withPartModel` maps `in` ↔ `in1` and `out` ↔ `out1`. It refuses a model that
would remove a port with a cable on it. The model drop-down marks those models
as unavailable. Changing a part to another type is refused when its cables use
ports that the new type does not have.

## Persistence

* Ports and endpoints are plain fields on sources and cables, so autosave,
  undo/redo, project save and IDA export/import carry them unchanged. An IDA
  round trip is covered by `test/portableProject.test.js`.
* **Copy/paste and floor duplication** give copied BTSs fresh radio unit and
  port IDs (`withFreshRadioUnitIds`). Copied cables are remapped to the new IDs
  (`remapCopiedCable`).
* **Project duplication** copies the plan JSON as is, with the IDs unchanged.
* There are no new database tables. The plan JSON in `project_plans` holds
  everything.

## RF readiness and limitations

`rfReadiness(plan)` decides whether the network can be calculated. The network
is **not ready** when it has:

* any error from `networkIssues`;
* a part other than an antenna with more than one incoming cable whose model
  has no multi-input transfer data (a combiner `transfer` matrix or
  `portLosses` covering every input);
* a cabled radio unit port that carries no enabled carrier assignment.

A cable on a disabled port is a warning: the signal stops there (`inactive`).
Per-carrier problems (unallocated power, out-of-band, coherent recombination,
MIMO on several antenna ports) come from `cellularRunProblems(plan, carrierId)`
in `rfSignals.js` and block only that carrier.

When the network is not ready:

* **Prediction** (manual and automatic) and the run request refuse to start,
  and give the reasons.
* **Link budget** shows no antenna powers, with "RF calculation unavailable: …".
* **Optimisation** stops with a reason; port-aware networks are not optimised.
* **Reports:** the link budget section is withheld with the reasons.

Port names, connectors, descriptions, power ratings and `rfPorts` are left out
of the prediction stamp and the worker input (`comparableCellularInput`,
`rfNetworkSources`). Renaming or describing a port does not mark a prediction
as stale. `toPort` is removed from the RF cables when it names the target's
only input (`rfCables`), so legacy networks hash the same as before.

## Tests and verification

* `test/physicalPorts.test.js` (19 tests): port identity and persistence;
  renaming and count changes; removing connected ports; disabled ports;
  several radio units and BTSs; splitter, coupler and combiner ports;
  direction, connector and loop checks; unchanged legacy RF; stamp stability;
  ambiguous endpoints; reconnect; model change; deletion; copy/paste; floor
  duplication; blocking of unsupported topologies; legacy explicit ports still
  predict.
* `test/portableProject.test.js`: IDA round trip of endpoints, port settings
  and radio unit ports.
* Full suite and production build run on Node 24.
* UI: every new component was server-rendered with the ravinder project plus
  a test cable from a radio unit port to a combiner input. No browser was
  available in this environment for a click-through.

## Propagation engine

The requirements listed here earlier are implemented by the port-aware engine:
canonical endpoints per port, radio unit power and carrier mapping, multi-input
combiners with transfer data, explicit refusal of multi-port (MIMO) antenna
feeds, and the RF port fields in the prediction stamp through the
`rfSignalNetwork` contract. See [MULTI_OPERATOR_RF_ENGINE.md](MULTI_OPERATOR_RF_ENGINE.md).
