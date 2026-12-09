import { useEffect, useMemo, useState } from "react";
import { requestDesign } from "../infra/wifi/designClient.js";
import { mergeCatalogue } from "../infra/wifi/catalogueEdit.js";

// The cabling design for drawing on the editor plan. It only runs while
// "Cables" is switched on, and the result is never saved into the plan.
export default function useCableOverlay(plan, enabled) {
  const [result, setResult] = useState(null);
  const cabling = plan.cabling;
  const catalogue = useMemo(() => mergeCatalogue(cabling?.catalogue), [cabling?.catalogue]);
  const designPlan = useMemo(
    () => ({
      floors: plan.floors, rooms: plan.rooms, doors: plan.doors, windows: plan.windows,
      interiorWalls: plan.interiorWalls, boundaries: plan.boundaries, furniture: plan.furniture,
      sources: plan.sources, wallTypes: plan.wallTypes,
    }),
    [plan.floors, plan.rooms, plan.doors, plan.windows, plan.interiorWalls, plan.boundaries, plan.furniture, plan.sources, plan.wallTypes],
  );
  useEffect(() => {
    if (!enabled || !cabling?.racks?.length) {
      setResult(null);
      return undefined;
    }
    let alive = true;
    const input = { designPlan, cabling };
    const timer = setTimeout(() => {
      requestDesign({
        plan: designPlan,
        racks: cabling.racks,
        risers: cabling.risers || [],
        pathway: cabling.pathway,
        rules: cabling.rules,
        catalogue,
      })
        .then((r) => { if (alive && r.design) setResult({ input, design: r.design, error: "" }); })
        .catch((error) => { if (alive) setResult({ input, design: null, error: error.message }); });
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [enabled, designPlan, cabling]); // eslint-disable-line react-hooks/exhaustive-deps
  return enabled && result?.input.designPlan === designPlan && result.input.cabling === cabling
    ? result : { design: null, error: "" };
}
