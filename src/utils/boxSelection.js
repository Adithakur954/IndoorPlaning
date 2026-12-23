/** Interior walls whose two endpoints are inside a floor-plan selection box. */
export function wallsFullyInsideBox(walls, floorId, box) {
  const inBox = (x, z) => x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ;
  return (walls || []).filter((wall) =>
    wall.floorId === floorId &&
    inBox(+wall.x1, +wall.z1) &&
    inBox(+wall.x2, +wall.z2),
  );
}
