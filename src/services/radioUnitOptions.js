// The choices users added to the radio unit form, saved in the project
// database (GET/POST /api/radio-unit-options) and shared by every project.
import { useEffect, useState } from "react";
import { api } from "./api.js";

const EMPTY = { operator: [], technology: [], band: [], frequency: [] };
let saved = EMPTY;
let loading = null;
const listeners = new Set();
const publish = (next) => {
  saved = { ...EMPTY, ...next };
  for (const fn of listeners) fn(saved);
};

export function loadRadioUnitOptions() {
  loading ??= api("/radio-unit-options").then(publish, () => {
    loading = null; // try again next time the form opens
  });
  return loading;
}

export async function addRadioUnitOption(kind, value) {
  publish(await api(`/radio-unit-options/${kind}`, { method: "POST", body: JSON.stringify({ value }) }));
  return saved;
}

// The saved lists, kept up to date while the form is open.
export function useRadioUnitOptions() {
  const [options, setOptions] = useState(saved);
  useEffect(() => {
    listeners.add(setOptions);
    loadRadioUnitOptions();
    return () => listeners.delete(setOptions);
  }, []);
  return options;
}
