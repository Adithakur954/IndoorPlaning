// Problems in a DAS network that the app can resolve, each with the options
// the user chooses from. Nothing here changes a plan by itself: issueFixes()
// lists the problems and their options, applyIssueFix() applies the one option
// the user picked and returns the new plan (one undoable edit in the editor).
//
// Kinds:
//   connector  a cable joins two ports of different connector families
//              (e.g. 4.3-10 female and N female): use a cable with matching
//              ends, or add an adaptor at one end (+1 connector of loss).
//   no-input   a part (splitter, coupler, riser feeder channel) sends a cable
//              on but nothing feeds its input, so no signal passes: connect
//              a free output on the same floor that carries power.
//   light-walls every wall of a floor is a light material (drywall, wood,
//              glass): the design then needs few antennas. Set the walls of
//              the floor to the material the building really has, or confirm.
//   combiner-inputs a combiner is fed on several inputs but its model has only
//              one generic insertion loss (no per-input transfer data), so the
//              RF calculation is refused: state that loss for every input, as a
//              user-defined model stored in the project (combinerTransfer.js).
// Optional improvements (level "improve": the network works without them),
// from the floor's network check (dasDiagnosis.js):
//   unused-combiner a combiner with one input used only costs loss: take it
//              out and join its two cables, or keep it (a second source comes).
//   thin-cable a long thin cable loses much: change it to the thick feeder,
//              or keep it.
import { buildConnection, cableEndpoints, componentPorts, connectionCheck, connectorFamily, withCable } from "./physicalPorts.js";
import { isRiser, riserChannels, riserPortId } from "./physicalShafts.js";
import { rfSignalFlow } from "./rfSignals.js";
import { cellularOf } from "./model.js";
import { floorWallLosses } from "./autoDesign.js";
import { diagnoseFloor } from "./dasDiagnosis.js";
import { dasCatalogue } from "./das.js";
import { combinersMissingTransfer, withPerInputLoss } from "./combinerTransfer.js";

export const LIGHT_MATERIALS = ["drywall", "wood", "glass"];
export const WALL_CHOICES = ["brick", "concrete"];
const MAX_FEED_OPTIONS = 4;

const text = (v) => (v == null ? "" : String(v).trim());
const oneDecimal = (v) => (Math.round(v * 10) / 10).toFixed(1);

/** The connector that mates with a port's: same family, other gender ("N female" → "N male"). */
export function matingConnector(connector) {
  const c = text(connector);
  if (/\bfemale$/i.test(c)) return c.replace(/female$/i, "male");
  if (/\bmale$/i.test(c)) return c.replace(/male$/i, "female");
  return c ? `${c} male` : "";
}
const family = (connector) => text(connector).replace(/\s*\b(fe)?male$/i, "");
const an = (word) => (/^[aefhilmnorsx8]/i.test(word) && !/^(eu|one|uni)/i.test(word) ? "an" : "a");

