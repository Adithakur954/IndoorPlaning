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
  const scoped = antennas.filter(
    (a) =>
      (floor === "all" || a.floorId === floor) &&
      (filter.sector === "all" ||
        (a.antennaPowers || []).some(
          (r) =>
            powerCarrierKey(r) === filter.carrier &&
            String(r.sector ?? "") === filter.sector,
        )),
  );
  let unavailable = 0;
  const matches = [];
  for (const antenna of scoped) {
    const rows = (antenna.antennaPowers || []).filter(
      (r) =>
        powerCarrierKey(r) === filter.carrier &&
        (filter.sector === "all" || String(r.sector ?? "") === filter.sector),
    );
    const values = rows.map((r) => r[filter.metric]).filter(Number.isFinite);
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
  return { matches, unavailable, total: scoped.length, error };
}
