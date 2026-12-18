export const isAntenna = (data) =>
  ["antenna", "panel-antenna"].includes(data.deviceType);
export const powerCarrierKey = (row) =>
  String(row.carrierId || row.carrier || "");
export function powerCarriers(antennas) {
  const found = new Map();
  for (const antenna of antennas)
    for (const row of antenna.antennaPowers || []) {
      const key = powerCarrierKey(row);
      if (key) found.set(key, row.carrier || key);
    }
  return [...found].map(([id, label]) => ({ id, label }));
}
export function powerFilterResults(antennas, filter, floor = "all") {
  const parse = (v) =>
    v == null || String(v).trim() === "" ? null : Number(v);
  const low = parse(filter.low),
    high = parse(filter.high);
  let error = "";
  if (filter.operator !== "all" && !Number.isFinite(low))
    error = "Enter a power value in dBm.";
  if (filter.operator === "between" && (!Number.isFinite(high) || high < low))
    error = "Enter a maximum at or above the minimum.";
  const query = (filter.query || "").trim().toLocaleLowerCase();
  const hasCarrier = Boolean(filter.carrier && filter.carrier !== "all");
  const hasOperator = Boolean(filter.networkOperator && filter.networkOperator !== "all");
  const hasSector = Boolean(filter.sector && filter.sector !== "all");
  let unavailable = 0;
  let total = 0;
  const matches = [];
  for (const antenna of antennas) {
    if (floor !== "all" && antenna.floorId !== floor) continue;
    if (filter.floor && filter.floor !== "all" && antenna.floorId !== filter.floor) continue;
    if (query && ![antenna.name, antenna.id].some((value) => String(value ?? "").toLocaleLowerCase().includes(query))) continue;
    const rows = (antenna.antennaPowers || []).filter(
      (r) =>
        (!hasCarrier || powerCarrierKey(r) === filter.carrier) &&
        (!hasOperator || r.operator === filter.networkOperator) &&
        (!hasSector || String(r.sector ?? "") === filter.sector),
    );
    if (!rows.length && (hasOperator || hasSector || (hasCarrier && filter.operator === "all"))) continue;
    total++;
    const values = rows.map((r) => r[filter.metric]).filter(Number.isFinite);
    if (!hasCarrier && !hasOperator && !hasSector && !values.length && filter.metric === "portDbm" && Number.isFinite(antenna.enteredPortPowerDbm)) {
      values.push(antenna.enteredPortPowerDbm);
    }
    if (!values.length) unavailable++;
    const pass = (v) =>
      filter.operator === "below"
        ? v < low
        : filter.operator === "above"
          ? v > low
          : filter.operator === "between"
            ? v >= low && v <= high
            : filter.operator === "equal"
              ? v === low
              : true;
    if (!error && (filter.operator === "all" || values.some(pass)))
      matches.push({ antenna, values });
  }
  return { matches, unavailable, total, error };
}
