// Move antenna symbols clear of neighbouring equipment on the screen.
// The plan coordinates still drive cables, placement and RF calculations.
export function floorAntennaMarkers(sources, radius) {
  const markers = new Map();
  const placed = sources.filter((source) => source.kind !== "cellular");
  const clearance = radius * 2.35;
  const overlaps = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) < clearance;
  for (const antenna of sources.filter((source) => source.kind === "cellular")) {
    const near = placed.find((point) => overlaps(antenna, point));
    let marker = antenna;
    if (near) {
      const away = Math.atan2(antenna.z - near.z, antenna.x - near.x);
      for (const distance of [clearance, clearance * 1.5, clearance * 2]) {
        const choices = [0, 1, -1, 2, -2, 3, -3, 4].map((step) => {
          const angle = away + step * Math.PI / 4;
          return { ...antenna, x: +antenna.x + distance * Math.cos(angle), z: +antenna.z + distance * Math.sin(angle) };
        });
        const free = choices.find((choice) => !placed.some((point) => overlaps(choice, point)));
        if (free) {
          marker = free;
          break;
        }
      }
    }
    markers.set(antenna.id, marker);
    placed.push(marker);
  }
  return markers;
}