function connectorIssues(plan, floorId) {
  const out = [];
  const items = new Map(plan.sources.map((s) => [s.id, s]));
  for (const cable of cellularOf(plan).cables) {
    if (cable.fromConnector && cable.toConnector) continue; // ends recorded: the check looks at them
    const ends = cableEndpoints(plan, cable);
    const a = ends.from?.port;
    const b = ends.to?.port;
    if (!a?.connector || !b?.connector || connectorFamily(a.connector) === connectorFamily(b.connector)) continue;
    const from = items.get(cable.from);
    const to = items.get(cable.to);
    if (floorId && from?.floorId !== floorId && to?.floorId !== floorId) continue;
    const portName = (p) => [p.unitName, p.name].filter(Boolean).join(" ");
    const where = `${from?.name || "?"} ${portName(a)} → ${to?.name || "?"} ${portName(b)}`;
    out.push({
      id: `connector:${cable.id}`,
      kind: "connector",
      level: "warning",
      cableId: cable.id,
      componentIds: [cable.from, cable.to],
      text: `${where}: ${portName(a)} is ${a.connector}, ${portName(b)} is ${b.connector}. The cable needs matching ends or an adaptor.`,
      options: [
        {
          id: "cable-ends",
          label: `Use a cable with ${matingConnector(a.connector)} and ${matingConnector(b.connector)} ends`,
          detail: "No extra part and no extra loss. The cable schedule records both ends.",
          cable: { fromConnector: matingConnector(a.connector), toConnector: matingConnector(b.connector) },
        },
        {
          id: "adaptor-to",
          label: `Add ${an(family(a.connector))} ${family(a.connector)} → ${family(b.connector)} adaptor at ${to?.name || "the end"}`,
          detail: "One more connector on this cable (its loss is counted) and one adaptor in the parts list.",
          cable: { fromConnector: matingConnector(a.connector), toConnector: matingConnector(b.connector), adaptorAt: "to", addConnector: true },
        },
        {
          id: "adaptor-from",
          label: `Add ${an(family(b.connector))} ${family(b.connector)} → ${family(a.connector)} adaptor at ${from?.name || "the start"}`,
          detail: "One more connector on this cable (its loss is counted) and one adaptor in the parts list.",
          cable: { fromConnector: matingConnector(a.connector), toConnector: matingConnector(b.connector), adaptorAt: "from", addConnector: true },
        },
      ],
    });
  }
  return out;
}

// The input/output pairs of a part that pass signal straight on: a splitter's
// or coupler's input, or each feeder channel of a riser.
function passThroughGroups(plan, item, ports) {
  if (isRiser(item))
    return riserChannels(plan, item).filter((ch) => ch.enabled !== false).map((ch) => ({
      name: `${item.name} ${ch.name || "feeder"}`,
      input: ports.find((p) => p.id === riserPortId(ch, "in")),
      outputs: ports.filter((p) => p.id === riserPortId(ch, "out")),
    }));
  if (!["splitter", "coupler"].includes(item.dasType)) return [];
  const ins = ports.filter((p) => p.direction === "in");
  if (ins.length !== 1) return [];
  return [{ name: item.name, input: ins[0], outputs: ports.filter((p) => p.direction === "out") }];
}

function noInputIssues(plan, floorId) {
  const out = [];
  const items = new Map(plan.sources.map((s) => [s.id, s]));
  const cables = cellularOf(plan).cables;
  let flow = null;
  const power = () => {
    if (!flow) {
      try {
        flow = rfSignalFlow(plan);
      } catch {
        flow = { ports: {} };
      }
    }
    return flow.ports;
  };
  for (const item of plan.sources.filter((s) => s.kind === "das" && !s.locked)) {
    const ports = componentPorts(plan, item);
    for (const g of passThroughGroups(plan, item, ports)) {
      if (!g.input || g.input.cableIds.length || !g.input.enabled) continue;
      const sent = g.outputs.flatMap((p) => p.cableIds).map((id) => cables.find((c) => c.id === id)).filter(Boolean);
      if (!sent.length) continue;
      const reach = [...new Set(sent.map((c) => items.get(c.to)).filter(Boolean))];
      const floors = new Set([item.floorId, ...reach.map((r) => r.floorId)]);
      if (floorId && !floors.has(floorId)) continue;
      const floorName = (id) => plan.floors.find((f) => f.id === id)?.name || "another floor";
      const toText = reach.map((r) => `${r.name}${r.floorId !== item.floorId ? ` (${floorName(r.floorId)})` : ""}`).join(", ");
      const options = feedOptionsFor(plan, item, g.input, power(), items);
      out.push({
        id: `no-input:${item.id}:${g.input.id}`,
        kind: "no-input",
        level: "error",
        componentIds: [item.id, ...reach.map((r) => r.id)],
        text: `${g.name}: its output feeds ${toText}, but nothing is connected to its input, so no signal passes.`,
        hint: options.length ? null : `No free output with signal on ${floorName(item.floorId)}. Insert a splitter or coupler before a part there (Insert before) to make one, then resolve again.`,
        options,
      });
    }
  }
  return out;
}

