export function projectWorkspace(plan = {}) {
  if (plan.projectType === "wifi" || plan.projectType === "cellular") return plan.projectType;
  const sources = Array.isArray(plan.sources) ? plan.sources : [];
  const hasWifi = sources.some((source) => source.kind !== "cellular" && source.kind !== "das") || Number(plan.wifiCount) > 0;
  const hasCellular = sources.some((source) => source.kind === "cellular" || source.kind === "das") || Number(plan.cellularCount) > 0;
  if (plan.cellular && !hasWifi) return "cellular";
  return hasCellular && !hasWifi ? "cellular" : "wifi";
}

export function requiredProjectFeatures(plan = {}) {
  const sources = Array.isArray(plan.sources) ? plan.sources : [];
  const result = new Set([projectWorkspace(plan)]);
  if (sources.some((source) => source.kind === "cellular" || source.kind === "das") || Number(plan.cellularCount) > 0 || plan.cellular) result.add("cellular");
  if (sources.some((source) => source.kind !== "cellular" && source.kind !== "das") || Number(plan.wifiCount) > 0) result.add("wifi");
  return [...result];
}
