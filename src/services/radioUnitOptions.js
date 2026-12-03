// The values users added to the radio unit drop-downs, saved in the project
// database (/api/radio-unit-options) and shared by every project.
import { useEffect, useState } from "react";
import { api } from "./api.js";
import { RU_OPTION_KINDS } from "../infra/cellular/radioUnits.js";

const EMPTY = Object.fromEntries(RU_OPTION_KINDS.map((kind) => [kind, []]));
let saved = EMPTY;
let loading = null;
const listeners = new Set();
const publish = (next) => {
  saved = { ...EMPTY, ...next };
  for (const fn of listeners) fn(saved);
  return saved;
};

export function loadRadioUnitOptions() {
  loading ??= api("/radio-unit-options").then(publish, () => {
    loading = null; // try again next time the form opens
  });
  return loading;
}

const send = (kind, method, body) =>
  api(`/radio-unit-options/${encodeURIComponent(kind)}`, { method, body: JSON.stringify(body) }).then(publish);

export const addRadioUnitOption = (kind, value) => send(kind, "POST", { value });
export const renameRadioUnitOption = (kind, from, to) => send(kind, "PUT", { from, to });
export const deleteRadioUnitOption = (kind, value) => send(kind, "DELETE", { value });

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