// Free outputs on the part's floor that carry signal and can feed this input
// without a loop, strongest first.
function feedOptionsFor(plan, item, input, ports, items) {
  const found = [];
  for (const source of plan.sources.filter((s) => s.kind === "das" && s.floorId === item.floorId && s.id !== item.id)) {
    for (const p of componentPorts(plan, source)) {
      if (p.direction === "in" || !p.enabled || p.cableIds.length >= p.maxCables) continue;
      const dbm = ports[`${source.id}|${p.id}`]?.compositeDbm;
      if (!Number.isFinite(dbm)) continue;
      const from = { componentId: source.id, portId: p.id, radioUnitId: p.radioUnitId || null };
      const to = { componentId: item.id, portId: input.id };
      const check = connectionCheck(plan, from, to);
      if (check.errors?.length) continue;
      const built = buildConnection(plan, from, to, `fix-${source.id}-${p.id}`);
      if (built.problem) continue;
      // straight distance between the two parts: the drawn route may be longer
      const lengthM = Math.hypot((source.x ?? 0) - (item.x ?? 0), (source.z ?? 0) - (item.z ?? 0));
      const portName = [p.unitName, p.name].filter(Boolean).join(" ");
      found.push({
        id: `${source.id}|${p.id}|${p.radioUnitId || ""}`,
        label: `Connect ${source.name} ${portName} (${oneDecimal(dbm)} dBm) → ${item.name} ${input.name}`,
        detail: `A new ${built.cable.cableId} cable${Number.isFinite(lengthM) ? `, at least ${oneDecimal(lengthM)} m` : ""}; RF is recalculated.`,
        dbm,
        from,
        to,
      });
    }
  }
  found.sort((x, y) => y.dbm - x.dbm);
  return found.slice(0, MAX_FEED_OPTIONS);
}

function lightWallIssues(plan, floorId) {
  if (!floorId) return [];
  if (cellularOf(plan).settings?.lightWallsConfirmed?.[floorId]) return [];
  let walls = [];
  try {
    walls = floorWallLosses(plan, floorId, [3500]);
  } catch {
    return [];
  }
  if (!walls.length) return [];
  const materials = [...new Set(walls.map((w) => w.material || "drywall"))];
  if (!materials.every((m) => LIGHT_MATERIALS.includes(m))) return [];
  const floorName = plan.floors.find((f) => f.id === floorId)?.name || "this floor";
  const worst = Math.max(...walls.map((w) => w.lossDb[0]));
  return [{
    id: `light-walls:${floorId}`,
    kind: "light-walls",
    level: "warning",
    floorId,
    componentIds: [],
    text: `Every wall on ${floorName} is ${materials.join(" or ")} (at most ${oneDecimal(worst)} dB at 3500 MHz). If the building has brick or concrete walls, the prediction is too strong and the design uses too few antennas.`,
    options: [
      ...WALL_CHOICES.map((m) => ({ id: `set:${m}`, label: `Set every wall on ${floorName} to ${m}`, detail: "Rooms and loose walls of this floor; doors stay open. Change single walls afterwards in the editor.", material: m })),
      { id: "confirm", label: `The walls really are ${materials.join(" / ")}: keep them`, detail: "This warning is not shown again for this floor.", confirm: true },
    ],
  }];
}

