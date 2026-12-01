import { useEffect, useMemo, useState } from "react";
import { LEGACY_CAPABILITIES, fetchCapabilities } from "../infra/prediction/capabilities.js";
import { preflight } from "../infra/prediction/preflight.js";

// The connected workers' capabilities, fetched once per page (the service
// caches them too), with the built-in description until they arrive.
let shared = null;
export function useCapabilities() {
  const [caps, setCaps] = useState(shared || LEGACY_CAPABILITIES);
  useEffect(() => {
    let alive = true;
    if (!shared)
      fetchCapabilities().then((c) => {
        shared = c;
        if (alive) setCaps(c);
      });
    return () => {
      alive = false;
    };
  }, []);
  return caps;
}

/** Capabilities and the preflight report of a contract request (null request: no report). */
export function usePredictionPreflight(plan, request, notes = []) {
  const caps = useCapabilities();
  const report = useMemo(() => {
    if (!request) return null;
    try {
      return preflight({ plan, request, caps, notes });
    } catch (e) {
      return { findings: [{ severity: "error", code: "preflight", message: `The checks could not run: ${e.message}` }], blocking: true, estimate: null };
    }
  }, [plan, request, caps, notes]);
  return { caps, report };
}
