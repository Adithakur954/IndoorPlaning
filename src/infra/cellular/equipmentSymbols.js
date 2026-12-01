// Equipment pictograms shared by the printed plans and vector schematics.
export const equipmentSymbols = {
  antenna: { label: "Antenna", color: "#263A68", round: true, strokes: [[[-0.65, -0.65], [0.65, 0.65]], [[-0.65, 0.65], [0.65, -0.65]]] },
  splitter: { label: "Splitter", color: "#137363", round: true, strokes: [[[-0.7, 0], [-0.13, 0], [0.65, -0.58]], [[-0.13, 0], [0.65, 0.58]]] },
  coupler: { label: "Coupler", color: "#225192", strokes: [[[-0.68, 0.27], [0.68, 0.27]], [[-0.36, 0.04], [0.21, -0.5], [0.68, -0.5]]] },
  combiner: { label: "Combiner", color: "#643B96", strokes: [[[-0.66, 0.55], [0.02, 0], [-0.66, -0.55]], [[0.02, 0], [0.68, 0]]] },
  riser: { label: "Shaft / riser", color: "#3C5559", strokes: [[[0, 0.65], [0, -0.56]], [[-0.47, -0.09], [0, -0.56], [0.47, -0.09]]] },
  source: { label: "BTS / source", color: "#A0492D", strokes: [[[-0.5, 0.6], [0, -0.53], [0.5, 0.6]], [[-0.34, 0.26], [0.34, 0.26]]] },
  equipment: { label: "Other equipment", color: "#475569", strokes: [[[-0.52, 0], [0.52, 0]]] },
};

export const equipmentSymbol = (node) => equipmentSymbols[node?.kind === "cellular" ? "antenna" : node?.dasType] || equipmentSymbols.equipment;
