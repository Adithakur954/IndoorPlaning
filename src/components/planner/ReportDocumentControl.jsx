// Document control fields of the Report Centre (shared by every export):
// references, revision, prepared / checked / approved, confidentiality,
// page size, logo and sections. Stored on the project as
// plan.reportCentre.metadata; nothing is pre-filled with any brand.
import React from "react";
import { CONFIDENTIALITY, PAGE_SIZES, REPORT_SECTIONS, metadataProblems, documentMetadata } from "../../infra/export/reportCentre.js";

const FIELDS = [
  ["projectRef", "Project reference"],
  ["customer", "Customer"],
  ["documentRef", "Document reference"],
  ["revision", "Revision"],
  ["revisionDate", "Revision date", "date"],
  ["revisionNote", "Revision note"],
  ["preparedBy", "Prepared by"],
  ["preparedDate", "Prepared date", "date"],
  ["checkedBy", "Checked by"],
  ["checkedDate", "Checked date", "date"],
  ["approvedBy", "Approved by"],
  ["approvedDate", "Approved date", "date"],
];
const CONF_LABELS = { none: "None", internal: "Internal use only", confidential: "Confidential", customer: "Customer only", custom: "Custom text" };

function readLogo(file) {
  return new Promise((resolve, reject) => {
    if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 500_000) {
      reject(Error(`${file.name}: choose a PNG or JPG logo under 500 kB.`));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(Error(`Could not open ${file.name}.`));
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
}

export default function ReportDocumentControl({ value, onChange, onError = () => {} }) {
  const meta = documentMetadata(value);
  const set = (name, v) => onChange({ ...(value || {}), [name]: v });
  const problems = metadataProblems(meta);
  const sections = value?.sections || REPORT_SECTIONS.map((s) => s.id);
  return (
    <details className="report-inputs">
      <summary>Document control, page size and sections</summary>
      <div className="report-fields">
        {FIELDS.map(([name, label, type]) => (
          <label key={name}>{label}<input type={type || "text"} value={value?.[name] || ""} onChange={(e) => set(name, e.target.value)} /></label>
        ))}
        <label>Confidentiality
          <select value={value?.confidentiality || "none"} onChange={(e) => set("confidentiality", e.target.value)}>
            {[...Object.keys(CONFIDENTIALITY), "custom"].map((k) => <option key={k} value={k}>{CONF_LABELS[k]}</option>)}
          </select>
        </label>
        {value?.confidentiality === "custom" && (
          <label>Confidentiality notice<input value={value?.confidentialityText || ""} onChange={(e) => set("confidentialityText", e.target.value)} /></label>
        )}
        <label>Page size
          <select value={meta.pageSize} onChange={(e) => set("pageSize", e.target.value)}>
            {Object.values(PAGE_SIZES).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label>Logo (PNG or JPG)
          <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
            const file = e.target.files[0];
            e.target.value = "";
            if (!file) return;
            try { set("logo", await readLogo(file)); } catch (problem) { onError(problem.message); }
          }} />
        </label>
        {meta.logo && <div className="report-photo">Logo attached <button type="button" onClick={() => set("logo", null)}>Remove</button></div>}
        <fieldset className="report-sections">
          <legend>Sections</legend>
          {REPORT_SECTIONS.map((s) => (
            <label key={s.id} className="report-choice">
              <input type="checkbox" checked={sections.includes(s.id)}
                onChange={() => set("sections", sections.includes(s.id) ? sections.filter((x) => x !== s.id) : [...sections, s.id])} />
              <span>{s.label}</span>
            </label>
          ))}
        </fieldset>
        {problems.length > 0 && <p className="report-error" role="alert">{problems.join(" ")}</p>}
      </div>
    </details>
  );
}