function improvementIssues(plan, floorId, kind) {
  if (!floorId) return [];
  let causes = [];
  try {
    causes = diagnoseFloor(plan, floorId).causes;
  } catch {
    return [];
  }
  const items = new Map(plan.sources.map((x) => [x.id, x]));
  const catalogue = dasCatalogue(plan);
  const one = (v) => (Math.round(v * 10) / 10).toFixed(1);
  return causes.filter((c) => c.level === "improve" && c.kind === kind).map((c) => {
    if (kind === "unused-combiner") {
      const name = items.get(c.componentId)?.name || "the combiner";
      return {
        id: `unused-combiner:${floorId}:${c.componentId}`, kind, level: "improve", componentIds: [c.componentId], text: c.text,
        options: [
          { id: "bypass", label: `Take ${name} out and join its two cables (saves ${one(c.savedDb)} dB)`, detail: "The cable from its input runs on to where its output went; one barrel connector where it stood." },
          { id: "keep", label: `Keep ${name}: a second source will be connected`, detail: "This note is not shown again for it." },
        ],
      };
    }
    const thick = catalogue.cables[c.toCableId];
    return {
      id: `thin-cable:${floorId}:${c.cableId}`, kind, level: "improve", cableId: c.cableId, componentIds: [], text: c.text,
      options: [
        { id: "upsize", label: `Change it to ${thick?.name || c.toCableId} (saves ${one(c.savedDb)} dB)`, detail: "Same route and length; RF is recalculated.", cableId: c.toCableId },
        { id: "keep", label: "Keep this cable", detail: "This note is not shown again for it." },
      ],
    };
  });
}

// Take a combiner with one input out: its input cable runs on to where its output went.
/** Takes out a part with one input and one output; its two cables become one. { plan } or { problem }. */
export function bypassPart(plan, componentId) {
  const config = cellularOf(plan);
  const part = plan.sources.find((x) => x.id === componentId);
  const ins = config.cables.filter((c) => c.to === componentId);
  const outs = config.cables.filter((c) => c.from === componentId);
  if (!part || ins.length !== 1 || outs.length !== 1) return { problem: "The combiner no longer has exactly one input and one output." };
  const [a, b] = [ins[0], outs[0]];
  const joined = {
    ...b,
    from: a.from, port: a.port, ...(a.fromUnitId ? { fromUnitId: a.fromUnitId } : {}),
    points: [...(a.points || []), { floorId: part.floorId, x: +part.x, z: +part.z }, ...(b.points || [])],
    extraM: (Number(a.extraM) || 0) + (Number(b.extraM) || 0),
    // the connectors of both cables stay: where the combiner was, a barrel joins the two ends
    connectors: (Number.isFinite(Number(a.connectors)) ? Number(a.connectors) : 2) + (Number.isFinite(Number(b.connectors)) ? Number(b.connectors) : 2),
    ...(a.fromConnector ? { fromConnector: a.fromConnector } : {}),
  };
  if (!a.fromUnitId) delete joined.fromUnitId;
  if (!a.fromConnector) delete joined.fromConnector;
  if (a.specifiedLengthM != null || b.specifiedLengthM != null) delete joined.specifiedLengthM; // the route decides now
  const next = {
    ...plan,
    sources: plan.sources.filter((x) => x.id !== componentId),
    cellular: { ...plan.cellular, cables: config.cables.filter((c) => c.id !== a.id).map((c) => (c.id === b.id ? joined : c)) },
  };
  const check = connectionCheck(next, { componentId: joined.from, portId: joined.port, radioUnitId: joined.fromUnitId || null }, { componentId: joined.to, portId: joined.toPort }, { ignoreCableId: joined.id });
  if (check.errors?.length) return { problem: check.errors[0] };
  return { plan: next };
}

/**
 * The problems the app can resolve, each with its options.
 * floorId: only those touching this floor (null: the whole project).
 * kinds: which kinds to look for (default all).
 */
// combiners fed on several inputs with no per-input data (the whole network's RF waits on them)
function combinerInputIssues(plan) {
  return combinersMissingTransfer(plan).map(({ partId, model, names }) => {
    const modelName = model.model || model.name || partId;
    return {
      id: `combiner-inputs:${partId}`,
      kind: "combiner-inputs",
      level: "error",
      text: `${names.join(", ")} (${modelName}) ${names.length === 1 ? "has" : "have"} two or more inputs connected, but the model gives only one insertion loss (${model.lossDb} dB), not a loss for each input. The RF calculation stops here.`,
      options: [
        {
          id: "per-input",
          label: `Use ${model.lossDb} dB for each input of ${modelName}`,
          detail: "Saved in this project as a user-defined model (not datasheet data). Replace it with the datasheet transfer values when you have them.",
        },
      ],
    };
  });
}

