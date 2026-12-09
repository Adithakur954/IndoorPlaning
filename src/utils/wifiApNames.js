// AP identifiers belong to physical devices. Radio names may include the band.
export const shortWifiApName = (name) =>
  String(name || "AP").replace(/\s+\((?:2\.4|5|6) GHz\)$/i, "");

export function wifiApNameAllocator(sources) {
  const taken = new Set(sources.filter((s) => s.kind === "wifi").map((s) => shortWifiApName(s.name).toUpperCase().replace(/^AP-DETECTED-(\d+)$/, "AP$1")));
  let number = 0;
  return () => {
    let name;
    do {
      number += 1;
      name = "AP" + number;
    } while (taken.has(name));
    taken.add(name);
    return name;
  };
}

// Existing projects may still use the optimizer's former AP-opt-N names.
export function wifiApLabels(sources) {
  const next = wifiApNameAllocator(sources);
  const legacy = new Map();
  const labels = new Map();
  for (const source of sources) {
    if (source.kind !== "wifi") continue;
    const name = shortWifiApName(source.name);
    const key = source.deviceId || source.id;
    if (/^AP-opt-\d+$/i.test(name) || name === "AP" || name === "Wi-Fi AP") {
      if (!legacy.has(key)) legacy.set(key, next());
      labels.set(source.id, legacy.get(key));
    } else labels.set(source.id, name.replace(/^AP-detected-(\d+)$/i, "AP$1"));
  }
  return labels;
}