export const PROBLEM_KINDS = ["no-input", "connector", "light-walls", "combiner-inputs"];
export const IMPROVEMENT_KINDS = ["unused-combiner", "thin-cable"];
export function issueFixes(plan, { floorId = null, kinds = PROBLEM_KINDS } = {}) {
  const out = [];
  if (kinds.includes("no-input")) out.push(...noInputIssues(plan, floorId));
  if (kinds.includes("connector")) out.push(...connectorIssues(plan, floorId));
  if (kinds.includes("light-walls")) out.push(...lightWallIssues(plan, floorId));
  if (kinds.includes("combiner-inputs")) out.push(...combinerInputIssues(plan));
  for (const kind of IMPROVEMENT_KINDS) if (kinds.includes(kind)) out.push(...improvementIssues(plan, floorId, kind));
  return out;
}

/** The plan with one option applied: { plan } or { problem }. */
export function applyIssueFix(plan, issueId, optionId) {
  const [kind, second] = issueId.split(":");
  const floorId = kind === "light-walls" ? issueId.slice("light-walls:".length) : IMPROVEMENT_KINDS.includes(kind) ? second : null;
  const issue = issueFixes(plan, { floorId, kinds: [kind] }).find((i) => i.id === issueId);
  if (!issue) return { problem: "This problem is already resolved." };
  const option = issue.options.find((o) => o.id === optionId);
  if (!option) return { problem: "Choose one of the options." };
  const config = cellularOf(plan);
  if (kind === "connector") {
    const { addConnector, ...fields } = option.cable;
    return {
      plan: {
        ...plan,
        cellular: {
          ...plan.cellular,
          cables: config.cables.map((c) => {
            if (c.id !== issue.cableId) return c;
            const next = { ...c, ...fields };
            if (!addConnector) delete next.adaptorAt;
            if (addConnector) next.connectors = (Number.isFinite(Number(c.connectors)) ? Number(c.connectors) : 2) + 1;
            return next;
          }),
        },
      },
    };
  }
  if (kind === "no-input") {
    const built = buildConnection(plan, option.from, option.to);
    if (built.problem) return { problem: built.problem };
    return { plan: withCable(plan, built.cable) };
  }
  if (kind === "light-walls") {
    if (option.confirm)
      return {
        plan: {
          ...plan,
          cellular: { ...plan.cellular, settings: { ...config.settings, lightWallsConfirmed: { ...(config.settings?.lightWallsConfirmed || {}), [floorId]: true } } },
        },
      };
    const set = (list) => (list || []).map((x) => (x.floorId === floorId ? { ...x, material: option.material } : x));
    return { plan: { ...plan, rooms: set(plan.rooms), interiorWalls: set(plan.interiorWalls), boundaries: set(plan.boundaries) } };
  }
  if (kind === "combiner-inputs") {
    const next = withPerInputLoss(plan, second);
    return next === plan ? { problem: "This combiner model already has per-input data." } : { plan: next };
  }
  if (kind === "unused-combiner") {
    if (option.id === "bypass") return bypassPart(plan, issue.componentIds[0]);
    return { plan: { ...plan, sources: plan.sources.map((x) => (x.id === issue.componentIds[0] ? { ...x, keepSingleInput: true } : x)) } };
  }
  if (kind === "thin-cable")
    return {
      plan: {
        ...plan,
        cellular: { ...plan.cellular, cables: config.cables.map((c) => (c.id !== issue.cableId ? c : option.id === "upsize" ? { ...c, cableId: option.cableId } : { ...c, keepType: true })) },
      },
    };
  return { problem: "Unknown problem." };
}
